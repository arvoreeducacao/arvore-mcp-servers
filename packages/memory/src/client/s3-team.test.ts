import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Judge } from "../core/review.js";
import { createHandler } from "../reviewer/handler.js";
import { createS3Store } from "../reviewer/s3-store.js";
import { awsError, FakeS3 } from "../testing/fake-s3.js";
import { memoryFile } from "../testing/fixtures.js";
import { configFor, sandbox } from "../testing/sandbox.js";
import { MemoryTools, type ToolResult } from "../tools.js";
import { classify } from "./errors.js";
import { S3Team, sessionName } from "./s3-team.js";
import { MemoryService, type SaveInput } from "./service.js";
import { sessionIndex } from "./session.js";

const BUCKET = "example-memory";

let s3: FakeS3;
let root: string;
let clean: () => Promise<void>;
let clock: number;
let verdict: ReturnType<typeof vi.fn<Parameters<Judge>, ReturnType<Judge>>>;

const serviceOf = (author = "jane"): MemoryService => {
  const config = configFor(`${root}/${author}`, {
    MEMORY_TEAM_URL: `s3://${BUCKET}`,
    MEMORY_AWS_PROFILE: "team",
  });
  const team = new S3Team(
    { kind: "s3", url: `s3://${BUCKET}/`, bucket: BUCKET },
    { s3: s3 as unknown as S3Client, author: async () => author },
    config.cacheDir,
    () => clock,
  );
  return new MemoryService(config, team, { timeoutMs: 30, intervalMs: 5 }, () => new Date(clock));
};

function reviewerOnline(): void {
  const handler = createHandler({
    bucket: BUCKET,
    store: createS3Store(s3 as unknown as S3Client, BUCKET),
    judge: verdict,
    now: () => new Date("2026-05-01T12:00:00.000Z"),
    log: () => {},
  });
  s3.after = async (_operation, key) => {
    if (key.startsWith("incoming/")) {
      await handler({ Records: [{ s3: { bucket: { name: BUCKET }, object: { key, size: 100 } } }] });
    }
  };
}

const expired = () => awsError("CredentialsProviderError");

const fact = (extra: Partial<SaveInput> = {}): SaveInput => ({
  slug: "deploy-order",
  description: "Migrations run before the API",
  content: "Run the migration, then deploy the API.",
  type: "project",
  scope: "team",
  ...extra,
});

const text = (result: ToolResult): string => result.content[0].text;

beforeEach(async () => {
  s3 = new FakeS3();
  clock = Date.parse("2026-05-01T12:00:00.000Z");
  verdict = vi.fn<Parameters<Judge>, ReturnType<Judge>>(async () => ({ decision: "share", reason: "a fact" }));
  ({ root, clean } = await sandbox());
});

afterEach(() => clean());

