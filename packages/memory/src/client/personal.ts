import { join } from "node:path";
import { INDEX_DESCRIPTION_CHARS } from "../core/contract.js";
import { metadataText, parseMemory, serializeMemory, type MemoryDocument } from "../core/frontmatter.js";
import { indexLine } from "../core/memory-index.js";
import { safeLine } from "../core/text.js";
import { fileNames, readText, removeFile, writeAtomic } from "./files.js";

const PERSONAL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export interface StoredMemory {
  name: string;
  raw: string;
  description: string;
  topic: string | null;
  body: string;
}

export const isPersonalName = (name: string): boolean =>
  PERSONAL_NAME.test(name) && !/^memory/i.test(name);

export function describeMemory(name: string, raw: string): StoredMemory {
  let document: MemoryDocument | null = null;
  try {
    document = parseMemory(raw);
  } catch {
    document = null;
  }
  const body = document ? document.body : raw;
  const firstLine = body.split("\n").find((line) => line.trim()) ?? "";
  return {
    name,
    raw,
    description: document?.description || firstLine.replace(/^#+\s*/, ""),
    topic: (document && metadataText(document, "topic")) ?? null,
    body,
  };
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const leadingLink = (name: string): RegExp =>
  new RegExp(`^(\\s*(?:[-*]\\s+)?)\\[([^\\]]*)\\]\\(${escaped(name)}\\.md\\)`);

const singleLink = (line: string): boolean => line.split("](").length === 2;

export class PersonalDrawer {
  constructor(readonly directory: string) {}

  private get indexPath(): string {
    return join(this.directory, "MEMORY.md");
  }

  pathOf(name: string): string {
    if (!isPersonalName(name)) throw new Error("the name is not a valid memory file name");
    return join(this.directory, `${name}.md`);
  }

  async names(): Promise<string[]> {
    return (await fileNames(this.directory))
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -3))
      .filter(isPersonalName);
  }

  async read(name: string): Promise<string | null> {
    return isPersonalName(name) ? readText(this.pathOf(name)) : null;
  }

  async all(): Promise<StoredMemory[]> {
    const memories: StoredMemory[] = [];
    for (const name of await this.names()) {
      const raw = await this.read(name);
      if (raw !== null) memories.push(describeMemory(name, raw));
    }
    return memories;
  }

  async save(name: string, document: MemoryDocument): Promise<string> {
    const path = this.pathOf(name);
    await writeAtomic(path, serializeMemory(document));
    await this.list(name, document.description);
    return path;
  }

  async remove(name: string): Promise<boolean> {
    if (!isPersonalName(name) || !(await removeFile(this.pathOf(name)))) return false;
    const index = await readText(this.indexPath);
    if (index !== null) {
      const link = leadingLink(name);
      const kept = index.split("\n").filter((line) => !(link.test(line) && singleLink(line)));
      await writeAtomic(this.indexPath, kept.join("\n"));
    }
    return true;
  }

  async index(): Promise<string> {
    const written = await readText(this.indexPath);
    if (written !== null) return written;
    return (await this.all())
      .map((memory) => `${indexLine(memory.name, memory.description)}\n`)
      .join("");
  }

  private async list(name: string, description: string): Promise<void> {
    const current = (await readText(this.indexPath)) ?? "";
    const lines = current.replace(/\n+$/, "").split("\n").filter((line, index, all) => all.length > 1 || line);
    const link = leadingLink(name);
    const at = lines.findIndex((line) => link.test(line));
    const summary = safeLine(description, INDEX_DESCRIPTION_CHARS);
    if (at < 0) {
      lines.push(`- [${name}](${name}.md) — ${summary}`);
    } else if (singleLink(lines[at])) {
      const [, lead, title] = link.exec(lines[at]) as RegExpExecArray;
      lines[at] = `${lead}[${title}](${name}.md) — ${summary}`;
    }
    await writeAtomic(this.indexPath, `${lines.join("\n")}\n`);
  }
}
