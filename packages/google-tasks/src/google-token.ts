import { createHash } from "node:crypto";

export const GOOGLE_AUTHORIZATION_SERVER = "https://accounts.google.com/";
export const TASKS_SCOPE = "https://www.googleapis.com/auth/tasks";
export const GOOGLE_TOKEN_SCOPES = ["openid", "email", TASKS_SCOPE];

const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const MAX_CACHE_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 1000;
const MAX_TOKEN_LENGTH = 4096;
const TOKENINFO_TIMEOUT_MS = 5000;
const MAX_CONCURRENT_CHECKS = 32;

export class GoogleTokenCheckUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleTokenCheckUnavailable";
  }
}

export interface GoogleTokenIdentity {
  email: string;
  subject: string;
  expiresAt: number;
}

export interface GoogleTokenVerifierOptions {
  audiences: string[];
  allowedDomains: string[];
  fetch?: typeof fetch;
  now?: () => number;
}

export type GoogleTokenVerdict =
  | { ok: true; identity: GoogleTokenIdentity }
  | { ok: false; reason: "invalid" | "audience" | "scope" | "domain" };

interface TokenInfo {
  aud?: string;
  azp?: string;
  sub?: string;
  scope?: string;
  exp?: string;
  email?: string;
  email_verified?: string | boolean;
}

export class GoogleTokenVerifier {
  private audiences: Set<string>;
  private allowedDomains: Set<string>;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private cache = new Map<string, { verdict: GoogleTokenVerdict; until: number }>();
  private inFlight = new Map<string, Promise<GoogleTokenVerdict>>();

  constructor(options: GoogleTokenVerifierOptions) {
    if (options.audiences.length === 0) throw new Error("at least one audience is required");
    if (options.allowedDomains.length === 0) throw new Error("at least one domain is required");
    this.audiences = new Set(options.audiences);
    this.allowedDomains = new Set(options.allowedDomains.map((domain) => domain.toLowerCase()));
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async verify(token: string): Promise<GoogleTokenVerdict> {
    if (!token || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "invalid" };
    const key = createHash("sha256").update(token).digest("hex");
    const cached = this.cache.get(key);
    if (cached && cached.until > this.now()) return cached.verdict;

    const pending = this.inFlight.get(key);
    if (pending) return pending;
    if (this.inFlight.size >= MAX_CONCURRENT_CHECKS) {
      throw new GoogleTokenCheckUnavailable("too many Google token checks in progress");
    }

    const check = this.check(token).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, check);
    const verdict = await check;
    const until =
      verdict.ok ? Math.min(verdict.identity.expiresAt, this.now() + MAX_CACHE_MS) : this.now() + 30_000;
    if (this.cache.size >= MAX_CACHE_ENTRIES) this.evict();
    this.cache.set(key, { verdict, until });
    return verdict;
  }

  private async check(token: string): Promise<GoogleTokenVerdict> {
    let response: Response;
    try {
      response = await this.fetchImpl(TOKENINFO_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ access_token: token }).toString(),
        signal: AbortSignal.timeout(TOKENINFO_TIMEOUT_MS),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new GoogleTokenCheckUnavailable(`Google tokeninfo unreachable: ${message}`);
    }
    if (response.status >= 500) {
      throw new GoogleTokenCheckUnavailable(`Google tokeninfo unavailable (${response.status})`);
    }
    if (!response.ok) return { ok: false, reason: "invalid" };

    const info = (await response.json()) as TokenInfo;
    const expiresAt = Number(info.exp) * 1000;
    if (!Number.isFinite(expiresAt) || expiresAt <= this.now()) return { ok: false, reason: "invalid" };

    const audience = info.aud || info.azp || "";
    if (!this.audiences.has(audience)) return { ok: false, reason: "audience" };

    const scopes = (info.scope || "").split(" ");
    if (!scopes.includes(TASKS_SCOPE)) return { ok: false, reason: "scope" };

    const email = (info.email || "").toLowerCase();
    const verified = info.email_verified === true || info.email_verified === "true";
    const domain = email.split("@")[1] || "";
    if (!email || !verified || !this.allowedDomains.has(domain)) return { ok: false, reason: "domain" };
    if (!info.sub) return { ok: false, reason: "invalid" };

    return { ok: true, identity: { email, subject: info.sub, expiresAt } };
  }

  private evict(): void {
    const now = this.now();
    for (const [key, entry] of this.cache) {
      if (entry.until <= now) this.cache.delete(key);
    }
    while (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
