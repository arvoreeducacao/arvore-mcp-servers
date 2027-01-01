import {
  incomingKey,
  INDEX_KEY,
  isSlug,
  isTopic,
  outcomeKey,
  parseOutcome,
  parseRequest,
  REVIEWER_METADATA,
  TEAM_PREFIX,
  teamKey,
  topicKey,
  type MemoryRequest,
  type Outcome,
  type OutcomeStatus,
} from "./contract.js";
import { screen, sensitiveKind } from "./checks.js";
import { metadataText, parseMemory, serializeMemory, setMetadata, type MemoryDocument } from "./frontmatter.js";
import { buildIndex, indexEntry, type IndexEntry } from "./memory-index.js";
import { safeLine } from "./text.js";

export interface StoredObject {
  content: string;
  version: string | null;
  metadata: Record<string, string>;
}

export interface ListedObject {
  key: string;
  tag: string;
}

export interface ReviewStore {
  read(key: string): Promise<StoredObject | null>;
  readVersion(key: string, version: string): Promise<string | null>;
  write(key: string, content: string, metadata?: Record<string, string>): Promise<void>;
  remove(key: string): Promise<void>;
  list(prefix: string): Promise<ListedObject[]>;
}

export interface Verdict {
  decision: "share" | "hold";
  reason: string;
}

export type Judge = (input: { memory: string; current: string | null }) => Promise<Verdict>;

export class ReviewFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ReviewFailure";
  }
}

export interface ReviewInput {
  store: ReviewStore;
  author: string;
  id: string;
  request: MemoryRequest;
  judge: Judge | null;
  now: () => Date;
  retry: boolean;
  since?: string;
}

const PREVIOUS_VERSION = "previous-version";
const REASON_CHARS = 240;

export function makeOutcome(
  fields: Pick<Outcome, "id" | "action" | "slug" | "status" | "reason"> & {
    previousVersionId?: string | null;
  },
  now: Date,
): Outcome {
  const reason = safeLine(fields.reason, REASON_CHARS);
  return {
    version: 1,
    id: fields.id,
    action: fields.action,
    slug: isSlug(fields.slug) ? fields.slug : "",
    status: fields.status,
    reason: sensitiveKind(reason) ? "the reason was withheld" : reason,
    at: now.toISOString(),
    previousVersionId: fields.previousVersionId ?? null,
  };
}

export async function writeOutcome(store: ReviewStore, author: string, outcome: Outcome): Promise<void> {
  await store.write(outcomeKey(author, outcome.id), JSON.stringify(outcome));
}

export async function readOutcome(store: ReviewStore, author: string, id: string): Promise<Outcome | null> {
  const stored = await store.read(outcomeKey(author, id));
  return stored ? parseOutcome(stored.content) : null;
}

const parsedCache = new WeakMap<ReviewStore, Map<string, { tag: string; entry: IndexEntry | null }>>();

async function entriesOf(store: ReviewStore): Promise<IndexEntry[]> {
  const known = parsedCache.get(store) ?? new Map<string, { tag: string; entry: IndexEntry | null }>();
  parsedCache.set(store, known);
  const entries: IndexEntry[] = [];
  for (const { key, tag } of await store.list(TEAM_PREFIX)) {
    const name = key.slice(TEAM_PREFIX.length);
    if (name.includes("/") || !name.endsWith(".md") || key === INDEX_KEY) continue;
    const cached = known.get(key);
    let entry = cached?.tag === tag ? cached.entry : undefined;
    if (entry === undefined) {
      const stored = await store.read(key);
      entry = stored ? indexEntry(name.slice(0, -3), stored.content) : null;
      known.set(key, { tag, entry });
    }
    if (entry) entries.push(entry);
  }
  return entries;
}

async function writeWhenChanged(store: ReviewStore, key: string, content: string): Promise<void> {
  const current = await store.read(key);
  if (current?.content !== content) await store.write(key, content);
}

export async function rebuildIndex(store: ReviewStore): Promise<void> {
  const { index, topics } = buildIndex(await entriesOf(store));
  for (const [topic, content] of topics) await writeWhenChanged(store, topicKey(topic), content);
  await writeWhenChanged(store, INDEX_KEY, index);
  const prefix = `${TEAM_PREFIX}topics/`;
  for (const { key } of await store.list(prefix)) {
    const topic = key.slice(prefix.length, -3);
    if (isTopic(topic) && key === topicKey(topic) && !topics.has(topic)) await store.remove(key);
  }
}

function documentOf(stored: StoredObject | null): MemoryDocument | null {
  if (!stored) return null;
  try {
    return parseMemory(stored.content);
  } catch {
    return null;
  }
}

const metadataOf = (stored: StoredObject | null, key: string): string | undefined => {
  const document = documentOf(stored);
  return document ? metadataText(document, key) : undefined;
};

export const savedBy = (stored: StoredObject | null, author: string, request: string): boolean =>
  metadataOf(stored, "request") === request && metadataOf(stored, "updated_by") === author;

