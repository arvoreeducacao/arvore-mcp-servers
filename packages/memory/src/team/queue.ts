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

  private pathOf(slug: string, folder = ""): string {
    return join(this.directory, folder, `${slug}.json`);
  }

  async put(save: QueuedSave): Promise<void> {
    await writeAtomic(this.pathOf(save.slug), JSON.stringify(save, null, 2));
  }

  async take(slug: string): Promise<boolean> {
    return removeFile(this.pathOf(slug));
  }

  async all(): Promise<QueuedSave[]> {
    const found: QueuedSave[] = [];
    for (const name of await fileNames(this.directory)) {
      if (!name.endsWith(".json") || !isSlug(name.slice(0, -5))) continue;
      try {
        found.push(JSON.parse((await readText(join(this.directory, name))) ?? "") as QueuedSave);
      } catch {
        continue;
      }
    }
    return found.sort((a, b) => a.at.localeCompare(b.at));
  }

  async giveBack(save: QueuedSave): Promise<string> {
    const path = this.pathOf(save.slug, "returned");
    await writeAtomic(path, JSON.stringify(save, null, 2));
    await this.take(save.slug);
    return path;
  }
}
