import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import {
  incomingKey,
  isAuthor,
  isSlug,
  outcomeKey,
  parseOutcome,
  TEAM_PREFIX,
  type MemoryRequest,
  type Outcome,
} from "../core/contract.js";
import { isMissingObject } from "../core/s3-objects.js";
import type { Freshness, TeamBackend } from "./backend.js";
import { ConfigError, type Config, type TeamLocation } from "./config.js";
import { classify } from "./errors.js";
import { Mirror, type RemoteFile } from "./mirror.js";

type S3Location = Extract<TeamLocation, { kind: "s3" }>;

export interface AwsClients {
  s3: S3Client;
  author: () => Promise<string>;
}

export function sessionName(arn: string): string {
  const name = arn.split("/").pop() ?? "";
  if (!arn.includes("/") || !isAuthor(name)) {
    throw new ConfigError("the AWS identity has no session name, set MEMORY_AUTHOR");
  }
  return name;
}

export function awsClients(config: Config): AwsClients {
  const region =
    config.awsRegion || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
  const credentials = config.awsProfile
    ? fromNodeProviderChain({ profile: config.awsProfile })
    : undefined;
  let known: string | undefined;
  return {
    s3: new S3Client({ region, credentials, followRegionRedirects: true, maxAttempts: 2 }),
    author: async () => {
      if (known) return known;
      if (config.author) {
        if (!isAuthor(config.author)) {
          throw new ConfigError("MEMORY_AUTHOR has characters that are not allowed");
        }
        known = config.author;
        return known;
      }
      const sts = new STSClient({ region, credentials, maxAttempts: 2 });
      const identity = await sts.send(new GetCallerIdentityCommand({}));
      known = sessionName(identity.Arn ?? "");
      return known;
    },
  };
}

export class S3Team implements TeamBackend {
  readonly url: string;
  readonly directory: string;
  private readonly mirror: Mirror;

  constructor(
    private readonly location: S3Location,
    private readonly clients: AwsClients,
    cacheDir: string,
    now: () => number = Date.now,
  ) {
    this.url = location.url;
    const directory = join(cacheDir, createHash("sha256").update(location.url).digest("hex").slice(0, 16));
    this.directory = join(directory, "team");
    this.mirror = new Mirror(directory, { list: () => this.list(), get: (name) => this.get(name) }, now);
  }

  private async list(): Promise<RemoteFile[]> {
    const prefix = `${this.location.prefix}${TEAM_PREFIX}`;
    const files: RemoteFile[] = [];
    let token: string | undefined;
    do {
      const page = await this.clients.s3.send(
        new ListObjectsV2Command({
          Bucket: this.location.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const object of page.Contents ?? []) {
        if (!object.Key?.startsWith(prefix)) continue;
        files.push({
          relative: object.Key.slice(prefix.length),
          etag: object.ETag ?? "",
          size: object.Size ?? 0,
        });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return files;
  }

  private async text(key: string): Promise<string | null> {
    try {
      const object = await this.clients.s3.send(
        new GetObjectCommand({ Bucket: this.location.bucket, Key: `${this.location.prefix}${key}` }),
      );
      return (await object.Body?.transformToString("utf-8")) ?? "";
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  }

  private get(relative: string): Promise<string | null> {
    return this.text(`${TEAM_PREFIX}${relative}`);
  }

  refresh(force?: boolean): Promise<Freshness> {
    return this.mirror.refresh(force);
  }

  cached(): Promise<Freshness & { attemptedAt: number }> {
    return this.mirror.status();
  }

  read(relative: string): Promise<string | null> {
    return this.mirror.read(relative);
  }

  async slugs(): Promise<string[]> {
    return (await this.mirror.names())
      .filter((name) => !name.includes("/"))
      .map((name) => name.slice(0, -3))
      .filter(isSlug);
  }

  async send(id: string, request: MemoryRequest): Promise<null> {
    const author = await this.clients.author();
    await this.clients.s3.send(
      new PutObjectCommand({
        Bucket: this.location.bucket,
        Key: `${this.location.prefix}${incomingKey(author, id)}`,
        Body: JSON.stringify(request),
        ContentType: "application/json",
      }),
    );
    return null;
  }

  async outcome(id: string): Promise<Outcome | null> {
    const author = await this.clients.author();
    try {
      const raw = await this.text(outcomeKey(author, id));
      return raw === null ? null : parseOutcome(raw);
    } catch (error) {
      if (classify(error) === "denied") return null;
      throw error;
    }
  }
}