type Decision = Pick<Outcome, "slug" | "status" | "reason"> & { previousVersionId?: string | null };

const decide = (
  status: OutcomeStatus,
  slug: string,
  reason: string,
  previousVersionId?: string | null,
): Decision => ({ status, slug, reason, previousVersionId });

async function save(input: ReviewInput, slug: string, content: string): Promise<Decision> {
  const { store, author, id, judge, now, since } = input;
  const screened = screen(slug, content);
  if ("problem" in screened) return decide("held", slug, screened.problem);

  const key = teamKey(slug);
  const current = await store.read(key);
  if (savedBy(current, author, id)) {
    await rebuildIndex(store);
    return decide("shared", slug, "shared with the team", current?.metadata[PREVIOUS_VERSION] || null);
  }
  if (since && (metadataOf(current, "updated_at") ?? "") > since) {
    return decide("held", slug, "the memory changed while this was under review, so read it and save again");
  }

  const document = screened.document;
  for (const field of REVIEWER_METADATA) document.metadata.delete(field);
  if (judge) {
    const verdict = await judge({ memory: serializeMemory(document), current: current?.content ?? null });
    if (verdict.decision !== "share") {
      return decide("held", slug, verdict.reason || "the reviewer held it");
    }
  }

  setMetadata(document, "scope", "team");
  setMetadata(document, "author", metadataOf(current, "author") ?? author);
  setMetadata(document, "updated_by", author);
  setMetadata(document, "updated_at", now().toISOString());
  setMetadata(document, "request", id);

  const previousVersionId = current?.version ?? null;
  await store.write(key, serializeMemory(document), { [PREVIOUS_VERSION]: previousVersionId ?? "" });
  await rebuildIndex(store);
  const reason = current ? "updated the team memory" : "shared with the team";
  return decide("shared", slug, reason, previousVersionId);
}

async function remove(input: ReviewInput, slug: string): Promise<Decision> {
  const { store, author, retry } = input;
  if (!isSlug(slug)) return decide("held", slug, "the name is not valid");
  const current = await store.read(teamKey(slug));
  if (!current) {
    if (!retry) return decide("held", slug, "there is no team memory with this name");
    await rebuildIndex(store);
    return decide("removed", slug, "removed from the team");
  }
  if (metadataOf(current, "author") !== author) {
    return decide("held", slug, "only the first author can remove a team memory");
  }
  await store.remove(teamKey(slug));
  await rebuildIndex(store);
  return decide("removed", slug, "removed from the team", current.version);
}

async function closePending(input: ReviewInput, target: string): Promise<Outcome | null> {
  const { store, author, now } = input;
  const pending = await store.read(incomingKey(author, target));
  const request = pending ? parseRequest(pending.content) : null;
  if (request?.action !== "save") return null;
  const { slug } = request;
  const current = isSlug(slug) ? await store.read(teamKey(slug)) : null;
  const closed = makeOutcome(
    savedBy(current, author, target)
      ? {
          id: target,
          action: "save",
          slug,
          status: "shared",
          reason: "shared with the team",
          previousVersionId: current?.metadata[PREVIOUS_VERSION] || null,
        }
      : { id: target, action: "save", slug, status: "undone", reason: "cancelled before review" },
    now(),
  );
  await writeOutcome(store, author, closed);
  await store.remove(incomingKey(author, target));
  return closed;
}

async function undo(input: ReviewInput, target: string): Promise<Decision> {
  const { store, author, retry } = input;
  const reviewed = await readOutcome(store, author, target);
  const original = reviewed ?? (await closePending(input, target));
  if (!original) return decide("held", "", "there is no request of yours with that id");
  const { slug, previousVersionId } = original;
  if (!reviewed && original.status === "undone") {
    return decide("undone", slug, "cancelled before it was reviewed");
  }
  if (original.action !== "save" || original.status !== "shared" || !isSlug(slug)) {
    return decide("held", slug, "only a save that was shared can be undone");
  }
  const key = teamKey(slug);
  const current = await store.read(key);
  const previous = previousVersionId ? await store.readVersion(key, previousVersionId) : null;
  if (previousVersionId && previous === null) {
    return decide("held", slug, "the previous version is no longer available");
  }
  if (savedBy(current, author, target)) {
    if (previous === null) await store.remove(key);
    else await store.write(key, previous);
  } else if (!retry || (current?.content ?? null) !== previous) {
    return decide("held", slug, "the memory changed after that save, so it was not undone");
  }
  await rebuildIndex(store);
  return decide("undone", slug, previous === null ? "removed the new memory" : "restored the previous version");
}

function apply(input: ReviewInput): Promise<Decision> {
  const { request } = input;
  if (request.action === "save") return save(input, request.slug, request.content);
  if (request.action === "remove") return remove(input, request.slug);
  return undo(input, request.request);
}

export async function review(input: ReviewInput): Promise<Outcome> {
  const { store, author, id, request, now } = input;
  const decision = await apply(input);
  const outcome = makeOutcome({ id, action: request.action, ...decision }, now());
  await writeOutcome(store, author, outcome);
  return outcome;
}
