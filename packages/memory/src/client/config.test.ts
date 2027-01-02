import { execFileSync } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sandbox } from "../testing/sandbox.js";
import { loadConfig } from "./config.js";

let root: string;
let clean: () => Promise<void>;

beforeEach(async () => {
  const box = await sandbox();
  clean = box.clean;
  root = await realpath(box.root);
});

afterEach(() => clean());

describe("configuration", () => {
  it("keeps personal memories in the home folder by default", () => {
    expect(loadConfig({}, root, root)).toMatchObject({
      personalDir: join(root, ".memory-mcp", "personal"),
      team: null,
    });
  });

  it("shares the folder Claude Code uses for the project, from a subfolder too", async () => {
    const project = join(root, "my.project");
    await mkdir(join(project, "src"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: project });

    const { personalDir } = loadConfig({ MEMORY_PERSONAL_DIR: "claude-code" }, root, join(project, "src"));

    expect(personalDir).toBe(
      join(root, ".claude", "projects", project.replace(/[^A-Za-z0-9]/g, "-"), "memory"),
    );
  });

  it("refuses an address, a path or an author it cannot use", () => {
    expect(() => loadConfig({ MEMORY_TEAM_URL: "https://example.com" }, root)).toThrow("MEMORY_TEAM_URL");
    expect(() => loadConfig({ MEMORY_PERSONAL_DIR: "relative" }, root)).toThrow("MEMORY_PERSONAL_DIR");
    expect(() => loadConfig({ MEMORY_AUTHOR: "../x" }, root)).toThrow("MEMORY_AUTHOR");
  });
});
