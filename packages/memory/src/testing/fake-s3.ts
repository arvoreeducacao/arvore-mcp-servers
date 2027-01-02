import { createHash } from "node:crypto";

interface Version {
  id: string;
  body: string | null;
  at: Date;
}

interface Command {
  constructor: { name: string };
  input: Record<string, unknown>;
}

interface Input {
  Key?: string;
  Prefix?: string;
  Body?: string;
  VersionId?: string;
  IfMatch?: string;
  IfNoneMatch?: string;
}

export const awsError = (name: string): Error => Object.assign(new Error(name), { name });

const tagOf = (body: string): string => `"${createHash("md5").update(body).digest("hex")}"`;

export class FakeS3 {
  readonly objects = new Map<string, Version[]>();
  readonly calls: string[] = [];
  fault: ((operation: string) => Error | undefined) | null = null;
  before: ((operation: string) => void) | null = null;
  private counter = 0;

  private add(key: string, body: string | null): void {
    this.counter += 1;
    const versions = this.objects.get(key) ?? [];
    versions.push({ id: `v${this.counter}`, body, at: new Date(this.counter * 1000) });
    this.objects.set(key, versions);
  }

  put(key: string, body: string): void {
    this.add(key, body);
  }

  text(key: string): string | null {
    return this.objects.get(key)?.at(-1)?.body ?? null;
  }

  async send(command: Command): Promise<unknown> {
    const operation = command.constructor.name.replace(/Command$/, "");
    const input = command.input as Input;
    const key = input.Key ?? input.Prefix ?? "";
    const fault = this.fault?.(operation);
    if (fault) throw fault;
    this.calls.push(operation);
    this.before?.(operation);

    if (operation === "PutObject") {
      const current = this.text(key);
      if (input.IfNoneMatch === "*" && current !== null) throw awsError("PreconditionFailed");
      if (input.IfMatch && (current === null || tagOf(current) !== input.IfMatch)) {
        throw awsError("PreconditionFailed");
      }
      this.add(key, input.Body ?? "");
      return {};
    }
    if (operation === "DeleteObject") {
      this.add(key, null);
      return {};
    }
    if (operation === "ListObjectsV2") {
      const names = [...this.objects.keys()].filter((name) => name.startsWith(key) && this.text(name) !== null);
      return {
        IsTruncated: false,
        Contents: names.sort().map((name) => {
          const body = this.text(name) ?? "";
          return { Key: name, ETag: tagOf(body), Size: Buffer.byteLength(body) };
        }),
      };
    }
    if (operation === "ListObjectVersions") {
      const all = [...this.objects].filter(([name]) => name.startsWith(key)).flatMap(([name, versions]) =>
        versions.map((version, index) => ({
          Key: name,
          VersionId: version.id,
          LastModified: version.at,
          IsLatest: index === versions.length - 1,
          removed: version.body === null,
        })),
      );
      return {
        Versions: all.filter((version) => !version.removed),
        DeleteMarkers: all.filter((version) => version.removed),
      };
    }
    const versions = this.objects.get(key) ?? [];
    const version = input.VersionId
      ? versions.find((candidate) => candidate.id === input.VersionId)
      : versions.at(-1);
    if (version?.body == null) throw awsError("NoSuchKey");
    const { body } = version;
    return { Body: { transformToString: async () => body }, ETag: tagOf(body) };
  }
}
