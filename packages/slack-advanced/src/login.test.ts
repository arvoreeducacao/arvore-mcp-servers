import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SlackLogin, readStoredLogin, resolveToken, isSafeRelayUrl } from "./login.js";
import { SlackClient } from "./slack-client.js";
import { SlackAdvancedMCPError } from "./types.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const AUTHORIZE = "https://slack.com/oauth/v2/authorize?client_id=1.2&state=s1";
const TOKEN = "xoxp-test-login-token";

let dir: string;
let tokenFile: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "slack-login-"));
  tokenFile = join(dir, "nested", "token.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function relay(waits: Array<Record<string, unknown>>, start: Record<string, unknown> = { ok: true, url: AUTHORIZE, state: "s1", claim: "c1", until: 10_000_000 }) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (url: string | URL) => {
    const address = String(url);
    calls.push(address);
    if (address.endsWith("/oauth/start")) return json(start);
    return json(waits.shift() ?? { ok: true, pending: true });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function login(fetchImpl: typeof fetch, extra: { onToken?: (token: string) => void; openUrl?: (url: string) => void } = {}) {
  let clock = 0;
  return new SlackLogin({
    relayUrl: "https://relay.example/",
    tokenFile,
    onToken: extra.onToken ?? (() => {}),
    openUrl: extra.openUrl ?? (() => {}),
    fetchImpl,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    pollMs: 1_000,
  });
}

describe("slack login through the relay", () => {
  it("opens the Slack page, waits for Allow, keeps the token private and hands it to the client", async () => {
    const { fetchImpl, calls } = relay([{ ok: true, pending: true }, { ok: true, token: TOKEN, user: "UADA", team: "T1", scope: "chat:write" }]);
    const opened: string[] = [];
    const tokens: string[] = [];
    const result = await login(fetchImpl, { openUrl: (url) => opened.push(url), onToken: (t) => tokens.push(t) }).run();

    expect(result.status).toBe("signed_in");
    expect(result.user).toBe("UADA");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(opened).toEqual([AUTHORIZE]);
    expect(tokens).toEqual([TOKEN]);
    expect(calls[0]).toBe("https://relay.example/oauth/start");
    expect(calls[1]).toBe("https://relay.example/oauth/wait?state=s1&claim=c1");
    expect(readStoredLogin(tokenFile)?.token).toBe(TOKEN);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  });

  it("answers pending when the person has not clicked yet, and the next call resumes the same login", async () => {
    const { fetchImpl, calls } = relay([]);
    const opened: string[] = [];
    const session = login(fetchImpl, { openUrl: (url) => opened.push(url) });

    const first = await session.run({ waitMs: 3_000 });
    expect(first.status).toBe("pending");
    expect(first.url).toBe(AUTHORIZE);

    const second = await session.run({ waitMs: 3_000 });
    expect(second.status).toBe("pending");
    expect(opened).toHaveLength(1);
    expect(calls.filter((c) => c.endsWith("/oauth/start"))).toHaveLength(1);
  });

  it("refuses to open anything that is not the Slack consent page", async () => {
    const { fetchImpl } = relay([], { ok: true, url: "https://evil.example/oauth", state: "s1", claim: "c1" });
    const opened: string[] = [];
    await expect(login(fetchImpl, { openUrl: (url) => opened.push(url) }).run()).rejects.toMatchObject({ code: "LOGIN_FAILED" });
    expect(opened).toEqual([]);
  });

  it("reports a refused or expired login instead of waiting forever", async () => {
    const { fetchImpl } = relay([{ ok: false, error: "denied" }]);
    await expect(login(fetchImpl).run()).rejects.toThrow(/denied/);
  });

  it("does not store an answer that is not a Slack user token", async () => {
    const { fetchImpl } = relay([{ ok: true, token: "xoxb-a-bot-token-1234567890", user: "U1" }]);
    await expect(login(fetchImpl).run()).rejects.toMatchObject({ code: "LOGIN_FAILED" });
    expect(readStoredLogin(tokenFile)).toBeNull();
  });

  it("only talks to an https login service", () => {
    expect(isSafeRelayUrl("https://relay.example")).toBe(true);
    expect(isSafeRelayUrl("http://127.0.0.1:8792")).toBe(true);
    expect(isSafeRelayUrl("http://relay.example")).toBe(false);
    expect(() => new SlackLogin({ relayUrl: "http://relay.example", tokenFile, onToken: () => {} })).toThrow(SlackAdvancedMCPError);
  });
});

describe("which token the server uses", () => {
  it("prefers the signed-in token over SLACK_USER_TOKEN, and falls back to it", () => {
    expect(resolveToken({ SLACK_USER_TOKEN: "xoxp-from-env" }, tokenFile)).toEqual({ token: "xoxp-from-env", source: "env" });
    mkdirSync(join(dir, "nested"), { recursive: true });
    writeFileSync(tokenFile, JSON.stringify({ token: TOKEN, user: "U1" }));
    expect(resolveToken({ SLACK_USER_TOKEN: "xoxp-from-env" }, tokenFile)).toEqual({ token: TOKEN, source: "login" });
    expect(resolveToken({}, join(dir, "missing.json"))).toEqual({ token: "", source: "none" });
  });

  it("a client with no token asks for slack_login instead of calling Slack", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new SlackClient("", join(dir, "cache.json"));
    await expect(client.request("auth.test")).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("a revoked token is reported as signed out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ ok: false, error: "token_revoked" })));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const client = new SlackClient("xoxp-old", join(dir, "cache.json"));
    await expect(client.request("auth.test")).rejects.toMatchObject({ code: "NOT_SIGNED_IN" });
    vi.unstubAllGlobals();
  });
});
