import { createHash } from "node:crypto";

interface Version {
  id: string;
  body: string | null;
  metadata: Record<string, string>;
}

interface Command {
  constructor: { name: string };
  input: Record<string, unknown>;
}

const failure = (name: string): Error => Object.assign(new Error(name), { name });

export class FakeS3 {
  readonly objects = new Map<string, Version[]>();
  readonly calls: Array<{ operation: string; key: string }> = [];
  fault: ((operation: string, key: string) => Error | undefined) | null = null;
  after: ((operation: string, key: string) => Promise<void>) | null = null;
  private counter = 0;

  private latest(key: string): Version | undefined {
    return this.objects.get(key)?.at(-1);
  }

  put(key: string, body: string, metadata: Record<string, string> = {}): void {
    this.counter += 1;
    const versions = this.objects.get(key) ?? [];
    versions.push({ id: `v${this.counter}`, body, metadata });
    this.objects.set(key, versions);
  }

  text(key: string): string | null {
    return this.latest(key)?.body ?? null;
  }

  keys(prefix = ""): string[] {
    return [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix) && this.latest(key)?.body != null)
      .sort();
  }

  writes(prefix: string): number {
    return this.calls.filter((call) => call.operation === "PutObject" && call.key.startsWith(prefix)).length;
  }

  async send(command: Command): Promise<unknown> {
    const operation = command.constructor.name.replace(/Command$/, "");
    const input = command.input as {
      Key?: string;
      Prefix?: string;
      Body?: string;
      VersionId?: string;
      Metadata?: Record<string, string>;
    };
    const key = input.Key ?? input.Prefix ?? "";
    const fault = this.fault?.(operation, key);
    if (fault) throw fault;
    this.calls.push({ operation, key });

    if (operation === "PutObject") {
      this.put(key, input.Body ?? "", input.Metadata ?? {});
      await this.after?.(operation, key);
      return {};
    }
    if (operation === "DeleteObject") {
      this.counter += 1;
      this.objects.get(key)?.push({ id: `v${this.counter}`, body: null, metadata: {} });
      return {};
    }
    if (operation === "ListObjectsV2") {
      return {
        IsTruncated: false,
        Contents: this.keys(key).map((name) => {
          const body = this.text(name) ?? "";
          return { Key: name, ETag: createHash("md5").update(body).digest("hex"), Size: Buffer.byteLength(body) };
        }),
      };
    }
    const version = input.VersionId
      ? this.objects.get(key)?.find((candidate) => candidate.id === input.VersionId)
      : this.latest(key);
    const body = version?.body;
    if (!version || body == null) throw failure("NoSuchKey");
    return {
      Body: { transformToString: async () => body },
      VersionId: version.id,
      Metadata: version.metadata,
    };
  }
}

export const awsError = failure;
