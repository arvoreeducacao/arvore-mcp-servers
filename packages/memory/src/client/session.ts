import { INDEX_MAX_LINES } from "../core/contract.js";
import { buildIndex, indexEntry, shortIndexLine, type IndexEntry } from "../core/memory-index.js";
import { describeFreshness } from "./freshness.js";
import { frameTeamText } from "./frame.js";
import type { MemoryService } from "./service.js";

export const SESSION_MAX_CHARS = 9_500;
const OVERHEAD_CHARS = 900;

export interface SessionOptions {
  teamOnly: boolean;
  maxChars: number;
}

async function compactTeamIndex(service: MemoryService, maxBytes: number): Promise<string> {
  const entries: IndexEntry[] = [];
  for (const slug of (await service.team?.slugs()) ?? []) {
    const raw = await service.team?.read(`${slug}.md`);
    const entry = raw ? indexEntry(slug, raw) : null;
    if (entry) entries.push(entry);
  }
  return buildIndex(entries, { maxLines: INDEX_MAX_LINES, maxBytes }, shortIndexLine).index;
}

function cutLines(text: string, maxChars: number, rest: string): string {
  if (text.length <= maxChars) return text;
  const kept = text.slice(0, Math.max(0, maxChars - rest.length - 1));
  return `${kept.slice(0, kept.lastIndexOf("\n") + 1)}${rest}`;
}

export async function sessionIndex(
  service: MemoryService,
  { teamOnly, maxChars }: SessionOptions,
): Promise<string> {
  const notices = (await service.outbox.takeNotices()).join("\n");
  const personal = teamOnly ? "" : (await service.personal.index()).trim();
  const blocks: string[] = notices ? [notices] : [];
  const room = Math.max(1_000, maxChars - OVERHEAD_CHARS - notices.length);

  if (service.team) {
    const freshness = await service.team.cached();
    const budget = Math.max(500, room - Math.min(personal.length, Math.floor(room * 0.4)));
    let index = (await service.team.read("MEMORY.md")) ?? "";
    if (index.length > budget) index = await compactTeamIndex(service, budget);
    blocks.push(
      [
        describeFreshness(freshness, service.config.awsProfile),
        `Read one with memory_read, or open ${service.team.directory}/<name>.md.`,
        index.trim() ? frameTeamText(index) : "No team memories yet.",
      ].join("\n"),
    );
  }

  if (personal) {
    const used = blocks.join("\n\n").length;
    const left = Math.max(500, maxChars - used - 200);
    blocks.push(
      [
        `Personal memory, only on this computer, in ${service.personal.directory}:`,
        cutLines(personal, left, `More in ${service.personal.directory}/MEMORY.md`),
      ].join("\n"),
    );
  }

  return blocks.join("\n\n");
}
