import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { isRequestId, type MemoryRequest, type Outcome } from "../core/contract.js";
import { fileNames, readText, removeFile, writeAtomic } from "./files.js";

export interface OutboxEntry {
  id: string;
  team: string;
  request: MemoryRequest;
  queuedAt: string;
  sentAt: string | null;
  maybeSent: boolean;
  outcome?: Outcome;
}

export class Outbox {
  private readonly directory: string;

  constructor(personalDir: string) {
    this.directory = join(personalDir, ".outbox");
  }

  private pathOf(id: string, folder = ""): string {
    if (!isRequestId(id)) throw new Error("the request id is not valid");
    return join(this.directory, folder, `${id}.json`);
  }

  async put(entry: OutboxEntry): Promise<void> {
    await writeAtomic(this.pathOf(entry.id), JSON.stringify(entry, null, 2));
  }

  async get(id: string): Promise<OutboxEntry | null> {
    const raw = await readText(this.pathOf(id));
    if (!raw) return null;
    try {
      const entry = JSON.parse(raw) as OutboxEntry;
      return entry.id === id && entry.request ? entry : null;
    } catch {
      return null;
    }
  }

  async entries(team: string): Promise<OutboxEntry[]> {
    const found: OutboxEntry[] = [];
    for (const file of await fileNames(this.directory)) {
      const id = file.replace(/\.json$/, "");
      if (id === file || !isRequestId(id)) continue;
      const entry = await this.get(id);
      if (entry?.team === team) found.push(entry);
    }
    return found.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  }

  async remove(id: string): Promise<boolean> {
    return removeFile(this.pathOf(id));
  }

  async giveBack(entry: OutboxEntry): Promise<void> {
    await writeAtomic(this.pathOf(entry.id, "returned"), JSON.stringify(entry, null, 2));
    await this.remove(entry.id);
  }

  returnedPath(id: string): string {
    return this.pathOf(id, "returned");
  }

  async notify(text: string): Promise<void> {
    await writeAtomic(join(this.directory, "notices", `${Date.now()}-${randomUUID()}.txt`), text);
  }

  async takeNotices(): Promise<string[]> {
    const folder = join(this.directory, "notices");
    const notices: string[] = [];
    for (const file of await fileNames(folder)) {
      if (!file.endsWith(".txt")) continue;
      const text = await readText(join(folder, file));
      if (text && (await removeFile(join(folder, file)))) notices.push(text);
    }
    return notices;
  }
}
