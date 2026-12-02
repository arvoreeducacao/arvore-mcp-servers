import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import type { ResolvedIdentity } from "./oauth-provider.js";

export type TrustedIdentityRefusal =
  | "malformed"
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "domain"
  | "keys";

export class TrustedIdentityRefused extends Error {
  readonly reason: TrustedIdentityRefusal;

  constructor(reason: TrustedIdentityRefusal) {
    super(`trusted_identity_refused_${reason}`);
    this.reason = reason;
  }
}

export type KeyFetcher = (url: string) => Promise<unknown>;

export interface TrustedIdentityOptions {
  issuer: string;
  jwksUrl: string;
  audience: string;
  allowedDomains: readonly string[];
  fetchKeys?: KeyFetcher;
  now?: () => number;
}

const Header = z.object({ alg: z.literal("ES256"), kid: z.string().min(1).max(200) });

const Claims = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string().min(1).max(200),
  email: z.string().email(),
  email_verified: z.literal(true),
  exp: z.number(),
  nbf: z.number().optional(),
});

const PublicJwk = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(1),
  y: z.string().min(1),
  kid: z.string().min(1).max(200),
});

const KeySet = z.object({ keys: z.array(z.unknown()).max(20) });

const CLOCK_SKEW_SECONDS = 30;
const KEYS_MAX_AGE_MS = 10 * 60_000;
const UNKNOWN_KEY_REFETCH_MS = 30_000;
const MAX_TOKEN_LENGTH = 8192;

async function fetchKeysOverHttp(url: string): Promise<unknown> {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new TrustedIdentityRefused("keys");
  return response.json();
}

function decodePart(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

function validSignature(input: string, key: KeyObject, signature: string): boolean {
  try {
    return verify(
      "sha256",
      Buffer.from(input, "utf8"),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url")
    );
  } catch {
    return false;
  }
}

export function looksLikeJwt(token: string): boolean {
  return token.length <= MAX_TOKEN_LENGTH && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
}

export class TrustedIdentity {
  private readonly issuer: string;
  private readonly jwksUrl: string;
  private readonly audience: string;
  private readonly allowedDomains: ReadonlySet<string>;
  private readonly fetchKeys: KeyFetcher;
  private readonly now: () => number;
  private keys = new Map<string, KeyObject>();
  private fetchedAt: number | null = null;
  private loading: Promise<void> | null = null;

  constructor(options: TrustedIdentityOptions) {
    this.issuer = options.issuer;
    this.jwksUrl = options.jwksUrl;
    this.audience = options.audience;
    this.allowedDomains = new Set(options.allowedDomains.map((domain) => domain.toLowerCase()));
    this.fetchKeys = options.fetchKeys ?? fetchKeysOverHttp;
    this.now = options.now ?? Date.now;
  }

  async verify(token: string): Promise<ResolvedIdentity> {
    if (!looksLikeJwt(token)) throw new TrustedIdentityRefused("malformed");
    const [headerPart = "", payloadPart = "", signaturePart = ""] = token.split(".");
    let header: z.infer<typeof Header>;
    let claims: z.infer<typeof Claims>;
    try {
      header = Header.parse(decodePart(headerPart));
      claims = Claims.parse(decodePart(payloadPart));
    } catch {
      throw new TrustedIdentityRefused("malformed");
    }
    const key = await this.keyFor(header.kid);
    if (!validSignature(`${headerPart}.${payloadPart}`, key, signaturePart)) {
      throw new TrustedIdentityRefused("signature");
    }
    if (claims.iss !== this.issuer) throw new TrustedIdentityRefused("issuer");
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.audience)) throw new TrustedIdentityRefused("audience");
    const nowSeconds = Math.floor(this.now() / 1000);
    if (claims.exp + CLOCK_SKEW_SECONDS <= nowSeconds) throw new TrustedIdentityRefused("expired");
    if (claims.nbf !== undefined && claims.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
      throw new TrustedIdentityRefused("expired");
    }
    const email = claims.email.toLowerCase();
    if (!this.allowedDomains.has(email.slice(email.lastIndexOf("@") + 1))) {
      throw new TrustedIdentityRefused("domain");
    }
    return { email };
  }

  private async keyFor(kid: string): Promise<KeyObject> {
    if (this.fetchedAt === null || this.now() - this.fetchedAt >= KEYS_MAX_AGE_MS) await this.load();
    const known = this.keys.get(kid);
    if (known) return known;
    if (this.fetchedAt !== null && this.now() - this.fetchedAt < UNKNOWN_KEY_REFETCH_MS) {
      throw new TrustedIdentityRefused("signature");
    }
    await this.load();
    const fetched = this.keys.get(kid);
    if (!fetched) throw new TrustedIdentityRefused("signature");
    return fetched;
  }

  private async load(): Promise<void> {
    this.loading ??= this.loadKeys().finally(() => {
      this.loading = null;
    });
    await this.loading;
  }

  private async loadKeys(): Promise<void> {
    try {
      const body = KeySet.parse(await this.fetchKeys(this.jwksUrl));
      const keys = new Map<string, KeyObject>();
      for (const raw of body.keys) {
        const jwk = PublicJwk.safeParse(raw);
        if (!jwk.success) continue;
        keys.set(
          jwk.data.kid,
          createPublicKey({
            key: { kty: "EC", crv: "P-256", x: jwk.data.x, y: jwk.data.y },
            format: "jwk",
          })
        );
      }
      this.keys = keys;
    } catch {
      if (this.keys.size === 0) {
        this.fetchedAt = this.now();
        throw new TrustedIdentityRefused("keys");
      }
    }
    this.fetchedAt = this.now();
    if (this.keys.size === 0) throw new TrustedIdentityRefused("keys");
  }
}
