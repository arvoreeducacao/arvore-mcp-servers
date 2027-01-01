import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createService } from "./client/create.js";
import { buildServer } from "./server.js";
import { configFor, sandbox } from "./testing/sandbox.js";

let clean: () => Promise<void>;

afterEach(() => clean());

describe("MCP server", () => {
  it("offers the six tools and works alone", async () => {
    const box = await sandbox();
    clean = box.clean;
    const [left, right] = InMemoryTransport.createLinkedPair();
    await buildServer(createService(configFor(box.root))).connect(right);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(left);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "memory_list",
      "memory_read",
      "memory_remove",
      "memory_save",
      "memory_search",
      "memory_undo",
    ]);
    expect(tools.find((tool) => tool.name === "memory_save")?.description).toContain("When in doubt, use personal");

    const saved = await client.callTool({
      name: "memory_save",
      arguments: { slug: "a-fact", description: "A fact", content: "Body.", type: "reference" },
    });
    expect(JSON.stringify(saved.content)).toContain("Saved to the personal drawer");
    const listed = await client.callTool({ name: "memory_list", arguments: {} });
    expect(JSON.stringify(listed.content)).toContain("(a-fact.md) — A fact");
    const bad = await client.callTool({
      name: "memory_save",
      arguments: { slug: "../escape", description: "x", content: "y", type: "project" },
    });
    expect(bad.isError).toBe(true);
    await client.close();
  });
});
