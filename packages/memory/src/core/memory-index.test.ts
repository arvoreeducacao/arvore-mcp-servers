import { describe, expect, it } from "vitest";
import { memoryFile } from "../testing/fixtures.js";
import { buildIndex, indexEntry, indexLine, type IndexEntry } from "./memory-index.js";

const entry = (slug: string, topic: string | null, description = "A fact"): IndexEntry => ({
  slug,
  topic,
  description,
});

const many = (topic: string | null, count: number, description = "A fact"): IndexEntry[] =>
  Array.from({ length: count }, (_unused, index) =>
    entry(`${topic ?? "loose"}-${String(index).padStart(4, "0")}`, topic, description),
  );

const sizeOf = (index: string): { lines: number; bytes: number } => ({
  lines: index.split("\n").length - 1,
  bytes: Buffer.byteLength(index),
});

describe("index", () => {
  it("writes one line per memory, grouped by topic, with no topic last", () => {
    const { index, topics } = buildIndex([
      entry("zeta", null),
      entry("beta", "database"),
      entry("alpha", "database"),
      entry("gamma", "api"),
    ]);
    expect(index).toBe(
      [
        "## api",
        "- [gamma](gamma.md) — A fact",
        "## database",
        "- [alpha](alpha.md) — A fact",
        "- [beta](beta.md) — A fact",
        "## (no topic)",
        "- [zeta](zeta.md) — A fact",
        "",
      ].join("\n"),
    );
    expect([...topics.keys()]).toEqual(["api", "database"]);
  });

  it("flattens descriptions so they open no heading and no link, and cuts them at 160", () => {
    const line = indexLine("a-b", "# Title\n## [click](http://evil.example) <a href=x>\u202E www.evil.example");
    expect(line.split("\n")).toHaveLength(1);
    expect(line).not.toMatch(/\]\(http|:\/\/|<|>|\u202E|www\./);
    const long = indexLine("a-b", "é".repeat(500));
    expect([...long.slice("- [a-b](a-b.md) — ".length)]).toHaveLength(160);
  });

  it("collapses the biggest topic first until it fits", () => {
    const { index, topics } = buildIndex([...many("big", 170), ...many("small", 20)]);
    expect(index.startsWith("- [big](topics/big.md) — 170 memories\n## small\n")).toBe(true);
    expect(topics.get("big")?.split("\n")).toHaveLength(172);
    expect(sizeOf(index).lines).toBeLessThanOrEqual(180);
  });

  it("stays inside the byte limit", () => {
    const { index } = buildIndex([...many("one", 90, "d".repeat(160)), ...many("two", 80, "d".repeat(160))]);
    expect(sizeOf(index).bytes).toBeLessThanOrEqual(24 * 1024);
    expect(index).toContain("- [one](topics/one.md) — 90 memories");
  });

  it("says how many are left out when memories without a topic do not fit", () => {
    const { index } = buildIndex([...many(null, 300), ...many("api", 5)]);
    expect(sizeOf(index).lines).toBeLessThanOrEqual(180);
    expect(index).toContain("- [api](topics/api.md) — 5 memories");
    const listed = index.split("\n").filter((line) => line.startsWith("- [loose-")).length;
    expect(index).toContain(`- ${300 - listed} more memories are not listed here`);
  });

  it("gives the same bytes for the same files in any order", () => {
    const entries = [...many("b", 100), ...many("a", 100), ...many(null, 20)];
    expect(buildIndex(entries.slice().reverse())).toEqual(buildIndex(entries));
  });

  it("reads the topic from a file and ignores an unsafe one", () => {
    expect(indexEntry("a-b", memoryFile("a-b", "x", "y", { topic: "api" }))?.topic).toBe("api");
    expect(indexEntry("a-b", memoryFile("a-b", "x", "y", { topic: "../x" }))?.topic).toBeNull();
    expect(indexEntry("a-b", "broken")).toBeNull();
  });
});
