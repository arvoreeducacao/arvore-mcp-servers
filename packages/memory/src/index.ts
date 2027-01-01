#!/usr/bin/env node
import { spawn } from "node:child_process";
import { loadConfig } from "./client/config.js";
import { createService } from "./client/create.js";
import { describeFreshness } from "./client/freshness.js";
import { importFolder } from "./client/import.js";
import { REFRESH_INTERVAL_MS } from "./client/mirror.js";
import { S3Team } from "./client/s3-team.js";
import { DEFAULT_WAIT } from "./client/service.js";
import { SESSION_MAX_CHARS, sessionIndex } from "./client/session.js";
import { serve, VERSION } from "./server.js";

const USAGE = `Usage:
  memory-mcp                                        MCP server over stdio
  memory-mcp index [--team-only] [--max-chars <n>]  print the indexes, for a session-start hook
  memory-mcp sync [--quiet]                         refresh the team cache and send what is waiting
  memory-mcp import <folder> [--topic-from-index]   send every memory file of a folder to the team
`;

const FIRST_SYNC_MS = 4_000;

class UsageError extends Error {}

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function flagsOf(args: string[], allowed: string[]): Set<string> {
  const unknown = args.find((arg) => arg.startsWith("--") && !allowed.includes(arg));
  if (unknown) throw new UsageError(`unknown option ${unknown}`);
  return new Set(args.filter((arg) => arg.startsWith("--")));
}

function exitAfterPrinting(text: string): void {
  process.stdout.write(`${text}\n`, () => process.exit(0));
}

function refreshInBackground(): void {
  spawn(process.execPath, [...process.execArgv, process.argv[1], "sync", "--quiet"], {
    detached: true,
    stdio: "ignore",
  }).unref();
}

async function runIndex(args: string[]): Promise<void> {
  try {
    const at = args.indexOf("--max-chars");
    const maxChars = at >= 0 ? Number(args[at + 1]) || SESSION_MAX_CHARS : SESSION_MAX_CHARS;
    const service = createService(loadConfig());
    const team = service.team;
    if (team instanceof S3Team) {
      const { attemptedAt } = await team.cached();
      if (!attemptedAt) {
        await Promise.race([
          service.refresh(),
          new Promise((resolve) => setTimeout(resolve, FIRST_SYNC_MS)),
        ]);
      } else if (Date.now() - attemptedAt >= REFRESH_INTERVAL_MS) {
        refreshInBackground();
      }
    }
    exitAfterPrinting(await sessionIndex(service, { teamOnly: args.includes("--team-only"), maxChars }));
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown error";
    exitAfterPrinting(`memory-mcp could not read the memory (${name}). The session goes on without it.`);
  }
}

async function runSync(args: string[]): Promise<void> {
  const quiet = flagsOf(args, ["--quiet"]).has("--quiet");
  const service = createService(loadConfig());
  if (!service.team) {
    if (!quiet) print("No team drawer is configured. Set MEMORY_TEAM_URL.");
    return;
  }
  const freshness = await service.team.refresh(true);
  if (!freshness.problem) await service.flush(DEFAULT_WAIT.timeoutMs);
  if (freshness.problem) process.exitCode = 1;
  if (quiet) return;
  print(describeFreshness(freshness, service.config.awsProfile));
  for (const notice of await service.outbox.takeNotices()) print(notice);
}

async function runImport(args: string[]): Promise<void> {
  const flags = flagsOf(args, ["--topic-from-index"]);
  const folders = args.filter((arg) => !arg.startsWith("--"));
  if (folders.length !== 1) throw new UsageError("import takes one folder");
  const ok = await importFolder(
    createService(loadConfig()),
    { folder: folders[0], topicFromIndex: flags.has("--topic-from-index") },
    print,
  );
  if (!ok) process.exitCode = 1;
}

async function main([command, ...args]: string[]): Promise<void> {
  if (!command) return serve(createService(loadConfig()));
  if (command === "index") return runIndex(args);
  if (command === "sync") return runSync(args);
  if (command === "import") return runImport(args);
  if (command === "--version") return print(VERSION);
  if (command === "--help" || command === "help") return print(USAGE);
  throw new UsageError(`unknown command ${command}`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const usage = error instanceof UsageError;
  const name = error instanceof Error ? error.name : "unknown error";
  const message = usage || name === "ConfigError" ? (error as Error).message : name;
  process.stderr.write(`memory-mcp: ${message}\n${usage ? USAGE : ""}`);
  process.exit(usage ? 2 : 1);
});
