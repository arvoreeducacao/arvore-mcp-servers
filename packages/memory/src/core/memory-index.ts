import {
  byteLength,
  INDEX_DESCRIPTION_CHARS,
  INDEX_MAX_BYTES,
  INDEX_MAX_LINES,
  isSlug,
  isTopic,
} from "./contract.js";
import { metadataText, parseMemory } from "./frontmatter.js";
import { safeLine } from "./text.js";

export interface IndexEntry {
  slug: string;
  description: string;
  topic: string | null;
}

export interface IndexLimits {
  maxLines: number;
  maxBytes: number;
}

export type LineWriter = (slug: string, description: string) => string;

export interface BuiltIndex {
  index: string;
  topics: Map<string, string>;
}

interface Line {
  text: string;
  memories: number;
}

const SHORT_DESCRIPTION_CHARS = 80;
const DEFAULT_LIMITS: IndexLimits = { maxLines: INDEX_MAX_LINES, maxBytes: INDEX_MAX_BYTES };

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const indexLine: LineWriter = (slug, description) =>
  `- [${slug}](${slug}.md) — ${safeLine(description, INDEX_DESCRIPTION_CHARS)}`;

export const shortIndexLine: LineWriter = (slug, description) =>
  `- ${slug}: ${safeLine(description, SHORT_DESCRIPTION_CHARS)}`;

export function indexEntry(slug: string, content: string): IndexEntry | null {
  if (!isSlug(slug)) return null;
  try {
    const document = parseMemory(content);
    const topic = metadataText(document, "topic");
    return { slug, description: document.description, topic: isTopic(topic) ? topic : null };
  } catch {
    return null;
  }
}

const join = (lines: Line[]): string => lines.map((line) => `${line.text}\n`).join("");

const fits = (lines: Line[], limits: IndexLimits): boolean =>
  lines.length <= limits.maxLines && byteLength(join(lines)) <= limits.maxBytes;

function group(heading: string, entries: IndexEntry[], write: LineWriter): Line[] {
  return [
    { text: `## ${heading}`, memories: 0 },
    ...entries.map((entry) => ({ text: write(entry.slug, entry.description), memories: 1 })),
  ];
}

function truncate(lines: Line[], limits: IndexLimits): Line[] {
  const kept = lines.slice();
  let hidden = 0;
  const notice = (): Line => ({
    text: `- ${hidden} more memories are not listed here, find them with memory_search`,
    memories: 0,
  });
  while (kept.length && !fits([...kept, notice()], limits)) {
    hidden += kept.pop()?.memories ?? 0;
  }
  return hidden ? [...kept, notice()] : kept;
}

export function buildIndex(
  entries: IndexEntry[],
  limits: IndexLimits = DEFAULT_LIMITS,
  write: LineWriter = indexLine,
): BuiltIndex {
  const sorted = entries.slice().sort((a, b) => byText(a.slug, b.slug));
  const byTopic = new Map<string, IndexEntry[]>();
  const loose: IndexEntry[] = [];
  for (const entry of sorted) {
    if (!entry.topic) {
      loose.push(entry);
      continue;
    }
    const grouped = byTopic.get(entry.topic);
    if (grouped) grouped.push(entry);
    else byTopic.set(entry.topic, [entry]);
  }

  const names = [...byTopic.keys()].sort(byText);
  const topics = new Map(names.map((name) => [name, join(group(name, byTopic.get(name) ?? [], indexLine))]));
  const collapsed = new Set<string>();

  const render = (): Line[] => [
    ...names
      .filter((name) => collapsed.has(name))
      .map((name) => {
        const count = byTopic.get(name)?.length ?? 0;
        return { text: `- [${name}](topics/${name}.md) — ${count} memories`, memories: count };
      }),
    ...names
      .filter((name) => !collapsed.has(name))
      .flatMap((name) => group(name, byTopic.get(name) ?? [], write)),
    ...(loose.length ? group("(no topic)", loose, write) : []),
  ];

  const biggestFirst = names.slice().sort((a, b) => {
    const count = (byTopic.get(b)?.length ?? 0) - (byTopic.get(a)?.length ?? 0);
    const size = byteLength(topics.get(b) ?? "") - byteLength(topics.get(a) ?? "");
    return count || size || byText(a, b);
  });

  let lines = render();
  for (const name of biggestFirst) {
    if (fits(lines, limits)) break;
    collapsed.add(name);
    lines = render();
  }
  return { index: join(fits(lines, limits) ? lines : truncate(lines, limits)), topics };
}
