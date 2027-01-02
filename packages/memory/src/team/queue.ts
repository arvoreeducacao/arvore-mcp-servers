import { join } from "node:path";
import { isSlug } from "../core/contract.js";
import { fileNames, readText, removeFile, writeAtomic } from "../client/files.js";

export interface QueuedSave {
  slug: string;
  content: string;
  expected: string | null;
  at: string;
}

export class Queue {
  constructor(private readonly directory: string) {}

  private pathOf(slug: string): string {
    return join(this.directory, `${slug}.json`);
  }

  async read(slug: string): Promise<QueuedSave | null> {
    try {
      return JSON.parse((await readText(this.pathOf(slug))) ?? "null") as QueuedSave | null;
    } catch {
      return null;
    }
  }

  async put(save: QueuedSave): Promise<void> {
    await writeAtomic(this.pathOf(save.slug), JSON.stringify(save, null, 2));
  }

  async cancel(slug: string): Promise<boolean> {
    return removeFile(this.pathOf(slug));
  }

  async drop({ slug, at }: QueuedSave): Promise<void> {
    if ((await this.read(slug))?.at === at) await this.cancel(slug);
  }

  async all(): Promise<QueuedSave[]> {
    const slugs = (await fileNames(this.directory))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .filter(isSlug);
    const found = await Promise.all(slugs.map((slug) => this.read(slug)));
    return found.filter((save) => save !== null).sort((a, b) => a.at.localeCompare(b.at));
  }

  async giveBack(save: QueuedSave): Promise<string> {
    const path = join(this.directory, "returned", `${save.slug}.${save.at.replace(/\D/g, "")}.json`);
    await writeAtomic(path, JSON.stringify(save, null, 2));
    await this.drop(save);
    return path;
  }
}
