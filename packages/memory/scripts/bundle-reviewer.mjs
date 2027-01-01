import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

export const BUNDLE_PATH = join(root, "deploy", "aws", "reviewer.mjs");

export async function bundleReviewer() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["src/reviewer/entry.ts"],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    external: ["@aws-sdk/*"],
    tsconfigRaw: {},
    charset: "utf8",
    legalComments: "none",
    write: false,
  });
  return result.outputFiles[0].text
    .replace(/^\/\/ (?:src|\.\.|node_modules)\/.*\n/gm, "")
    .replace(/\/\* @__PURE__ \*\/ /g, "");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFile(BUNDLE_PATH, await bundleReviewer());
}
