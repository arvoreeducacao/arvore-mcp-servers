import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { BUNDLE_PATH, bundleReviewer } from "../scripts/bundle-reviewer.mjs";

describe("reviewer bundle", () => {
  it("is the committed build of the current source, run `pnpm bundle` when this fails", async () => {
    expect(await readFile(BUNDLE_PATH, "utf8")).toBe(await bundleReviewer());
  });

  it("only leaves the AWS SDK to the runtime", async () => {
    const imports = (await bundleReviewer()).match(/from "([^"]+)"/g) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    for (const line of imports) expect(line).toMatch(/from "(@aws-sdk\/client-(s3|secrets-manager)|node:[a-z]+)"/);
  });
});
