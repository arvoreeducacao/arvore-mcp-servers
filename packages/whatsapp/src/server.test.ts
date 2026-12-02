import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PAIR_APP_URI } from "./pair-app.js";
import { WhatsAppMcpServer } from "./server.js";
import { TrustedIdentity } from "./trusted-identity.js";

const ISSUER = "https://issuer.example.com";
const AUDIENCE = "whatsapp-mcp";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function tokenFor(email: string, key: KeyObject = privateKey): string {
  const head = encode({ alg: "ES256", kid: "k1" });
  const body = encode({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: email,
    email,
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 300,
  });
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${signature.toString("base64url")}`;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

describe("http transport with a trusted identity", () => {
  let dataDir: string;
  let previousDataDir: string | undefined;
  let url: URL;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "whatsapp-mcp-server-"));
    previousDataDir = process.env.WHATSAPP_MCP_DATA_DIR;
    process.env.WHATSAPP_MCP_DATA_DIR = dataDir;
    const port = await freePort();
    url = new URL(`http://127.0.0.1:${port}/mcp`);
    const server = new WhatsAppMcpServer({
      transport: "http",
      host: "127.0.0.1",
      port,
      authToken: "t".repeat(24),
      signingKey: "s".repeat(40),
      trustedIdentity: new TrustedIdentity({
        issuer: ISSUER,
        jwksUrl: `${ISSUER}/jwks.json`,
        audience: AUDIENCE,
        allowedDomains: ["example.com"],
        fetchKeys: async () => ({ keys: [jwk] }),
      }),
    });
    await server.start();
  });

  afterAll(() => {
    if (previousDataDir === undefined) delete process.env.WHATSAPP_MCP_DATA_DIR;
    else process.env.WHATSAPP_MCP_DATA_DIR = previousDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function clientFor(token: string): Promise<Client> {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } })
    );
    return client;
  }

  it("opens the session of the email in the token", async () => {
    const client = await clientFor(tokenFor("ana@example.com"));
    const result = await client.callTool({ name: "status", arguments: {} });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0].text).session).toBe("ana_example.com");
    await client.close();
  });

  it("refuses a token signed by another key", async () => {
    const stranger = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenFor("ana@example.com", stranger)}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(response.status).toBe(401);
  });

  it("refuses an email outside the allowed domains", async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenFor("ana@other.com")}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("does not let one person reuse the MCP session of another", async () => {
    const ana = await clientFor(tokenFor("ana@example.com"));
    const sessionId = (ana.transport as StreamableHTTPClientTransport).sessionId ?? "";
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenFor("bia@example.com")}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": sessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(403);
    await ana.close();
  });

  it("links the connect tool to the pairing card and serves the card", async () => {
    const client = await clientFor(tokenFor("ana@example.com"));
    const { tools } = await client.listTools();
    const connect = tools.find((tool) => tool.name === "connect");
    expect(connect?._meta).toEqual({ ui: { resourceUri: PAIR_APP_URI } });
    const resource = await client.readResource({ uri: PAIR_APP_URI });
    const card = resource.contents[0] as { mimeType: string; text: string };
    expect(card.mimeType).toBe("text/html;profile=mcp-app");
    expect(card.text).toContain("ui/initialize");
    expect(card.text).not.toMatch(/https?:\/\//);
    await client.close();
  });
});
