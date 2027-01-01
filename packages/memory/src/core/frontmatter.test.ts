import { describe, expect, it } from "vitest";
import { metadataText, parseMemory, serializeMemory, setMetadata } from "./frontmatter.js";

const CLAUDE_FILE = `---
name: build-cache
description: "Builds: the cache \\"warm\\" step is required (see #12)"
metadata:
  node_type: memory
  type: project
  scope: personal
  originSessionId: 5f0c2b1e-0000-4000-8000-000000000000
  modified: 2026-03-04T10:11:12.000Z
---

Run the warm step first. Não pule: a falha é silenciosa.
`;

describe("front matter", () => {
  it("reads the shape coding agents write today", () => {
    const document = parseMemory(CLAUDE_FILE);
    expect(document.name).toBe("build-cache");
    expect(document.description).toBe('Builds: the cache "warm" step is required (see #12)');
    expect(metadataText(document, "originSessionId")).toBe("5f0c2b1e-0000-4000-8000-000000000000");
    expect(metadataText(document, "modified")).toBe("2026-03-04T10:11:12.000Z");
    expect(document.body).toBe("Run the warm step first. Não pule: a falha é silenciosa.");
  });

  it("keeps every key and value through a round trip and is stable", () => {
    const first = serializeMemory(parseMemory(CLAUDE_FILE));
    expect(parseMemory(first)).toEqual(parseMemory(CLAUDE_FILE));
    expect(serializeMemory(parseMemory(first))).toBe(first);
    expect(first).toContain("  modified: 2026-03-04T10:11:12.000Z\n");
  });

  it("reads unquoted descriptions with colons, hashes and accents as written", () => {
    const source = "---\nname: a-b\ndescription: Atenção: avisos vão para #alerts: sempre\n---\nbody";
    const document = parseMemory(source);
    expect(document.description).toBe("Atenção: avisos vão para #alerts: sempre");
    expect(parseMemory(serializeMemory(document)).description).toBe(document.description);
  });

  it("reads single quotes, block text, lists, carriage returns and a byte order mark", () => {
    const source =
      "\uFEFF---\r\nname: 'a-b'\r\ndescription: >-\r\n  two\r\n  lines\r\ntags: [x, 'y, z']\r\nmetadata:\r\n  type: 'it''s'\r\n  links:\r\n    - one\r\n    - two\r\n---\r\nbody\r\n";
    const document = parseMemory(source);
    expect(document.name).toBe("a-b");
    expect(document.description).toBe("two lines");
    expect(metadataText(document, "type")).toBe("it's");
    const again = parseMemory(serializeMemory(document));
    expect(again.extra.get("tags")).toEqual(document.extra.get("tags"));
    expect(again.metadata.get("links")).toEqual(document.metadata.get("links"));
  });

  it("keeps values that look like other types as strings", () => {
    const document = parseMemory('---\nname: "123"\ndescription: "true"\n---\n');
    expect(serializeMemory(document)).toContain('name: "123"\ndescription: "true"\n');
  });

  it("drops a value when it is unset", () => {
    const document = parseMemory(CLAUDE_FILE);
    setMetadata(document, "scope", undefined);
    expect(serializeMemory(document)).not.toContain("scope:");
  });

  it.each([
    ["no front matter", "just text"],
    ["an unclosed block", "---\nname: a\n"],
    ["a repeated key", "---\nname: a\nname: b\n---\n"],
    ["a quoted key", '---\nname: a\n"author": someone\n---\n'],
    ["a repeated metadata key", "---\nname: a\nmetadata:\n  author: x\n  author: y\n---\n"],
    ["inline metadata", "---\nname: a\nmetadata: {author: x}\n---\n"],
    ["a nested map", "---\nname: a\nmetadata:\n  more:\n    author: x\n---\n"],
  ])("refuses %s", (_label, source) => {
    expect(() => parseMemory(source)).toThrow();
  });
});
