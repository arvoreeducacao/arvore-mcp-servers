export function memoryFile(
  name: string,
  description: string,
  body = "The fact.",
  metadata: Record<string, string> = {},
): string {
  const fields = Object.entries({ type: "project", scope: "team", ...metadata })
    .map(([key, value]) => `  ${key}: ${value}\n`)
    .join("");
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\nmetadata:\n${fields}---\n\n${body}\n`;
}
