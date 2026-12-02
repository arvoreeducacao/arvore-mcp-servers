import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { looksLikeJwt, TrustedIdentity, TrustedIdentityRefused } from "./trusted-identity.js";

const ISSUER = "https://issuer.example.com";
const AUDIENCE = "whatsapp-mcp";
const NOW = 1_800_000_000_000;

type KeyPair = { kid: string; privateKey: KeyObject; jwk: Record<string, unknown> };

function keyPair(kid: string): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid } };
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function token(key: KeyPair, claims: Record<string, unknown>, kid = key.kid): string {
  const head = encode({ alg: "ES256", kid });
  const body = encode({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: "person-1",
    email: "ana@example.com",
    email_verified: true,
    exp: Math.floor(NOW / 1000) + 300,
    ...claims,
  });
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), {
    key: key.privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${head}.${body}.${signature}`;
}

function verifier(keys: KeyPair[], fetches: { count: number } = { count: 0 }) {
  return new TrustedIdentity({
    issuer: ISSUER,
    jwksUrl: "https://issuer.example.com/jwks.json",
    audience: AUDIENCE,
    allowedDomains: ["example.com"],
    fetchKeys: async () => {
      fetches.count += 1;
      return { keys: keys.map((key) => key.jwk) };
    },
    now: () => NOW,
  });
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "accepted";
  } catch (error) {
    return error instanceof TrustedIdentityRefused ? error.reason : String(error);
  }
}

describe("TrustedIdentity", () => {
  const key = keyPair("k1");

  it("returns the lowercased email of a valid token", async () => {
    const identity = await verifier([key]).verify(token(key, { email: "Ana@Example.com" }));
    expect(identity).toEqual({ email: "ana@example.com" });
  });

  it("accepts the audience inside a list", async () => {
    const identity = await verifier([key]).verify(token(key, { aud: ["other", AUDIENCE] }));
    expect(identity.email).toBe("ana@example.com");
  });

  it("refuses a token signed by a key outside the set", async () => {
    const stranger = keyPair("k1");
    expect(await refusal(verifier([key]).verify(token(stranger, {})))).toBe("signature");
  });

  it("refuses another issuer, audience or domain", async () => {
    const check = verifier([key]);
    expect(await refusal(check.verify(token(key, { iss: "https://evil.example.com" })))).toBe("issuer");
    expect(await refusal(check.verify(token(key, { aud: "other-service" })))).toBe("audience");
    expect(await refusal(check.verify(token(key, { email: "ana@other.com" })))).toBe("domain");
  });

  it("refuses expired tokens and tokens not valid yet", async () => {
    const check = verifier([key]);
    const nowSeconds = Math.floor(NOW / 1000);
    expect(await refusal(check.verify(token(key, { exp: nowSeconds - 60 })))).toBe("expired");
    expect(await refusal(check.verify(token(key, { nbf: nowSeconds + 120 })))).toBe("expired");
  });

  it("refuses an unverified email and a token that is not a JWT", async () => {
    const check = verifier([key]);
    expect(await refusal(check.verify(token(key, { email_verified: false })))).toBe("malformed");
    expect(await refusal(check.verify("not-a-token"))).toBe("malformed");
  });

  it("does not refetch the keys for an unknown kid right after a fetch", async () => {
    const fetches = { count: 0 };
    const check = verifier([key], fetches);
    await check.verify(token(key, {}));
    expect(await refusal(check.verify(token(key, {}, "unknown")))).toBe("signature");
    expect(fetches.count).toBe(1);
  });

  it("drops cached keys when the issuer publishes an empty set", async () => {
    let now = NOW;
    let published = [key];
    const check = new TrustedIdentity({
      issuer: ISSUER,
      jwksUrl: "https://issuer.example.com/jwks.json",
      audience: AUDIENCE,
      allowedDomains: ["example.com"],
      fetchKeys: async () => ({ keys: published.map((entry) => entry.jwk) }),
      now: () => now,
    });
    await check.verify(token(key, { exp: Math.floor(NOW / 1000) + 3600 }));
    published = [];
    now += 11 * 60_000;
    expect(await refusal(check.verify(token(key, { exp: Math.floor(NOW / 1000) + 3600 })))).toBe("keys");
  });

  it("says the keys are missing when the set is empty", async () => {
    expect(await refusal(verifier([]).verify(token(key, {})))).toBe("keys");
  });

  it("tells JWTs apart from opaque tokens", () => {
    expect(looksLikeJwt(token(key, {}))).toBe(true);
    expect(looksLikeJwt("abc.def")).toBe(false);
    expect(looksLikeJwt("sealed:token")).toBe(false);
  });
});
