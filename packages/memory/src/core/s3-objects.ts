const MISSING = new Set(["NoSuchKey", "NoSuchVersion", "NotFound"]);

export const isMissingObject = (error: unknown): boolean =>
  error instanceof Error && MISSING.has(error.name);
