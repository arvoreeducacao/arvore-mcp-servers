import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { isAuthor, isSlug } from "../core/contract.js";
import { slugify } from "../core/text.js";
import { fileNames, readText, removeFile, writeAtomic } from "../client/files.js";
import { ChangedError, type ListedFile, type StoredFile, type TeamStore } from "./store.js";

const LOCK_MS = 30_000;

const tagOf = (content: string): string => createHash("sha256").update(content).digest("hex");

const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

export class FolderStore implements TeamStore {
  private readonly directory: string;

  constructor(
    private readonly root: string,
    private readonly configuredAuthor?: string,
    private readonly now: () => number = Date.now,
  ) {
    this.directory = join(root, "team");
  }

  async author(): Promise<string> {
    if (this.configuredAuthor) return this.configuredAuthor;
    const name = userInfo().username;
    return isAuthor(name) ? name : slugify(name, 64) || "unknown";
  }

  private async reach(): Promise<void> {
    if (!(await isFolder(this.root)) && !(await isFolder(dirname(this.root)))) {
      throw new Error("the team folder is not reachable");
    }
    if ((await isFolder(this.directory)) && (await realpath(this.directory)) !== join(await realpath(this.root), "team")) {
      throw new Error("the team folder points outside of its root");
    }
  }

  private pathOf(slug: string): string {
    if (!isSlug(slug)) throw new Error("the name is not allowed");
    return join(this.directory, `${slug}.md`);
  }

  async list(): Promise<ListedFile[]> {
    await this.reach();
    const files: ListedFile[] = [];
    for (const name of await fileNames(this.directory)) {
      const slug = name.slice(0, -3);
      if (!name.endsWith(".md") || !isSlug(slug)) continue;
      const stored = await this.read(slug);
      if (stored) files.push({ slug, tag: stored.tag, size: Buffer.byteLength(stored.content) });
    }
    return files;
  }

  async read(slug: string): Promise<StoredFile | null> {
    const path = this.pathOf(slug);
    const found = await lstat(path).catch(() => null);
    if (!found?.isFile()) return null;
    const content = await readText(path);
    return content === null ? null : { content, tag: tagOf(content) };
  }

  private historyOf(slug: string): string {
    return join(this.root, "history", slug);
  }

  private async keep(slug: string, current: StoredFile | null): Promise<void> {
    const at = String(this.now()).padStart(15, "0");
    await writeAtomic(join(this.historyOf(slug), `${at}.md`), current?.content ?? "");
  }

  private async locked(slug: string, work: () => Promise<void>): Promise<void> {
    await this.reach();
    await mkdir(this.directory, { recursive: true });
    const lock = `${this.pathOf(slug)}.lock`;
    const held = await stat(lock).catch(() => null);
    if (held && Date.now() - held.mtimeMs > LOCK_MS) await removeFile(lock);
    try {
      await writeFile(lock, "", { flag: "wx" });
    } catch (error) {
      throw (error as { code?: string }).code === "EEXIST" ? new ChangedError() : error;
    }
    try {
      await work();
    } finally {
      await removeFile(lock);
    }
  }

  write(slug: string, content: string, expected: string | null): Promise<void> {
    return this.locked(slug, async () => {
      const current = await this.read(slug);
      if ((current?.tag ?? null) !== expected) throw new ChangedError();
      await this.keep(slug, current);
      await writeAtomic(this.pathOf(slug), content);
    });
  }

  remove(slug: string): Promise<void> {
    return this.locked(slug, async () => {
      await this.keep(slug, await this.read(slug));
      await removeFile(this.pathOf(slug));
    });
  }

  async previous(slug: string): Promise<string | null> {
    const last = (await fileNames(this.historyOf(slug))).at(-1);
    return last ? (await readText(join(this.historyOf(slug), last))) || null : null;
  }
}
