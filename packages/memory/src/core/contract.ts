export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,79}$/;
export const TOPIC_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const AUTHOR_PATTERN = /^[A-Za-z0-9_+=,.@-]{1,64}$/;
export const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["memory"]);

export const MAX_CONTENT_BYTES = 32 * 1024;
export const MAX_REQUEST_BYTES = 96 * 1024;
export const INDEX_MAX_LINES = 180;
export const INDEX_MAX_BYTES = 24 * 1024;
export const INDEX_DESCRIPTION_CHARS = 160;

export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export const SCOPES = ["personal", "team"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export type Scope = (typeof SCOPES)[number];

export const REVIEWER_METADATA = ["author", "updated_by", "updated_at", "request"] as const;

export type MemoryRequest =
  | { version: 1; action: "save"; slug: string; content: string }
  | { version: 1; action: "remove"; slug: string }
  | { version: 1; action: "undo"; request: string };

export type OutcomeStatus = "shared" | "held" | "removed" | "undone" | "failed";

export interface Outcome {
  version: 1;
  id: string;
  action: MemoryRequest["action"];
  slug: string;
  status: OutcomeStatus;
  reason: string;
  at: string;
  previousVersionId: string | null;
}

export const TEAM_PREFIX = "team/";
export const INDEX_KEY = "team/MEMORY.md";

export const teamKey = (slug: string): string => `team/${slug}.md`;
export const topicKey = (topic: string): string => `team/topics/${topic}.md`;
export const incomingKey = (author: string, id: string): string => `incoming/${author}/${id}.json`;
export const outcomeKey = (author: string, id: string): string => `outcomes/${author}/${id}.json`;
export const attemptsKey = (author: string, id: string): string => `outcomes/${author}/${id}.attempts`;

export const isSlug = (value: unknown): value is string =>
  typeof value === "string" && SLUG_PATTERN.test(value) && !RESERVED_SLUGS.has(value);

export const isTopic = (value: unknown): value is string =>
  typeof value === "string" && TOPIC_PATTERN.test(value);

export const isAuthor = (value: unknown): value is string =>
  typeof value === "string" && AUTHOR_PATTERN.test(value) && value !== "." && value !== "..";

export const isRequestId = (value: unknown): value is string =>
  typeof value === "string" && REQUEST_ID_PATTERN.test(value);

export const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

function readObject(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseRequest(raw: string): MemoryRequest | null {
  const value = readObject(raw);
  if (!value || value.version !== 1) return null;
  const { action, slug, content, request } = value;
  if (action === "save" && typeof slug === "string" && typeof content === "string") {
    return { version: 1, action, slug, content };
  }
  if (action === "remove" && typeof slug === "string") return { version: 1, action, slug };
  if (action === "undo" && isRequestId(request)) return { version: 1, action, request };
  return null;
}

export function parseOutcome(raw: string): Outcome | null {
  const value = readObject(raw);
  if (!value || value.version !== 1) return null;
  const { id, action, slug, status, reason, at, previousVersionId } = value;
  if (!isRequestId(id)) return null;
  if (action !== "save" && action !== "remove" && action !== "undo") return null;
  if (
    status !== "shared" &&
    status !== "held" &&
    status !== "removed" &&
    status !== "undone" &&
    status !== "failed"
  ) {
    return null;
  }
  return {
    version: 1,
    id,
    action,
    slug: isSlug(slug) ? slug : "",
    status,
    reason: typeof reason === "string" ? reason : "",
    at: typeof at === "string" ? at : "",
    previousVersionId: typeof previousVersionId === "string" ? previousVersionId : null,
  };
}
