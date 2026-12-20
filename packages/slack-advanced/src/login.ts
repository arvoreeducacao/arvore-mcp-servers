import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { SlackAdvancedMCPError } from "./types.js";

export interface StoredLogin {
  token: string;
  user: string;
  team: string;
  scope: string;
  at: string;
}

export type TokenSource = "login" | "env" | "none";

export interface LoginResult {
  status: "signed_in" | "pending";
  user?: string;
  team?: string;
  scope?: string;
  url?: string;
  message: string;
}

interface PendingLogin {
  url: string;
  state: string;
  claim: string;
  until: number;
}

export interface SlackLoginOptions {
  relayUrl: string;
  tokenFile: string;
  onToken: (token: string) => void;
  fetchImpl?: typeof fetch;
  openUrl?: (url: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
}

const USER_TOKEN = /^xox(?:e\.xoxp|p)-[A-Za-z0-9-]{10,300}$/;
const SLACK_AUTHORIZE = "https://slack.com/oauth/v2/authorize";

export function defaultTokenFile(env: NodeJS.ProcessEnv = process.env): string {
  const chosen = env.SLACK_TOKEN_FILE?.trim();
  return chosen ? chosen.replace(/^~(?=$|\/)/, homedir()) : join(homedir(), ".config", "slack-advanced-mcp", "token.json");
}

export function readStoredLogin(path: string): StoredLogin | null {
  try {
    if (!existsSync(path)) return null;
    const data = JSON.parse(readFileSync(path, "utf-8")) as Partial<StoredLogin>;
    if (typeof data.token !== "string" || !USER_TOKEN.test(data.token)) return null;
    return {
      token: data.token,
      user: String(data.user ?? ""),
      team: String(data.team ?? ""),
      scope: String(data.scope ?? ""),
      at: String(data.at ?? ""),
    };
  } catch {
    return null;
  }
}

export function saveStoredLogin(path: string, login: StoredLogin): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(login, null, 2) + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

export function resolveToken(env: NodeJS.ProcessEnv, tokenFile: string): { token: string; source: TokenSource } {
  const stored = readStoredLogin(tokenFile);
  if (stored) return { token: stored.token, source: "login" };
  const fromEnv = env.SLACK_USER_TOKEN?.trim() ?? "";
  if (fromEnv) return { token: fromEnv, source: "env" };
  return { token: "", source: "none" };
}

export function isSafeRelayUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

export function openInBrowser(url: string): void {
  if (!url.startsWith(`${SLACK_AUTHORIZE}?`)) return;
  const os = platform();
  const [command, args] =
    os === "darwin" ? ["open", [url]] : os === "win32" ? ["explorer.exe", [url]] : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    return;
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class SlackLogin {
  private pending: PendingLogin | null = null;
  private readonly relayUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly openUrl: (url: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly pollMs: number;

  constructor(private readonly options: SlackLoginOptions) {
    if (!isSafeRelayUrl(options.relayUrl)) {
      throw new SlackAdvancedMCPError("SLACK_LOGIN_URL must be an https address", "LOGIN_NOT_CONFIGURED");
    }
    this.relayUrl = options.relayUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.openUrl = options.openUrl ?? openInBrowser;
    this.sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.now = options.now ?? Date.now;
    this.pollMs = options.pollMs ?? 2_000;
  }

  async run({ waitMs = 90_000, restart = false, signal }: { waitMs?: number; restart?: boolean; signal?: AbortSignal } = {}): Promise<LoginResult> {
    if (restart || !this.pending || this.pending.until <= this.now()) {
      this.pending = await this.start();
      this.openUrl(this.pending.url);
    }
    const pending = this.pending;
    const stopAt = Math.min(this.now() + waitMs, pending.until);
    while (this.now() < stopAt) {
      if (signal?.aborted) break;
      const said = await this.ask(`/oauth/wait?state=${encodeURIComponent(pending.state)}&claim=${encodeURIComponent(pending.claim)}`, "GET");
      if (said.ok === true && typeof said.token === "string") {
        this.pending = null;
        return this.finish(said);
      }
      if (said.ok !== true) {
        this.pending = null;
        throw new SlackAdvancedMCPError(`Slack login did not finish: ${String(said.error ?? "unknown error")}. Call slack_login again`, "LOGIN_FAILED");
      }
      await this.sleep(this.pollMs);
    }
    return {
      status: "pending",
      url: pending.url,
      message: "The browser has the Slack page open. Ask the user to click Allow there (or open this url), then call slack_login again to finish.",
    };
  }

  private async start(): Promise<PendingLogin> {
    const said = await this.ask("/oauth/start", "POST");
    const url = typeof said.url === "string" ? said.url : "";
    if (said.ok !== true || !url.startsWith(`${SLACK_AUTHORIZE}?`) || typeof said.state !== "string" || typeof said.claim !== "string") {
      throw new SlackAdvancedMCPError(`Could not start the Slack login: ${String(said.error ?? "the login service gave no Slack address")}`, "LOGIN_FAILED");
    }
    const until = typeof said.until === "number" ? said.until : this.now() + 10 * 60_000;
    return { url, state: said.state, claim: said.claim, until };
  }

  private finish(said: Record<string, unknown>): LoginResult {
    const token = String(said.token);
    if (!USER_TOKEN.test(token)) {
      throw new SlackAdvancedMCPError("The login service answered with something that is not a Slack user token", "LOGIN_FAILED");
    }
    const login: StoredLogin = {
      token,
      user: String(said.user ?? ""),
      team: String(said.team ?? ""),
      scope: String(said.scope ?? ""),
      at: new Date(this.now()).toISOString(),
    };
    saveStoredLogin(this.options.tokenFile, login);
    this.options.onToken(token);
    return { status: "signed_in", user: login.user, team: login.team, scope: login.scope, message: "Signed in to Slack. Every tool now runs as this user." };
  }

  private async ask(path: string, method: "GET" | "POST"): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.relayUrl}${path}`, { method, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new SlackAdvancedMCPError(
        `Could not reach the Slack login service at ${this.relayUrl}: ${error instanceof Error ? error.message : String(error)}`,
        "LOGIN_UNREACHABLE"
      );
    }
    if (!response.ok) {
      throw new SlackAdvancedMCPError(`The Slack login service answered HTTP ${response.status}`, "LOGIN_UNREACHABLE");
    }
    return readJson(response);
  }
}
