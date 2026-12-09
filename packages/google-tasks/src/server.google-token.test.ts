import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GoogleTasksMCPServer } from "./server.js";
import { GoogleTokenVerdict, GoogleTokenVerifier } from "./google-token.js";

const realFetch = globalThis.fetch;
const serviceBearer = randomBytes(16).toString("hex");

const accounts: Record<string, GoogleTokenVerdict> = {
  "ana-token-1": { ok: true, identity: { email: "ana@example.com", subject: "ana", expiresAt: Infinity } },
  "ana-token-2": { ok: true, identity: { email: "ana@example.com", subject: "ana", expiresAt: Infinity } },
  "bob-token": { ok: true, identity: { email: "bob@example.com", subject: "bob", expiresAt: Infinity } },
  "foreign-app": { ok: false, reason: "audience" },
  "no-tasks": { ok: false, reason: "scope" },
};

const verifier = {
  verify: async (token: string) => accounts[token] ?? { ok: false, reason: "invalid" },
} as unknown as GoogleTokenVerifier;

const tasksCalls: string[] = [];
let base = "";
let server: GoogleTasksMCPServer;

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

function rpc(method: string, id: number, params: Record<string, unknown> = {}) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

const INITIALIZE = rpc("initialize", 1, {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
});

async function post(body: string, token?: string, sessionId?: string) {
  return realFetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body,
  });
}

async function open(token: string): Promise<string> {
  const response = await post(INITIALIZE, token);
  expect(response.status).toBe(200);
  await response.text();
  const sessionId = response.headers.get("mcp-session-id") || "";
  const initialized = await post(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    token,
    sessionId
  );
  expect(initialized.status).toBe(202);
  return sessionId;
}

beforeAll(async () => {
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://tasks.googleapis.com/")) {
      const headers = (init?.headers || {}) as Record<string, string>;
      const auth = headers.Authorization || "";
      tasksCalls.push(auth);
      return new Response(JSON.stringify({ items: [{ id: "list-1", title: "My Tasks" }] }), {
        status: 200,
      });
    }
    return realFetch(input, init);
  });

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = new GoogleTasksMCPServer({
    client: null,
    transport: "http",
    host: "127.0.0.1",
    port,
    authToken: serviceBearer,
    signingKey: randomBytes(32).toString("hex"),
    publicUrl: "https://tasks-mcp.example.com",
    googleToken: { verifier },
  });
  await server.start();
});

afterAll(() => {
  vi.unstubAllGlobals();
  (server as unknown as { httpServer: { close: () => void } }).httpServer.close();
});

describe("GoogleTasksMCPServer with Google access tokens", () => {
  it("points clients to Google to sign in, asking for the Tasks scope and the email", async () => {
    const response = await realFetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    expect(await response.json()).toEqual({
      resource: "https://tasks-mcp.example.com/mcp",
      authorization_servers: ["https://accounts.google.com/"],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "email", "https://www.googleapis.com/auth/tasks"],
    });
  });

  it("turns off the built-in authorization server", async () => {
    for (const path of ["/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token"]) {
      const response = await realFetch(`${base}${path}`, { method: "POST" });
      expect(response.status).toBe(404);
    }
  });

  it("asks for a Google sign-in when no token comes", async () => {
    const response = await post(INITIALIZE);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'scope="openid email https://www.googleapis.com/auth/tasks"'
    );
  });

  it("does not let the service bearer in when the server has no service identity", async () => {
    expect((await post(INITIALIZE, serviceBearer)).status).toBe(401);
  });

  it("asks for a new sign-in when Google does not recognize the token", async () => {
    expect((await post(INITIALIZE, "unknown")).status).toBe(401);
  });

  it("refuses a token from another Google app", async () => {
    expect((await post(INITIALIZE, "foreign-app")).status).toBe(403);
  });

  it("reports a missing Tasks scope as insufficient_scope", async () => {
    const response = await post(INITIALIZE, "no-tasks");
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });

  it("calls Google Tasks with the token of the latest request of the session", async () => {
    const sessionId = await open("ana-token-1");

    const first = await post(rpc("tools/call", 2, { name: "list_task_lists", arguments: {} }), "ana-token-1", sessionId);
    expect(first.status).toBe(200);
    await first.text();

    const second = await post(rpc("tools/call", 3, { name: "list_task_lists", arguments: {} }), "ana-token-2", sessionId);
    expect(second.status).toBe(200);
    await second.text();

    expect(tasksCalls.slice(-2)).toEqual(["Bearer ana-token-1", "Bearer ana-token-2"]);
  });

  it("refuses a session opened by another account", async () => {
    const sessionId = await open("ana-token-1");
    const response = await post(rpc("tools/list", 2), "bob-token", sessionId);
    expect(response.status).toBe(403);
  });
});