describe("team on S3", () => {
  it("sends a request to the folder of its author and waits for the outcome", async () => {
    reviewerOnline();

    const result = text(await new MemoryTools(serviceOf()).save(fact()));

    expect(result).toContain('Shared "deploy-order" with the team.');
    expect(s3.calls).toContainEqual({ operation: "PutObject", key: expect.stringMatching(/^incoming\/jane\/[0-9a-f-]{36}\.json$/) });
    expect(s3.text("team/deploy-order.md")).toContain("author: jane");
  });

  it("says what the reviewer held", async () => {
    reviewerOnline();
    verdict.mockResolvedValueOnce({ decision: "hold", reason: "It is a preference" });

    const result = text(await new MemoryTools(serviceOf()).save(fact()));

    expect(result).toContain("Not applied: It is a preference.");
  });

  it("ends the reason with one period", async () => {
    reviewerOnline();
    verdict.mockResolvedValueOnce({ decision: "hold", reason: "It is a preference." });

    const result = text(await new MemoryTools(serviceOf()).save(fact()));

    expect(result).toContain("Not applied: It is a preference. Nothing changed");
  });

  it("shows a save to its author right away, and stops showing it after the undo", async () => {
    reviewerOnline();
    const service = serviceOf();
    const tools = new MemoryTools(service);
    await service.refresh();

    const saved = text(await tools.save(fact()));
    expect(text(await tools.read({ slug: "deploy-order" }))).toContain("Run the migration");

    const request = /memory_undo with request "([^"]+)"/.exec(saved)?.[1] ?? "";
    await tools.undo({ request });
    expect(text(await tools.read({ slug: "deploy-order" }))).toContain("There is no memory named");
  });

  it("reports later a request that got no answer in time", async () => {
    const service = serviceOf();
    const result = await service.save(fact());
    expect(result).toMatchObject({ status: "submitted", submission: { status: "pending" } });

    reviewerOnline();
    const [pending] = s3.keys("incoming/");
    await s3.after?.("PutObject", pending);
    clock += 61_000;
    await service.refresh();

    await expect(service.outbox.takeNotices()).resolves.toEqual([expect.stringContaining("was applied: shared")]);
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toEqual([]);
  });

  it("mirrors the team drawer and refreshes at most once a minute", async () => {
    s3.put("team/MEMORY.md", "## (no topic)\n- [a-fact](a-fact.md) — x\n");
    s3.put("team/a-fact.md", memoryFile("a-fact", "x"));
    s3.put("team/../escape.md", "no");
    const service = serviceOf();

    await service.refresh();
    await service.refresh();

    expect(s3.calls.filter((call) => call.operation === "ListObjectsV2")).toHaveLength(1);
    await expect(service.team?.slugs()).resolves.toEqual(["a-fact"]);
    await expect(service.team?.read("a-fact.md")).resolves.toContain("name: a-fact");
    await expect(service.team?.read("../escape.md")).resolves.toBeNull();

    s3.put("team/a-fact.md", memoryFile("a-fact", "changed"));
    clock += 61_000;
    await service.refresh();
    await expect(service.team?.read("a-fact.md")).resolves.toContain("changed");
  });

  it("reads from the copy when the sign-in expired and says how old it is", async () => {
    s3.put("team/MEMORY.md", "## (no topic)\n- [a-fact](a-fact.md) — x\n");
    s3.put("team/a-fact.md", memoryFile("a-fact", "x"));
    const service = serviceOf();
    await service.refresh();
    s3.fault = expired;
    clock += 3 * 3_600_000;

    const result = text(await new MemoryTools(service).read({ slug: "a-fact" }));

    expect(result).toContain("name: a-fact");
    expect(result).toContain("aws sso login --profile team");
    await expect(sessionIndex(service, { teamOnly: false, maxChars: 9_500 })).resolves.toContain("(a-fact.md)");
  });

  it("keeps a save waiting and sends it on the next sync", async () => {
    const service = serviceOf();
    s3.fault = expired;

    const result = text(await new MemoryTools(service).save(fact()));

    expect(result).toContain("Not sent yet");
    expect(result).toContain("aws sso login --profile team");
    s3.fault = null;
    reviewerOnline();
    clock += 61_000;
    await service.refresh();
    await service.flush(100);

    expect(s3.text("team/deploy-order.md")).toContain("author: jane");
    await expect(service.outbox.takeNotices()).resolves.toEqual([expect.stringContaining("was applied: shared")]);
  });

  it("cancels a save that never left", async () => {
    const service = serviceOf();
    s3.fault = expired;
    const result = await service.save(fact());
    const id = result.scope === "team" && result.status === "submitted" ? result.submission.id : "";

    await expect(service.undo(id)).resolves.toEqual({ status: "cancelled", id });
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toEqual([]);
  });

  it("takes back a save that arrived while its answer was lost", async () => {
    const service = serviceOf();
    reviewerOnline();
    const online = s3.after;
    s3.after = async (operation, key) => {
      await online?.(operation, key);
      if (operation === "PutObject" && key.startsWith("incoming/")) throw awsError("TimeoutError");
    };
    const result = await service.save(fact());
    const id = result.scope === "team" && result.status === "submitted" ? result.submission.id : "";
    expect(result).toMatchObject({ submission: { status: "waiting", problem: "network" } });
    expect(s3.text("team/deploy-order.md")).not.toBeNull();
    s3.after = online;

    await expect(service.undo(id)).resolves.toMatchObject({ status: "done", outcome: { status: "undone" } });
    expect(s3.text("team/deploy-order.md")).toBeNull();
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toEqual([]);
  });

  it("says nothing was shared when the lost save never arrived", async () => {
    const service = serviceOf();
    s3.fault = (operation) => (operation === "PutObject" ? awsError("TimeoutError") : undefined);
    const result = await service.save(fact());
    const id = result.scope === "team" && result.status === "submitted" ? result.submission.id : "";
    s3.fault = null;
    reviewerOnline();

    await expect(service.undo(id)).resolves.toEqual({ status: "cancelled", id });
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toEqual([]);
  });

  it("does not cancel an undo that may have arrived", async () => {
    const service = serviceOf();
    reviewerOnline();
    const tools = new MemoryTools(service);
    const result = await service.save(fact());
    const id = result.scope === "team" && result.status === "submitted" ? result.submission.id : "";
    s3.fault = (operation) => (operation === "PutObject" ? awsError("TimeoutError") : undefined);

    const undo = await service.undo(id);

    expect(undo.status).toBe("waiting");
    expect(text(await tools.undo({ request: undo.id }))).toContain("may be under way already");
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toHaveLength(1);
    s3.fault = null;
    await service.flush(100);
    expect(s3.text("team/deploy-order.md")).toBeNull();
  });

  it("says so when a request gets no answer in a day", async () => {
    const service = serviceOf();
    await service.save(fact());
    clock += 25 * 60 * 60 * 1000;

    await service.flush(0);

    await expect(service.outbox.takeNotices()).resolves.toEqual([expect.stringContaining("no answer in a day")]);
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toEqual([]);
  });

  it("keeps the text when a waiting save is held later", async () => {
    const service = serviceOf();
    s3.fault = expired;
    await service.save(fact());
    s3.fault = null;
    verdict.mockResolvedValue({ decision: "hold", reason: "Not durable" });
    reviewerOnline();

    await service.flush(100);

    const [notice] = await service.outbox.takeNotices();
    expect(notice).toContain("was not applied: Not durable");
    expect(notice).toContain(".outbox/returned/");
  });

  it("does not queue a write the bucket refused", async () => {
    const service = serviceOf();
    s3.fault = (operation) => (operation === "PutObject" ? awsError("AccessDenied") : undefined);

    const result = text(await new MemoryTools(service).save(fact()));

    expect(result).toContain("refused the write");
    await expect(service.outbox.entries(`s3://${BUCKET}/`)).resolves.toEqual([]);
  });

  it("does not send a waiting save to another team", async () => {
    const service = serviceOf();
    s3.fault = expired;
    await service.save(fact());

    await expect(service.outbox.entries("s3://another-bucket/")).resolves.toEqual([]);
  });

  it("does not upload a secret", async () => {
    const secret = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");

    await serviceOf().save(fact({ content: secret }));

    expect(s3.writes("incoming/")).toBe(0);
  });
});

describe("identity and errors", () => {
  it("takes the session name from the caller identity", () => {
    expect(sessionName("arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_Dev_abc/jane.doe")).toBe("jane.doe");
    expect(() => sessionName("arn:aws:iam::123456789012:root")).toThrow("MEMORY_AUTHOR");
  });

  it("tells apart sign-in, network and permission problems", () => {
    expect(classify(awsError("ExpiredToken"))).toBe("sign-in");
    expect(classify(Object.assign(new Error("x"), { code: "ENOTFOUND" }))).toBe("network");
    expect(classify(awsError("AccessDenied"))).toBe("denied");
    expect(classify(awsError("SlowDown"))).toBe("unreachable");
  });
});
