import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../client/config.js";

export async function sandbox(): Promise<{ root: string; clean: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "memory-mcp-"));
  return { root, clean: () => rm(root, { recursive: true, force: true }) };
}

export function configFor(root: string, env: Record<string, string> = {}): Config {
  return loadConfig(
    {
      MEMORY_PERSONAL_DIR: join(root, "personal"),
      MEMORY_CACHE_DIR: join(root, "cache"),
      ...env,
    },
    root,
  );
}
