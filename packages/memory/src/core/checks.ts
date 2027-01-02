import { byteLength, isSlug, isTopic, MAX_CONTENT_BYTES } from "./contract.js";
import { FrontMatterError, metadataText, parseMemory, plainText, type MemoryDocument } from "./frontmatter.js";
import { flatten, hasHiddenCharacters } from "./text.js";

interface Check {
  kind: string;
  found: (text: string) => boolean;
}

const PLACEHOLDER =
  /^(?:<[\w:.-]*>?|\$\{[^}]*\}|\$\(.*|\$[A-Z_][A-Z0-9_]*|\{\{?[^}]*\}\}?|\*+|x{3,}|.{0,15}(?:\.{3}|…)|op:\/\/.*|process\.env\..*|os\.environ.*|ENV\[.*)$/i;

const HARMLESS_VALUE = /^(?:true|false|null|none|nil|undefined|required|optional|string|redacted)$/i;

const NAME_IN_CODE = /^[A-Za-z]+(?:[_.][A-Za-z]+)+$/;

const matches = (...patterns: RegExp[]) => (text: string): boolean =>
  patterns.some((pattern) => pattern.test(text));

function connectionStringWithPassword(text: string): boolean {
  const pattern = /\b[a-z][a-z0-9+.-]{1,30}:\/\/[^\s/:@'"`]{0,128}:([^\s/@'"`]{1,256})@[^\s'"`]/gi;
  for (const match of text.matchAll(pattern)) {
    if (!PLACEHOLDER.test(match[1])) return true;
  }
  return false;
}

function passwordAssignment(text: string): boolean {
  const pattern =
    /(?<![A-Za-z0-9])(?:password|passwd|pwd|senha|secret(?:[_-]?key)?|client[_-]?secret|api[_-]?key|access[_-]?key|auth[_-]?token|access[_-]?token|token)["'`]?[ \t]{0,8}(=>|=|:)[ \t]{0,8}(["'`]?)([^\s"'`,;]{4,256})/gi;
  for (const match of text.matchAll(pattern)) {
    const [, operator, mark, value] = match;
    const bare = value.replace(/(?<!\.)\.$/, "").replace(/[`),:>\]}]+$/, "");
    if (PLACEHOLDER.test(value) || PLACEHOLDER.test(bare) || HARMLESS_VALUE.test(bare)) continue;
    const quoted = mark === '"' || mark === "'";
    if (!quoted && (value.includes("(") || NAME_IN_CODE.test(bare))) continue;
    if (operator === "=" || quoted) return true;
    if (bare.length >= 8 && /[^A-Za-z.\-/]/.test(bare)) return true;
    const endsLine = /^[^\S\n]*(?:\n|$)/.test(text.slice(match.index + match[0].length));
    if (endsLine && ((bare.length >= 6 && /\d/.test(bare)) || bare.length >= 16)) return true;
  }
  return false;
}

function cpfDigitsAreValid(digits: string): boolean {
  if (/^(\d)\1+$/.test(digits)) return false;
  const check = (length: number): number => {
    let sum = 0;
    for (let index = 0; index < length; index++) sum += Number(digits[index]) * (length + 1 - index);
    return ((sum * 10) % 11) % 10;
  };
  return check(9) === Number(digits[9]) && check(10) === Number(digits[10]);
}

function brazilianCpf(text: string): boolean {
  if (/(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/.test(text)) return true;
  for (const match of text.matchAll(/(?<![\w.-])\d{11}(?![\w-])/g)) {
    if (cpfDigitsAreValid(match[0])) return true;
  }
  return false;
}

const CARD_BRANDS =
  /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3(?:0[0-5]|[68])\d{11}|35\d{14}|6\d{15}(?:\d{3})?)$/;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

function paymentCard(text: string): boolean {
  for (const match of text.matchAll(/(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-])/g)) {
    const digits = match[0].replace(/[ -]/g, "");
    if (CARD_BRANDS.test(digits) && passesLuhn(digits)) return true;
  }
  return false;
}

const CHECKS: Check[] = [
  {
    kind: "a private key",
    found: matches(/-----BEGIN[A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/),
  },
  {
    kind: "a cloud access key",
    found: matches(
      /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/,
      /aws_?secret_?access_?key["']?[ \t]{0,8}[=:][ \t]{0,8}["']?[A-Za-z0-9/+=]{30,}/i,
      /\bAIza[0-9A-Za-z_-]{35}/,
      /\bAccountKey=[A-Za-z0-9/+=]{40,}/i,
      /"private_key_id"\s{0,8}:\s{0,8}"[0-9a-f]{20,}"/,
    ),
  },
  {
    kind: "a provider token",
    found: matches(
      /\bgh[pousr]_[A-Za-z0-9]{30,}/,
      /\bgithub_pat_[A-Za-z0-9_]{22,}/,
      /\bglpat-[A-Za-z0-9_-]{20,}/,
      /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
      /\bxapp-\d-[A-Za-z0-9-]{10,}/,
      /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{16,}/,
      /discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{30,}/,
      /\bsk-(?=[A-Za-z0-9_-]{0,200}[0-9A-Z])[A-Za-z0-9_-]{20,}/,
      /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
      /\bwhsec_[A-Za-z0-9]{24,}/,
      /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/,
      /\bnpm_[A-Za-z0-9]{36}/,
      /\bhf_[A-Za-z0-9]{30,}/,
      /\bvc[kp]_[A-Za-z0-9_-]{20,}/,
      /\bya29\.[A-Za-z0-9_-]{20,}/,
      /\bops_eyJ[A-Za-z0-9_-]{40,}/,
      /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/,
      /\bbearer[ \t]{1,8}(?=[A-Za-z0-9._~+/-]{0,200}\d)[A-Za-z0-9._~+/=-]{20,}/i,
    ),
  },
  {
    kind: "a JSON web token",
    found: matches(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/),
  },
  { kind: "a connection string with a password", found: connectionStringWithPassword },
  { kind: "a password or secret value", found: passwordAssignment },
  { kind: "a Brazilian CPF number", found: brazilianCpf },
  { kind: "a payment card number", found: paymentCard },
];

const unmask = (text: string): string =>
  text.normalize("NFKC").replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");

export function sensitiveKind(text: string): string | null {
  if (hasHiddenCharacters(text)) return "hidden characters";
  const unmasked = unmask(text);
  const hit = CHECKS.find((check) => check.found(text) || check.found(unmasked));
  return hit ? hit.kind : null;
}

export type Shape = { document: MemoryDocument } | { problem: string };

export function shapeOf(slug: string, content: string): Shape {
  if (!isSlug(slug)) {
    return { problem: "the name must be 2 to 80 lowercase letters, digits or dashes" };
  }
  if (byteLength(content) > MAX_CONTENT_BYTES) return { problem: "it is larger than 32 KB" };
  let document: MemoryDocument;
  try {
    document = parseMemory(content);
  } catch (error) {
    if (!(error instanceof FrontMatterError)) throw error;
    return { problem: `its front matter cannot be read: ${error.message}` };
  }
  if (document.name !== slug) {
    return { problem: "the name in the front matter differs from the file name" };
  }
  if (!flatten(document.description)) return { problem: "it has no description" };
  if (document.metadata.has("topic") && !isTopic(metadataText(document, "topic"))) {
    return { problem: "the topic must be lowercase letters, digits and dashes" };
  }
  if (metadataText(document, "scope") === "personal") {
    return { problem: "it is marked as personal" };
  }
  return { document };
}

export function screen(slug: string, content: string): Shape {
  const shape = shapeOf(slug, content);
  if ("problem" in shape) return shape;
  const kind = sensitiveKind(content) ?? sensitiveKind(plainText(shape.document)) ?? sensitiveKind(slug);
  return kind ? { problem: `it looks like it contains ${kind}` } : shape;
}
