import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TeamLocation =
  | { kind: "s3"; url: string; bucket: string; prefix: string }
  | { kind: "file"; url: string; root: string };

export interface Config {
  personalDir: string;
  team: TeamLocation | null;
  cacheDir: string;
  awsProfile?: string;
  awsRegion?: string;
  author?: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function directory(value: string, name: string, home: string): string {
  const expanded = value === "~" || value.startsWith("~/") ? join(home, value.slice(1)) : value;
  if (!isAbsolute(expanded)) throw new ConfigError(`${name} must be an absolute path or start with ~/`);
  return resolve(expanded);
}

export function parseTeamUrl(url: string): TeamLocation {
  const s3 = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])(?:\/(.*))?$/.exec(url);
  if (s3) {
    const segments = (s3[2] ?? "").split("/").filter(Boolean);
    if (segments.some((segment) => !/^[A-Za-z0-9._=-]+$/.test(segment) || /^\.\.?$/.test(segment))) {
      throw new ConfigError("MEMORY_TEAM_URL has a prefix with characters that are not allowed");
    }
    const prefix = segments.length ? `${segments.join("/")}/` : "";
    return { kind: "s3", url: `s3://${s3[1]}/${prefix}`, bucket: s3[1], prefix };
  }
  if (url.startsWith("file:///")) {
    const root = resolve(fileURLToPath(url));
    return { kind: "file", url: `file://${root}`, root };
  }
  throw new ConfigError("MEMORY_TEAM_URL must be s3://bucket[/prefix] or file:///absolute/path");
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): Config {
  const read = (name: string): string | undefined => env[name]?.trim() || undefined;
  const team = read("MEMORY_TEAM_URL");
  const cacheHome = read("XDG_CACHE_HOME");
  const defaultCache = join(cacheHome && isAbsolute(cacheHome) ? cacheHome : join(home, ".cache"), "memory-mcp");
  return {
    personalDir: directory(
      read("MEMORY_PERSONAL_DIR") ?? join(home, ".memory-mcp", "personal"),
      "MEMORY_PERSONAL_DIR",
      home,
    ),
    team: team ? parseTeamUrl(team) : null,
    cacheDir: directory(read("MEMORY_CACHE_DIR") ?? defaultCache, "MEMORY_CACHE_DIR", home),
    awsProfile: read("MEMORY_AWS_PROFILE"),
    awsRegion: read("MEMORY_AWS_REGION"),
    author: read("MEMORY_AUTHOR"),
  };
}
