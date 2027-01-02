import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isAuthor } from "../core/contract.js";

export type TeamLocation =
  | { kind: "s3"; url: string; bucket: string }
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
  const bucket = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/?$/.exec(url)?.[1];
  if (bucket) return { kind: "s3", url: `s3://${bucket}/`, bucket };
  if (url.startsWith("file:///")) {
    const root = resolve(fileURLToPath(url));
    return { kind: "file", url: `file://${root}`, root };
  }
  throw new ConfigError("MEMORY_TEAM_URL must be s3://bucket or file:///absolute/path");
}

export const CLAUDE_CODE = "claude-code";

function projectRoot(cwd: string): string {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return dirname(resolve(cwd, common.trim()));
  } catch {
    return resolve(cwd);
  }
}

export function claudeCodeMemory(cwd: string, claudeHome: string): string {
  return join(claudeHome, "projects", projectRoot(cwd).replace(/[^A-Za-z0-9]/g, "-"), "memory");
}

function personalDirectory(value: string | undefined, claudeHome: string | undefined, cwd: string, home: string): string {
  if (value === CLAUDE_CODE) {
    return claudeCodeMemory(cwd, directory(claudeHome ?? join(home, ".claude"), "CLAUDE_CONFIG_DIR", home));
  }
  return directory(value ?? join(home, ".memory-mcp", "personal"), "MEMORY_PERSONAL_DIR", home);
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  cwd: string = process.cwd(),
): Config {
  const read = (name: string): string | undefined => env[name]?.trim() || undefined;
  const team = read("MEMORY_TEAM_URL");
  const cacheHome = read("XDG_CACHE_HOME");
  const author = read("MEMORY_AUTHOR");
  if (author && !isAuthor(author)) {
    throw new ConfigError("MEMORY_AUTHOR has characters that are not allowed");
  }
  const defaultCache = join(cacheHome && isAbsolute(cacheHome) ? cacheHome : join(home, ".cache"), "memory-mcp");
  return {
    personalDir: personalDirectory(read("MEMORY_PERSONAL_DIR"), read("CLAUDE_CONFIG_DIR"), cwd, home),
    team: team ? parseTeamUrl(team) : null,
    cacheDir: directory(read("MEMORY_CACHE_DIR") ?? defaultCache, "MEMORY_CACHE_DIR", home),
    awsProfile: read("MEMORY_AWS_PROFILE"),
    awsRegion: read("MEMORY_AWS_REGION"),
    author,
  };
}
