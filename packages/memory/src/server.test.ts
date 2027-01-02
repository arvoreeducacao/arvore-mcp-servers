import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryService } from "./client/service.js";
import { buildServer, instructionsFor } from "./server.js";
import { configFor, sandbox } from "./testing/sandbox.js";

let clean: () => Promise<void>;

afterEach(() => clean());

async function connect(service: MemoryService): Promise<Client> {
  const [left, right] = InMemoryTransport.createLinkedPair();
  await buildServer(service, await instructionsFor(service)).connect(right);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(left);
  return client;
}

describe("MCP server", () => {
  it("offers the six tools and works alone", async () => {
    const box = await sandbox();
    clean = box.clean;
    const client = await connect(new MemoryService(configFor(box.root)));

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "memory_list",
      "memory_read",
      "memory_remove",
      "memory_save",
      "memory_search",
      "memory_undo",
    ]);
    expect(client.getInstructions()).toContain("Memory that stays on this computer");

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

  it("tells any agent, when it connects, what the team already wrote about", async () => {
    const box = await sandbox();
    clean = box.clean;
    const service = new MemoryService(configFor(box.root, { MEMORY_TEAM_URL: `file://${box.root}/shared` }));
    for (const slug of ["first-fact", "second-fact"]) {
      await service.save({ slug, description: "A fact", content: "Body.", type: "project", scope: "team", topic: "database" });
    }

    const client = await connect(service);

    const instructions = client.getInstructions() ?? "";
    expect(instructions.slice(0, 512)).toContain('call memory_list with drawer "personal" and again with drawer "team"');
    expect(instructions).toContain("What the team already wrote about: database (2).");
    expect(instructions.length).toBeLessThan(2_000);
    await client.close();
  });
});
