export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,79}$/;
export const TOPIC_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const AUTHOR_PATTERN = /^[A-Za-z0-9_+=,.@-]{1,64}$/;
export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["memory"]);

export const MAX_CONTENT_BYTES = 32 * 1024;
export const INDEX_MAX_LINES = 180;
export const INDEX_MAX_BYTES = 24 * 1024;
export const INDEX_DESCRIPTION_CHARS = 160;

export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export const SCOPES = ["personal", "team"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export type Scope = (typeof SCOPES)[number];

export const TEAM_STAMPS = ["author", "updated_by", "updated_at", "request"] as const;

export const isSlug = (value: unknown): value is string =>
  typeof value === "string" && SLUG_PATTERN.test(value) && !RESERVED_SLUGS.has(value);

export const isTopic = (value: unknown): value is string =>
  typeof value === "string" && TOPIC_PATTERN.test(value);

export const isAuthor = (value: unknown): value is string =>
  typeof value === "string" && AUTHOR_PATTERN.test(value) && value !== "." && value !== "..";

export const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");
