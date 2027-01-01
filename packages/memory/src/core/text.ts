const HIDDEN = /(?![\t\n\r])\p{Cc}|[\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u;
const EVERY_HIDDEN = new RegExp(HIDDEN.source, "gu");
const SPACES = /(?:\s|\u200B|\u2028|\u2029|\u2060|\uFEFF)+/g;

export const hasHiddenCharacters = (text: string): boolean => HIDDEN.test(text);

export function flatten(text: string): string {
  return text.replace(EVERY_HIDDEN, " ").replace(SPACES, " ").trim();
}

export function cut(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join("")}…`;
}

export function safeLine(text: string, max: number): string {
  const line = flatten(text)
    .replace(/\[/g, "(")
    .replace(/\]/g, ")")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/:\/\//g, ": //")
    .replace(/\bwww\./gi, "www .");
  return cut(line, max);
}

export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function slugify(text: string, max: number): string {
  return fold(text)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, max)
    .replace(/-+$/, "");
}
