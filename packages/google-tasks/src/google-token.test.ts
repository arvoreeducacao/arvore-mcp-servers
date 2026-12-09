import { describe, expect, it, vi } from "vitest";
import { GoogleTokenCheckUnavailable, GoogleTokenVerifier, TASKS_SCOPE } from "./google-token.js";

const NOW = 1_800_000_000_000;

function tokenInfo(overrides: Record<string, unknown> = {}) {
  return {
    aud: "company-client.apps.googleusercontent.com",
    azp: "company-client.apps.googleusercontent.com",
    sub: "112233",
    scope: `openid https://www.googleapis.com/auth/userinfo.email ${TASKS_SCOPE}`,
    exp: String(NOW / 1000 + 3600),
    email: "ana@example.com",
    email_verified: "true",
    ...overrides,
  };
}

function verifierFor(response: Response | (() => Response)) {
  const fetchMock = vi.fn(async () => (typeof response === "function" ? response() : response));
  const verifier = new GoogleTokenVerifier({
    audiences: ["company-client.apps.googleusercontent.com"],
    allowedDomains: ["example.com"],
    fetch: fetchMock as unknown as typeof fetch,
    now: () => NOW,
  });
  return { verifier, fetchMock };
}

function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200 });
}

describe("GoogleTokenVerifier", () => {
  it("accepts a token from the company app with the Tasks scope and an allowed account", async () => {
    const { verifier, fetchMock } = verifierFor(() => ok(tokenInfo()));

    await expect(verifier.verify("good-token")).resolves.toEqual({
      ok: true,
      identity: { email: "ana@example.com", subject: "112233", expiresAt: NOW + 3_600_000 },
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://oauth2.googleapis.com/tokeninfo");
    expect(init.method).toBe("POST");
    expect(String(init.body)).toBe("access_token=good-token");
  });

  it("refuses a token issued to another app", async () => {
    const { verifier } = verifierFor(() =>
      ok(tokenInfo({ aud: "other.apps.googleusercontent.com", azp: "other.apps.googleusercontent.com" }))
    );
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "audience" });
  });

  it("refuses a token without the Tasks scope", async () => {
    const { verifier } = verifierFor(() => ok(tokenInfo({ scope: "openid email" })));
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "scope" });
  });

  it("refuses an account outside the allowed domains", async () => {
    const { verifier } = verifierFor(() => ok(tokenInfo({ email: "eve@gmail.com" })));
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "domain" });
  });

  it("refuses an unverified email", async () => {
    const { verifier } = verifierFor(() => ok(tokenInfo({ email_verified: "false" })));
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "domain" });
  });

  it("refuses a token without email, which happens when the email scope was not granted", async () => {
    const { verifier } = verifierFor(() => ok(tokenInfo({ email: undefined })));
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "domain" });
  });

  it("refuses an expired token", async () => {
    const { verifier } = verifierFor(() => ok(tokenInfo({ exp: String(NOW / 1000 - 1) })));
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses a token Google does not recognize", async () => {
    const { verifier } = verifierFor(() => new Response('{"error":"invalid_token"}', { status: 400 }));
    await expect(verifier.verify("t")).resolves.toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses an empty token without calling Google", async () => {
    const { verifier, fetchMock } = verifierFor(() => ok(tokenInfo()));
    await expect(verifier.verify("")).resolves.toEqual({ ok: false, reason: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws when Google is down, instead of treating the token as bad", async () => {
    const { verifier } = verifierFor(() => new Response("", { status: 503 }));
    await expect(verifier.verify("t")).rejects.toThrow(GoogleTokenCheckUnavailable);
  });

  it("throws when Google cannot be reached", async () => {
    const verifier = new GoogleTokenVerifier({
      audiences: ["a"],
      allowedDomains: ["example.com"],
      fetch: (async () => {
        throw new Error("timeout");
      }) as unknown as typeof fetch,
    });
    await expect(verifier.verify("t")).rejects.toThrow(GoogleTokenCheckUnavailable);
  });

  it("refuses an oversized token without calling Google", async () => {
    const { verifier, fetchMock } = verifierFor(() => ok(tokenInfo()));
    await expect(verifier.verify("x".repeat(5000))).resolves.toEqual({ ok: false, reason: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shares one Google check among concurrent requests with the same token", async () => {
    const { verifier, fetchMock } = verifierFor(() => ok(tokenInfo()));
    await Promise.all([verifier.verify("same"), verifier.verify("same"), verifier.verify("same")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops checking new tokens when too many checks are in progress", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const verifier = new GoogleTokenVerifier({
      audiences: ["company-client.apps.googleusercontent.com"],
      allowedDomains: ["example.com"],
      fetch: (async () => {
        await gate;
        return ok(tokenInfo());
      }) as unknown as typeof fetch,
      now: () => NOW,
    });
    const waiting = Array.from({ length: 32 }, (_, index) => verifier.verify(`token-${index}`));
    await expect(verifier.verify("one-too-many")).rejects.toThrow(GoogleTokenCheckUnavailable);
    release();
    await Promise.all(waiting);
  });

  it("asks Google once per token while the answer is fresh", async () => {
    const { verifier, fetchMock } = verifierFor(() => ok(tokenInfo()));
    await verifier.verify("same-token");
    await verifier.verify("same-token");
    await verifier.verify("other-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("needs at least one audience and one domain", () => {
    expect(() => new GoogleTokenVerifier({ audiences: [], allowedDomains: ["example.com"] })).toThrow();
    expect(() => new GoogleTokenVerifier({ audiences: ["a"], allowedDomains: [] })).toThrow();
  });
});
