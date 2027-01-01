import {
  attemptsKey,
  incomingKey,
  isAuthor,
  isRequestId,
  MAX_REQUEST_BYTES,
  parseRequest,
  teamKey,
  type MemoryRequest,
  type Outcome,
} from "../core/contract.js";
import { metadataText, parseMemory } from "../core/frontmatter.js";
import {
  makeOutcome,
  readOutcome,
  review,
  ReviewFailure,
  writeOutcome,
  type Judge,
  type ReviewStore,
} from "../core/review.js";

export const MAX_ATTEMPTS = 3;

export interface S3Event {
  Records?: Array<{
    s3?: { bucket?: { name?: string }; object?: { key?: string; size?: number } };
  }>;
}

export interface HandlerDependencies {
  store: ReviewStore;
  judge: Judge;
  bucket: string;
  now: () => Date;
  log: (entry: Record<string, string | number>) => void;
}

interface Incoming {
  author: string;
  id: string;
}

export function parseIncomingKey(raw: string): Incoming | null {
  let key: string;
  try {
    key = decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return null;
  }
  const match = /^incoming\/([^/]+)\/([^/]+)\.json$/.exec(key);
  if (!match || !isAuthor(match[1]) || !isRequestId(match[2])) return null;
  return { author: match[1], id: match[2] };
}

export function failureCode(error: unknown): string {
  if (error instanceof ReviewFailure) return error.code;
  return error instanceof Error ? error.name : "unknown";
}

async function finish(store: ReviewStore, { author, id }: Incoming): Promise<void> {
  await store.remove(incomingKey(author, id));
  if (await store.read(attemptsKey(author, id))) await store.remove(attemptsKey(author, id));
}

async function writtenBy(store: ReviewStore, slug: string, id: string) {
  const stored = await store.read(teamKey(slug));
  if (!stored) return null;
  try {
    return metadataText(parseMemory(stored.content), "request") === id ? stored : null;
  } catch {
    return null;
  }
}

async function lastWord(
  deps: HandlerDependencies,
  { author, id }: Incoming,
  request: MemoryRequest,
): Promise<Outcome> {
  const { store, now } = deps;
  const existing = await readOutcome(store, author, id);
  if (existing) return existing;
  const slug = request.action === "undo" ? "" : request.slug;
  const written = request.action === "save" ? await writtenBy(store, slug, id) : null;
  const outcome = makeOutcome(
    written
      ? {
          id,
          action: request.action,
          slug,
          status: "shared",
          reason: "shared with the team, but the index could not be rebuilt",
          previousVersionId: written.metadata["previous-version"] || null,
        }
      : {
          id,
          action: request.action,
          slug,
          status: "failed",
          reason: "the review could not finish, so try again later",
        },
    now(),
  );
  await writeOutcome(store, author, outcome);
  return outcome;
}

async function handleRequest(
  deps: HandlerDependencies,
  incoming: Incoming,
  size: number,
): Promise<void> {
  const { store, judge, now, log } = deps;
  const { author, id } = incoming;
  const inbox = incomingKey(author, id);

  const refuse = async (reason: string): Promise<void> => {
    await writeOutcome(
      store,
      author,
      makeOutcome({ id, action: "save", slug: "", status: "held", reason }, now()),
    );
    await store.remove(inbox);
    log({ id, author, status: "held" });
  };

  if (await readOutcome(store, author, id)) {
    if (await store.read(inbox)) await finish(store, incoming);
    log({ id, author, status: "already-reviewed" });
    return;
  }
  if (size > MAX_REQUEST_BYTES) return refuse("it is larger than 32 KB");
  const stored = await store.read(inbox);
  if (!stored) {
    log({ id, author, status: "gone" });
    return;
  }
  const request = parseRequest(stored.content);
  if (!request) return refuse("the reviewer does not understand this request");

  const attempts = Number((await store.read(attemptsKey(author, id)))?.content) || 0;
  try {
    const outcome = await review({ store, author, id, request, judge, now, retry: attempts > 0 });
    await finish(store, incoming);
    log({ id, author, action: request.action, status: outcome.status });
  } catch (error) {
    const attempt = attempts + 1;
    const code = failureCode(error);
    log({ id, author, action: request.action, status: "error", attempt, code });
    if (attempt < MAX_ATTEMPTS) {
      await store.write(attemptsKey(author, id), String(attempt));
      throw new ReviewFailure(code);
    }
    const outcome = await lastWord(deps, incoming, request);
    await finish(store, incoming);
    log({ id, author, action: request.action, status: outcome.status });
    throw new ReviewFailure(code);
  }
}

export function createHandler(deps: HandlerDependencies): (event: S3Event) => Promise<void> {
  return async (event) => {
    for (const record of event.Records ?? []) {
      const incoming =
        record.s3?.bucket?.name === deps.bucket
          ? parseIncomingKey(record.s3.object?.key ?? "")
          : null;
      if (!incoming) {
        deps.log({ status: "ignored" });
        continue;
      }
      try {
        await handleRequest(deps, incoming, record.s3?.object?.size ?? 0);
      } catch (error) {
        throw new Error(`review failed: ${failureCode(error)}`);
      }
    }
  };
}
