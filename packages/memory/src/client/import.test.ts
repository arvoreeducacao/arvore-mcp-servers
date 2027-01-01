import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryFile } from "../testing/fixtures.js";
import { configFor, sandbox } from "../testing/sandbox.js";
import { createService } from "./create.js";
import { importFolder, topicsFromIndex } from "./import.js";

let root: string;
let clean: () => Promise<void>;
let folder: string;
let team: string;

const run = async (): Promise<{ ok: boolean; output: string }> => {
  const lines: string[] = [];
  const service = createService(
    configFor(root, { MEMORY_TEAM_URL: pathToFileURL(team).href, MEMORY_AUTHOR: "jane" }),
  );
  const ok = await importFolder(service, { folder, topicFromIndex: true }, (line) => lines.push(line));
  return { ok, output: lines.join("\n") };
};

beforeEach(async () => {
  ({ root, clean } = await sandbox());
  folder = join(root, "notes");
  team = join(root, "team-drawer");
  await mkdir(folder);
});

afterEach(() => clean());

describe("import", () => {
  it("reads the topic of each file from the headings of the index", () => {
    const topics = topicsFromIndex(
      "# Team\n- [x](loose.md)\n## Banco de Dados\n- [a](first.md) — y, [b](second.md)\n## API\n- [c](third.md)\n",
    );
    expect([...topics]).toEqual([
      ["first", "banco-de-dados"],
      ["second", "banco-de-dados"],
      ["third", "api"],
    ]);
  });

  it("sends team facts, skips the rest and is safe to run again", async () => {
    const secret = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");
    await writeFile(join(folder, "MEMORY.md"), "## Database\n- [a](old_style_name.md)\n");
    await writeFile(join(folder, "old_style_name.md"), memoryFile("Old style", "A fact: with a colon"));
    await writeFile(join(folder, "mine.md"), memoryFile("mine", "x", "y", { scope: "personal" }));
    await writeFile(join(folder, "leaky.md"), memoryFile("leaky", "x", secret));
    await writeFile(join(folder, "plain.md"), "no front matter");
    await writeFile(join(root, "outside.md"), memoryFile("linked", "outside"));
    await symlink(join(root, "outside.md"), join(folder, "linked.md"));

    const first = await run();

    expect(first.ok).toBe(true);
    expect(first.output).toContain("old_style_name.md: shared");
    expect(first.output).toContain("mine.md: skipped (it is marked as personal)");
    expect(first.output).toContain("leaky.md: held (not sent, it looks like it contains a cloud access key)");
    expect(first.output).toContain("plain.md: skipped");
    expect(first.output).not.toContain("linked.md");
    expect(first.output).not.toContain(secret);
    const shared = await readFile(join(team, "team", "old-style-name.md"), "utf8");
    expect(shared).toContain("name: old-style-name\n");
    expect(shared).toContain("  topic: database\n");

    const second = await run();

    expect(second.output).toContain("old_style_name.md: already shared");
    expect(await readFile(join(team, "team", "old-style-name.md"), "utf8")).toBe(shared);
  });
});
