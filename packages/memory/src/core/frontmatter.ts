import { hasHiddenCharacters } from "./text.js";

export interface Scalar {
  text: string;
  quoted: boolean;
}

export type Value = Scalar | Scalar[];

export interface MemoryDocument {
  name: string;
  description: string;
  metadata: Map<string, Value>;
  extra: Map<string, Value>;
  body: string;
}

export class FrontMatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrontMatterError";
  }
}

interface Entry {
  key: string;
  inline: string;
  nested: string[];
}

const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_.-]*):(?:[ \t]+(.*))?$/;
const LIST_LINE = /^\s*-(?:\s+(.*))?$/;
const BLOCK_SCALAR = /^[|>][0-9+-]*$/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

function readEntries(lines: string[], indent: number): Entry[] {
  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const current = entries[entries.length - 1];
    const trimmed = line.trim();
    if (!trimmed) {
      current?.nested.push("");
      continue;
    }
    const depth = indentOf(line);
    const sameLevelItem = depth === indent && current?.inline === "" && LIST_LINE.test(line);
    if (depth > indent || sameLevelItem) {
      if (!current) throw new FrontMatterError("a line is indented under no key");
      current.nested.push(line);
      continue;
    }
    if (trimmed.startsWith("#")) continue;
    const match = depth === indent ? KEY_LINE.exec(line.slice(indent).trimEnd()) : null;
    if (!match) throw new FrontMatterError("a line is not a key and a value");
    const key = match[1];
    if (seen.has(key)) throw new FrontMatterError("a key appears twice");
    seen.add(key);
    entries.push({ key, inline: (match[2] ?? "").trim(), nested: [] });
  }
  for (const entry of entries) {
    while (entry.nested.length && !entry.nested[entry.nested.length - 1].trim()) entry.nested.pop();
  }
  return entries;
}

const ESCAPES: Record<string, string> = {
  "\\": "\\",
  '"': '"',
  "/": "/",
  " ": " ",
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  "0": "\0",
};

function unescapeDouble(text: string): string {
  return text.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g,
    (whole, escape: string) => {
      if (escape.length > 1) {
        const code = Number.parseInt(escape.slice(1), 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ESCAPES[escape] ?? whole;
    },
  );
}

function unquote(text: string): Scalar {
  const double = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/.exec(text);
  if (double) return { text: unescapeDouble(double[1]), quoted: true };
  const single = /^'((?:[^']|'')*)'(?:\s+#.*)?$/.exec(text);
  if (single) return { text: single[1].replace(/''/g, "'"), quoted: true };
  return { text, quoted: text.startsWith('"') || text.startsWith("'") };
}

function scalarOf(entry: Entry): Scalar {
  if (BLOCK_SCALAR.test(entry.inline)) {
    const joiner = entry.inline.startsWith("|") ? "\n" : " ";
    return { text: entry.nested.map((line) => line.trim()).join(joiner).trim(), quoted: true };
  }
  const joined = [entry.inline, ...entry.nested.map((line) => line.trim())].filter(Boolean).join(" ");
  return unquote(joined);
}

