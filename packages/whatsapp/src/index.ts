#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { stopRunningDaemon } from "./daemon.js";
import { runStdioProxy } from "./proxy.js";
import { WhatsAppMcpServer } from "./server.js";
import { TrustedIdentity } from "./trusted-identity.js";

const HTTP_TRANSPORT_NAMES = ["http", "streamable-http", "streamable_http"];
const transportEnv = (process.env.MCP_TRANSPORT || "stdio").trim().toLowerCase();

if (transportEnv !== "stdio" && !HTTP_TRANSPORT_NAMES.includes(transportEnv)) {
  process.stderr.write(
    `Error: unknown MCP_TRANSPORT "${process.env.MCP_TRANSPORT}".\n` +
      `Supported values: stdio, ${HTTP_TRANSPORT_NAMES.join(", ")}.\n`
  );
  process.exit(1);
}

const transport = transportEnv === "stdio" ? "stdio" : "http";

const command = process.argv[2];

if (transport === "stdio" && command === "stop") {
  const stopped = await stopRunningDaemon();
  process.stderr.write(stopped ? `Stopped the WhatsApp daemon (pid ${stopped.pid}).\n` : "No WhatsApp daemon is running.\n");
  process.exit(0);
}

if (transport === "stdio" && command !== "daemon") {
  await runStdioProxy();
} else {
  await startServer();
}

async function startServer(): Promise<void> {
  const authToken = process.env.MCP_AUTH_TOKEN || "";

  if (transport === "http" && authToken.length < 16) {
    process.stderr.write(
      "Error: MCP_AUTH_TOKEN with at least 16 characters is required for the http transport.\n" +
        "It guards /mcp and signs the pairing links. Token signing uses MCP_TOKEN_SIGNING_KEY.\n" +
        'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(24).toString(\'hex\'))"\n'
    );
    process.exit(1);
  }

  let signingKey = process.env.MCP_TOKEN_SIGNING_KEY?.trim() || "";

  if (transport === "http") {
    if (signingKey && signingKey.length < 32) {
      process.stderr.write("Error: MCP_TOKEN_SIGNING_KEY must have at least 32 characters.\n");
      process.exit(1);
    }
    if (signingKey && signingKey === authToken) {
      process.stderr.write(
        "Error: MCP_TOKEN_SIGNING_KEY must differ from MCP_AUTH_TOKEN.\n" +
          "Sharing them lets anyone holding the bearer forge tokens for any identity.\n"
      );
      process.exit(1);
    }
    if (!signingKey) {
      signingKey = randomBytes(32).toString("hex");
      process.stderr.write(
        "[whatsapp-mcp] MCP_TOKEN_SIGNING_KEY is not set — generated an ephemeral one.\n" +
          "Every restart invalidates the issued tokens and everyone signs in again.\n"
      );
    }
  }

  const allowedRedirectHosts = (process.env.MCP_OAUTH_ALLOWED_REDIRECT_HOSTS || "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

  const signInClientId = process.env.WHATSAPP_MCP_SIGNIN_CLIENT_ID;
  const signInClientSecret = process.env.WHATSAPP_MCP_SIGNIN_CLIENT_SECRET;
  const signInDomains = (process.env.WHATSAPP_MCP_SIGNIN_DOMAINS || "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);

  if ((signInClientId || signInClientSecret) && !(signInClientId && signInClientSecret)) {
    process.stderr.write(
      "Error: WHATSAPP_MCP_SIGNIN_CLIENT_ID and WHATSAPP_MCP_SIGNIN_CLIENT_SECRET must be set together.\n"
    );
    process.exit(1);
  }

  if (signInClientId && signInDomains.length === 0) {
    process.stderr.write(
      "Error: WHATSAPP_MCP_SIGNIN_DOMAINS is required when Google sign-in is enabled.\n" +
        "List the email domains allowed to connect, e.g. WHATSAPP_MCP_SIGNIN_DOMAINS=example.com\n"
    );
    process.exit(1);
  }

  const trustedIdentity = readTrustedIdentity();
  const retentionDays = readRetentionDays();

  const publicUrl = process.env.MCP_PUBLIC_URL?.trim() || undefined;

  if (publicUrl && !isAbsoluteHttpUrl(publicUrl)) {
    process.stderr.write(
      `Error: MCP_PUBLIC_URL must be an absolute http(s) URL, got "${publicUrl}".\n`
    );
    process.exit(1);
  }

  try {
    const server = new WhatsAppMcpServer({
      transport,
      host: process.env.HOST || "0.0.0.0",
      port: parsePort(process.env.PORT, 8080),
      authToken,
      signingKey,
      publicUrl,
      allowedRedirectHosts,
      trustedIdentity,
      retentionDays,
      googleSignIn:
        signInClientId && signInClientSecret
          ? {
              clientId: signInClientId,
              clientSecret: signInClientSecret,
              allowedDomains: signInDomains,
            }
          : undefined,
    });

    server.setupGracefulShutdown();
    await server.start();
  } catch (error) {
    process.stderr.write(`[whatsapp-mcp] failed to start: ${error}\n`);
    process.exit(1);
  }
}

function readTrustedIdentity(): TrustedIdentity | undefined {
  const issuer = process.env.MCP_TRUSTED_ISSUER?.trim() || "";
  const jwksUrl = process.env.MCP_TRUSTED_JWKS_URL?.trim() || "";
  const audience = process.env.MCP_TRUSTED_AUDIENCE?.trim() || "";
  const allowedDomains = (process.env.MCP_TRUSTED_EMAIL_DOMAINS || "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  const given = [issuer, jwksUrl, audience, allowedDomains.join(",")].filter(Boolean).length;

  if (given === 0) return undefined;

  if (given < 4) {
    process.stderr.write(
      "Error: MCP_TRUSTED_ISSUER, MCP_TRUSTED_JWKS_URL, MCP_TRUSTED_AUDIENCE and MCP_TRUSTED_EMAIL_DOMAINS must be set together.\n"
    );
    process.exit(1);
  }

  if (transport !== "http") {
    process.stderr.write("Error: the MCP_TRUSTED_* variables only apply to the http transport.\n");
    process.exit(1);
  }

  if (!isAbsoluteHttpUrl(jwksUrl)) {
    process.stderr.write(`Error: MCP_TRUSTED_JWKS_URL must be an absolute http(s) URL, got "${jwksUrl}".\n`);
    process.exit(1);
  }

  return new TrustedIdentity({ issuer, jwksUrl, audience, allowedDomains });
}

function readRetentionDays(): number | undefined {
  const value = process.env.WHATSAPP_RETENTION_DAYS?.trim();
  if (!value) return undefined;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1) {
    process.stderr.write(`Error: WHATSAPP_RETENTION_DAYS must be a whole number of days, got "${value}".\n`);
    process.exit(1);
  }
  return days;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    process.stderr.write(`Error: invalid port "${value}"\n`);
    process.exit(1);
  }
  return parsed;
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export { WhatsAppMcpServer } from "./server.js";
export { WhatsAppClient } from "./whatsapp-client.js";
