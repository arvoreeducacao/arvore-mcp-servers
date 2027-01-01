import { createHash } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, stat, unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { ReviewStore, StoredObject } from "../core/review.js";
import { readText, removeFile, writeAtomic } from "./files.js";

const KEY =
  /^(?:team\/(?:MEMORY\.md|[a-z0-9][a-z0-9-]{1,79}\.md|topics\/[a-z0-9][a-z0-9-]{0,39}\.md)|(?:outcomes|incoming)\/[A-Za-z0-9_+=,.@-]{1,64}\/[0-9a-f-]{36}\.(?:json|attempts))$/;
const VERSIONED = /^team\/[a-z0-9][a-z0-9-]{1,79}\.md$/;
const MAX_BYTES = 1024 * 1024;
const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 10_000;

const hashOf = (content: string): string => createHash("sha256").update(content).digest("hex");

const codeOf = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;

export class UnreachableError extends Error {
  constructor() {
    super("the team folder is not reachable");
    this.name = "UnreachableError";
  }
}

export async function reachable(root: string): Promise<boolean> {
  const isDirectory = (path: string) =>
    stat(path).then(
      (found) => found.isDirectory(),
      () => false,
    );
  return (await isDirectory(root)) || (await isDirectory(dirname(root)));
}

export class FsStore implements ReviewStore {
  constructor(private readonly root: string) {}

  private pathOf(key: string): string {
    const segments = key.split("/");
    if (!KEY.test(key) || segments.some((segment) => segment === "." || segment === "..")) {
      throw new Error("the key is not allowed");
    }
    return join(this.root, ...segments);
  }

  private async contained(path: string): Promise<void> {
    const [parent, root] = await Promise.all([realpath(dirname(path)), realpath(this.root)]);
    if (parent !== root && !parent.startsWith(`${root}${sep}`)) {
      throw new Error("a folder of the team drawer points outside of it");
    }
  }

  private async regularFile(path: string): Promise<boolean> {
    try {
      const found = await lstat(path);
      if (!found.isFile() || found.size > MAX_BYTES) return false;
    } catch (error) {
      if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return false;
      throw error;
    }
    await this.contained(path);
    return true;
  }

  async read(key: string): Promise<StoredObject | null> {
    const path = this.pathOf(key);
    if (!(await this.regularFile(path))) return null;
    const content = await readText(path);
    return content === null ? null : { content, version: hashOf(content), metadata: {} };
  }

  async readVersion(_key: string, version: string): Promise<string | null> {
    if (!/^[0-9a-f]{64}$/.test(version)) return null;
    const path = join(this.root, "history", `${version}.md`);
    return (await this.regularFile(path)) ? readText(path) : null;
  }

  private async keep(key: string): Promise<void> {
    if (!VERSIONED.test(key)) return;
    const current = await this.read(key);
    if (!current) return;
    await this.put(join(this.root, "history", `${current.version}.md`), current.content);
  }

  private async put(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await this.contained(path);
    await writeAtomic(path, content);
  }

  async write(key: string, content: string): Promise<void> {
    await this.keep(key);
    await this.put(this.pathOf(key), content);
  }

  async remove(key: string): Promise<void> {
    await this.keep(key);
    await removeFile(this.pathOf(key));
  }

  async list(prefix: string): Promise<Array<{ key: string; tag: string }>> {
    const directory = join(this.root, ...prefix.split("/").filter(Boolean));
    let names: string[];
    try {
      names = (await readdir(directory)).sort();
    } catch (error) {
      if (codeOf(error) === "ENOENT") return [];
      throw error;
    }
    const objects: Array<{ key: string; tag: string }> = [];
    for (const name of names) {
      const key = `${prefix}${name}`;
      if (!KEY.test(key)) continue;
      const found = await lstat(join(directory, name));
      if (found.isFile()) objects.push({ key, tag: `${found.mtimeMs}:${found.size}` });
    }
    return objects;
  }

  async locked<T>(work: () => Promise<T>): Promise<T> {
    if (!(await reachable(this.root))) throw new UnreachableError();
    await mkdir(this.root, { recursive: true });
    const lock = join(this.root, ".lock");
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        await (await open(lock, "wx")).close();
        break;
      } catch (error) {
        if (codeOf(error) !== "EEXIST" || Date.now() > deadline) throw error;
        const held = await stat(lock).catch(() => null);
        if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) await unlink(lock).catch(() => {});
        else await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    try {
      return await work();
    } finally {
      await unlink(lock).catch(() => {});
    }
  }
}