function listItem(text: string): Scalar {
  const quoted = text.startsWith('"') || text.startsWith("'");
  if (!quoted && (/^[[{&*]/.test(text) || /:(\s|$)/.test(text))) {
    throw new FrontMatterError("nested values are not supported");
  }
  return unquote(text);
}

function flowItems(inner: string): string[] {
  const items = inner.match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? [];
  return items.map((item) => item.trim()).filter(Boolean);
}

function valueOf(entry: Entry): Value {
  const { inline, nested } = entry;
  if (inline.startsWith("[") && inline.endsWith("]") && !nested.length) {
    return flowItems(inline.slice(1, -1)).map(listItem);
  }
  if (inline.startsWith("{")) throw new FrontMatterError("nested values are not supported");
  if (inline === "" && nested.length) {
    return nested
      .filter((line) => line.trim())
      .map((line) => {
        const item = LIST_LINE.exec(line);
        if (!item) throw new FrontMatterError("nested values are not supported");
        return listItem((item[1] ?? "").trim());
      });
  }
  return scalarOf(entry);
}

function readMetadata(entry: Entry): Map<string, Value> {
  if (entry.inline !== "" && entry.inline !== "{}") {
    throw new FrontMatterError("metadata must be a block of keys");
  }
  const first = entry.nested.find((line) => line.trim());
  if (!first) return new Map();
  return new Map(
    readEntries(entry.nested, indentOf(first)).map((child) => [child.key, valueOf(child)]),
  );
}

export function parseMemory(source: string): MemoryDocument {
  const lines = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines[0].trimEnd() !== "---") throw new FrontMatterError("there is no front matter");
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 0) throw new FrontMatterError("the front matter is not closed");

  const document: MemoryDocument = {
    name: "",
    description: "",
    metadata: new Map(),
    extra: new Map(),
    body: lines.slice(end + 1).join("\n").replace(/^\n+/, "").trimEnd(),
  };

  for (const entry of readEntries(lines.slice(1, end), 0)) {
    if (entry.key === "name") document.name = scalarOf(entry).text;
    else if (entry.key === "description") document.description = scalarOf(entry).text;
    else if (entry.key === "metadata") document.metadata = readMetadata(entry);
    else document.extra.set(entry.key, valueOf(entry));
  }
  return document;
}

function plainSafe(text: string): boolean {
  return (
    text.length > 0 &&
    text === text.trim() &&
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(text) &&
    !/: |\s#|:$/.test(text) &&
    !/[\n\r\t\u2028\u2029]/.test(text) &&
    !hasHiddenCharacters(text)
  );
}

const looksTyped = (text: string): boolean =>
  /^(?:true|false|yes|no|on|off|null|~|[-+]?\d[\d_]*(?:\.\d+)?)$/i.test(text);

const emitText = (text: string): string =>
  plainSafe(text) && !looksTyped(text) ? text : JSON.stringify(text);

const emitScalar = (scalar: Scalar): string =>
  !scalar.quoted && plainSafe(scalar.text) ? scalar.text : JSON.stringify(scalar.text);

function emitEntry(lines: string[], pad: string, key: string, value: Value): void {
  if (Array.isArray(value)) {
    if (!value.length) {
      lines.push(`${pad}${key}: []`);
      return;
    }
    lines.push(`${pad}${key}:`);
    for (const item of value) lines.push(`${pad}  - ${emitScalar(item)}`);
    return;
  }
  if (!value.quoted && value.text === "") lines.push(`${pad}${key}:`);
  else lines.push(`${pad}${key}: ${emitScalar(value)}`);
}

export function serializeMemory(document: MemoryDocument): string {
  const lines = [
    "---",
    `name: ${emitText(document.name)}`,
    `description: ${emitText(document.description)}`,
  ];
  for (const [key, value] of document.extra) emitEntry(lines, "", key, value);
  if (document.metadata.size) {
    lines.push("metadata:");
    for (const [key, value] of document.metadata) emitEntry(lines, "  ", key, value);
  }
  lines.push("---", "");
  const body = document.body.trimEnd();
  return body ? `${lines.join("\n")}\n${body}\n` : lines.join("\n");
}

export function plainText(document: MemoryDocument): string {
  const fields = [...document.extra, ...document.metadata].flatMap(([key, value]) =>
    (Array.isArray(value) ? value : [value]).map((item) => `${key}: ${item.text}`),
  );
  return [document.name, document.description, ...fields, document.body].join("\n");
}

export function metadataText(document: MemoryDocument, key: string): string | undefined {
  const value = document.metadata.get(key);
  return value && !Array.isArray(value) && value.text ? value.text : undefined;
}

export function setMetadata(document: MemoryDocument, key: string, text: string | undefined): void {
  document.metadata.delete(key);
  if (text) document.metadata.set(key, { text, quoted: false });
}
