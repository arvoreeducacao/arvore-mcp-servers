#!/usr/bin/env node
import { loadConfig } from "./client/config.js";
import { describeFreshness } from "./client/freshness.js";
import { MemoryService } from "./client/service.js";
import { serve, VERSION } from "./server.js";

const USAGE = `Usage:
  memory-mcp         MCP server over stdio
  memory-mcp sync    refresh the copy of the team drawer, to check the setup
`;

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function runSync(): Promise<void> {
  const service = new MemoryService(loadConfig());
  if (!service.team) return print("No team drawer is configured. Set MEMORY_TEAM_URL.");
  const freshness = await service.team.refresh(true);
  if (freshness.problem) process.exitCode = 1;
  print(describeFreshness(freshness, service.config.awsProfile));
  print(`${(await service.team.all()).length} team memories.`);
  for (const notice of service.team.takeNotices()) print(notice);
}

async function main(command?: string): Promise<void> {
  if (!command) return serve(new MemoryService(loadConfig()));
  if (command === "sync") return runSync();
  if (command === "--version") return print(VERSION);
  if (command === "--help") return print(USAGE);
  process.stderr.write(USAGE);
  process.exitCode = 2;
}

main(process.argv[2]).catch((error: unknown) => {
  const reason = error instanceof Error ? (error.name === "ConfigError" ? error.message : error.name) : "unknown error";
  process.stderr.write(`memory-mcp: ${reason}\n`);
  process.exit(1);
});
