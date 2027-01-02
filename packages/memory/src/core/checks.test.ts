import { describe, expect, it } from "vitest";
import { memoryFile } from "../testing/fixtures.js";
import { screen, sensitiveKind, shapeOf } from "./checks.js";
import { isAuthor, isSlug, isTopic, MAX_CONTENT_BYTES } from "./contract.js";

const join = (...parts: string[]): string => parts.join("");
const repeat = (text: string, times: number): string => text.repeat(times);

describe("fixed checks", () => {
  it.each([
    ["a private key", join("-----BEGIN ", "RSA PRIVATE", " KEY-----")],
    ["a private key", join("-----BEGIN OPENSSH ", "PRIVATE KEY-----")],
    ["a cloud access key", join("AK", "IA", "ABCDEFGHIJKLMNOP")],
    ["a cloud access key", join("AIza", repeat("b", 35))],
    ["a provider token", join("gh", "p_", repeat("a1", 20))],
    ["a provider token", join("xox", "b-", "1234567890-abcdefghij")],
    ["a provider token", join("sk-", "proj-", repeat("A1b2", 8))],
    ["a provider token", join("Bearer ", repeat("a1b2", 8))],
    ["a JSON web token", join("ey", "Jhbbbbbbbbbb", ".", "ey", "Jzdddddddddd", ".", "signature12345")],
    ["a connection string with a password", join("postgres://app:", "s3cretvalue", "@db.example.com/app")],
    ["a password or secret value", join("password", " = ", "hunter2")],
    ["a password or secret value", join("DB_PASSWORD", "=", "correcthorse")],
    ["a password or secret value", join("senha", ": ", "Abc12345!")],
    ["a password or secret value", join("The password", ": ", "hunter2")],
    ["a password or secret value", join("db password", ": ", "correcthorsebatterystaple", "\nNext line.")],
    ["a password or secret value", join('"api_key"', ': "', "abcdefgh", '"')],
    ["a Brazilian CPF number", join("529.982.", "247-25")],
    ["a Brazilian CPF number", join("cpf 529982", "24725")],
    ["a payment card number", join("4111 1111 ", "1111 1111")],
    ["hidden characters", "read this\u{E0041}\u{E0042}"],
    ["hidden characters", "read \u202Ethis"],
    ["a cloud access key", join("AK", "\u200B", "IA", "ABCDEFGHIJKLMNOP")],
    ["a cloud access key", join("AK", "\u2061", "IA", "ABCDEFGHIJKLMNOP")],
    ["a password or secret value", join("password", " = ", "a-long-secret-value-1234", "...")],
  ])("finds %s", (kind, text) => {
    expect(sensitiveKind(text)).toBe(kind);
  });

  it.each([
    "The password: rotated every month by the platform team.",
    "Set password = ${DB_PASSWORD} in the environment.",
    "Connect with postgres://app:<password>@db.example.com/app",
    "const password = config.database.password",
    "The token: expires after one hour. max_tokens: 4096",
    "Who owns the password: the-team",
    "Order 1234567890123456 and timestamp 1760000000000 are only identifiers.",
    "Deploys run on merge to main, see https://example.com/docs",
    "Read the key from op://vault/item/field with api_key=op://vault/item/field",
  ])("lets ordinary text pass: %s", (text) => {
    expect(sensitiveKind(text)).toBeNull();
  });

  it("names the kind and never the value", () => {
    const value = join("AK", "IA", "ABCDEFGHIJKLMNOP");
    const result = screen("keys", memoryFile("keys", "Where the key is", value));
    expect(result).toEqual({ problem: "it looks like it contains a cloud access key" });
  });
});

describe("shape", () => {
  it("accepts a good file", () => {
    expect(shapeOf("a-fact", memoryFile("a-fact", "A fact"))).toHaveProperty("document");
  });

  it.each([
    ["a bad slug", "Bad_Slug", memoryFile("Bad_Slug", "x")],
    ["the reserved index name", "memory", memoryFile("memory", "x")],
    ["a large file", "big", memoryFile("big", "x", "y".repeat(MAX_CONTENT_BYTES))],
    ["unreadable front matter", "a-b", "no front matter"],
    ["a different name", "a-b", memoryFile("c-d", "x")],
    ["no description", "a-b", memoryFile("a-b", "  ")],
    ["a topic that leaves the folder", "a-b", memoryFile("a-b", "x", "y", { topic: "../../incoming" })],
    ["a personal file", "a-b", memoryFile("a-b", "x", "y", { scope: "personal" })],
  ])("holds %s", (_label, slug, content) => {
    expect(shapeOf(slug, content)).toHaveProperty("problem");
  });

  it("refuses names that could leave their folder", () => {
    for (const value of ["..", ".", "a/b", "../x", "a\\b", "", "a b"]) {
      expect(isSlug(value)).toBe(false);
      expect(isTopic(value)).toBe(false);
    }
    for (const value of ["..", ".", "a/b", "../x", "", "a b"]) expect(isAuthor(value)).toBe(false);
    expect(isAuthor("jane.doe@example.com")).toBe(true);
  });
});
