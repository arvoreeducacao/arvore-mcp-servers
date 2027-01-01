import { createHash, randomUUID } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { byteLength, isSlug, MAX_CONTENT_BYTES, REVIEWER_METADATA, type Outcome } from "../core/contract.js";
import { screen } from "../core/checks.js";
import {
  metadataText,
  parseMemory,
  serializeMemory,
  setMetadata,
  type MemoryDocument,
} from "../core/frontmatter.js";
import { flatten, slugify } from "../core/text.js";
import { hint } from "./errors.js";
import { readText, writeAtomic } from "./files.js";
import type { MemoryService, Submission } from "./service.js";

export interface ImportOptions {
  folder: string;
  topicFromIndex: boolean;
}

interface Record_ {
  id: string;
  status: "held" | "pending";
  reason: string;
}

type Journal = Record<string, Record_>;

export function topicsFromIndex(index: string): Map<string, string> {
  const topics = new Map<string, string>();
  let topic = "";
  for (const line of index.split("\n")) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      topic = heading[1].length > 1 ? slugify(heading[2], 40) : "";
      continue;
    }
    if (!topic) continue;
    for (const [, name] of line.matchAll(/\]\((?:\.\/)?([^()#/]+)\.md\)/g)) {
      if (!topics.has(name)) topics.set(name, topic);
    }
  }
  return topics;
}

const comparable = (document: MemoryDocument): string =>
  JSON.stringify([
    document.name,
    flatten(document.description),
    document.body.trim(),
    metadataText(document, "type") ?? "",
    metadataText(document, "topic") ?? "",
  ]);

function sameAs(current: string | null, document: MemoryDocument): boolean {
  if (!current) return false;
  try {
    return comparable(parseMemory(current)) === comparable(document);
  } catch {
    return false;
  }
}

function prepare(source: string, slug: string, topic: string | undefined): MemoryDocument | string {
  let document: MemoryDocument;
  try {
    document = parseMemory(source);
  } catch (error) {
    return `its front matter cannot be read: ${error instanceof Error ? error.message : "unknown"}`;
  }
  if (metadataText(document, "scope") === "personal") return "it is marked as personal";
  document.name = slug;
  for (const field of REVIEWER_METADATA) document.metadata.delete(field);
  setMetadata(document, "scope", "team");
  const own = metadataText(document, "topic");
  const chosen = own ? slugify(own, 40) : topic;
  setMetadata(document, "topic", chosen || undefined);
  return document;
}

async function markdownFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && !/^memory/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

async function readJournal(path: string): Promise<Journal> {
  try {
    return JSON.parse((await readText(path)) ?? "{}") as Journal;
  } catch {
    return {};
  }
}

const said = (outcome: Outcome): string => `${outcome.status}: ${flatten(outcome.reason)}`;

export async function importFolder(
  service: MemoryService,
  { folder, topicFromIndex }: ImportOptions,
  write: (line: string) => void,
): Promise<boolean> {
  const team = service.team;
  if (!team) {
    write("No team drawer is configured. Set MEMORY_TEAM_URL.");
    return false;
  }
  const freshness = await team.refresh(true);
  if (freshness.problem) {
    write(`Nothing was sent: ${hint(freshness.problem, service.config.awsProfile)}.`);
    return false;
  }

  const files = await markdownFiles(folder);
  const topics = topicFromIndex
    ? topicsFromIndex((await readText(join(folder, "MEMORY.md"))) ?? "")
    : new Map<string, string>();
  const journalPath = join(
    service.config.cacheDir,
    `imports-${createHash("sha256").update(team.url).digest("hex").slice(0, 16)}.json`,
  );
  const journal = await readJournal(journalPath);
  const counts = new Map<string, number>();
  const taken = new Set<string>();
  let complete = true;

  const report = (file: string, status: string, detail: string): void => {
    counts.set(status, (counts.get(status) ?? 0) + 1);
    write(`${file}: ${status}${detail ? ` (${detail})` : ""}`);
  };

  const remember = async (key: string, entry: Record_ | null): Promise<void> => {
    if (entry) journal[key] = entry;
    else delete journal[key];
    await writeAtomic(journalPath, JSON.stringify(journal, null, 2));
  };

  const record = async (file: string, key: string, outcome: Outcome): Promise<void> => {
    const held = outcome.status === "held";
    await remember(key, held ? { id: outcome.id, status: "held", reason: outcome.reason } : null);
    if (outcome.status === "failed") complete = false;
    report(file, outcome.status, flatten(outcome.reason));
  };

  for (const file of files) {
    const base = file.slice(0, -3);
    const slug = slugify(base, 80);
    if (!isSlug(slug)) {
      report(file, "skipped", "the file name cannot become a slug");
      continue;
    }
    if (taken.has(slug)) {
      report(file, "skipped", `another file already uses the name ${slug}`);
      continue;
    }
    taken.add(slug);
    const path = join(folder, file);
    if ((await lstat(path)).size > MAX_CONTENT_BYTES) {
      report(file, "skipped", "it is larger than 32 KB");
      continue;
    }
    const document = prepare((await readText(path)) ?? "", slug, topics.get(base));
    if (typeof document === "string") {
      report(file, "skipped", document);
      continue;
    }
    const content = serializeMemory(document);
    const screened = byteLength(content) > MAX_CONTENT_BYTES
      ? { problem: "it is larger than 32 KB" }
      : screen(slug, content);
    if ("problem" in screened) {
      report(file, "held", `not sent, ${screened.problem}`);
      continue;
    }
    if (sameAs(await team.read(`${slug}.md`), document)) {
      report(file, "already shared", "");
      continue;
    }
    const key = createHash("sha256").update(content).digest("hex");
    const known = journal[key];
    if (known?.status === "held") {
      report(file, "held", `held before, ${flatten(known.reason)}`);
      continue;
    }
    if (known?.status === "pending") {
      const outcome = await team.outcome(known.id).catch(() => null);
      if (outcome) await record(file, key, outcome);
      else report(file, "waiting", `sent before, request ${known.id}`);
      continue;
    }

    const submission: Submission = await service.submit({ version: 1, action: "save", slug, content });
    if (submission.status === "done") {
      await record(file, key, submission.outcome);
    } else if (submission.status === "pending") {
      await remember(key, { id: submission.id || randomUUID(), status: "pending", reason: "" });
      report(file, "waiting", `sent, request ${submission.id}`);
    } else {
      complete = false;
      if (submission.status === "waiting") await service.outbox.remove(submission.id);
      report(file, "stopped", hint(submission.problem, service.config.awsProfile));
      break;
    }
  }

  const summary = [...counts].map(([status, count]) => `${count} ${status}`).join(", ");
  write(summary ? `Done: ${summary}.` : "No memory files in this folder.");
  return complete;
}
