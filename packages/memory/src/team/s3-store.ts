import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { isAuthor, isSlug } from "../core/contract.js";
import { ConfigError, type Config } from "../client/config.js";
import { ChangedError, type ListedFile, type StoredFile, type TeamStore } from "./store.js";

const PREFIX = "team/";
const MISSING = new Set(["NoSuchKey", "NoSuchVersion", "NotFound"]);
const CHANGED = new Set(["PreconditionFailed", "ConditionalRequestConflict", "NoSuchKey"]);

const named = (error: unknown, names: Set<string>): boolean =>
  error instanceof Error && names.has(error.name);

const LIMITS = { connectionTimeout: 3_000, requestTimeout: 15_000, throwOnRequestTimeout: true };

const keyOf = (slug: string): string => `${PREFIX}${slug}.md`;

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
  let known = config.author;
  return {
    s3: new S3Client({ region, credentials, requestHandler: LIMITS, followRegionRedirects: true, maxAttempts: 2 }),
    author: async () => {
      if (known) return known;
      const sts = new STSClient({ region, credentials, requestHandler: LIMITS, maxAttempts: 2 });
      const identity = await sts.send(new GetCallerIdentityCommand({}));
      known = sessionName(identity.Arn ?? "");
      return known;
    },
  };
}

interface Version {
  id: string;
  at: number;
  latest: boolean;
  removed: boolean;
}

export class S3Store implements TeamStore {
  constructor(
    private readonly bucket: string,
    private readonly clients: AwsClients,
  ) {}

  author(): Promise<string> {
    return this.clients.author();
  }

  async list(): Promise<ListedFile[]> {
    const files: ListedFile[] = [];
    let token: string | undefined;
    do {
      const page = await this.clients.s3.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: PREFIX, ContinuationToken: token }),
      );
      for (const { Key = "", ETag = "", Size = 0 } of page.Contents ?? []) {
        const slug = Key.slice(PREFIX.length, -3);
        if (Key.endsWith(".md") && isSlug(slug)) files.push({ slug, tag: ETag, size: Size });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return files;
  }

  async read(slug: string, version?: string): Promise<StoredFile | null> {
    try {
      const object = await this.clients.s3.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: keyOf(slug), VersionId: version }),
      );
      return { content: (await object.Body?.transformToString("utf-8")) ?? "", tag: object.ETag ?? "" };
    } catch (error) {
      if (named(error, MISSING)) return null;
      throw error;
    }
  }

  async write(slug: string, content: string, expected: string | null): Promise<void> {
    try {
      await this.clients.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: keyOf(slug),
          Body: content,
          ContentType: "text/markdown; charset=utf-8",
          ...(expected === null ? { IfNoneMatch: "*" } : { IfMatch: expected }),
        }),
      );
    } catch (error) {
      throw named(error, CHANGED) ? new ChangedError() : error;
    }
  }

  async remove(slug: string): Promise<void> {
    await this.clients.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: keyOf(slug) }));
  }

  async previous(slug: string): Promise<string | null> {
    const page = await this.clients.s3.send(
      new ListObjectVersionsCommand({ Bucket: this.bucket, Prefix: keyOf(slug), MaxKeys: 100 }),
    );
    const versions: Version[] = [
      ...(page.Versions ?? []).map((found) => ({ ...found, removed: false })),
      ...(page.DeleteMarkers ?? []).map((found) => ({ ...found, removed: true })),
    ]
      .filter((found) => found.Key === keyOf(slug))
      .map((found) => ({
        id: found.VersionId ?? "",
        at: found.LastModified?.getTime() ?? 0,
        latest: found.IsLatest ?? false,
        removed: found.removed,
      }))
      .sort((a, b) => Number(b.latest) - Number(a.latest) || b.at - a.at);
    const before = versions[1];
    if (!before || before.removed) return null;
    const stored = await this.read(slug, before.id);
    if (!stored) throw new Error("the version before is gone");
    return stored.content;
  }
}
