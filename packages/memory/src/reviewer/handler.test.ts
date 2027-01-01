import type { S3Client } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryRequest, Outcome } from "../core/contract.js";
import { ReviewFailure, type Judge } from "../core/review.js";
import { awsError, FakeS3 } from "../testing/fake-s3.js";
import { memoryFile, requestId } from "../testing/fixtures.js";
import { createHandler, parseIncomingKey, type S3Event } from "./handler.js";
import { createS3Store } from "./s3-store.js";

const BUCKET = "example-memory";

let s3: FakeS3;
let logs: string[];
let judge: ReturnType<typeof vi.fn<Parameters<Judge>, ReturnType<Judge>>>;
let handler: (event: S3Event) => Promise<void>;
let counter: number;

const event = (key: string, size = 100, bucket = BUCKET): S3Event => ({
  Records: [{ s3: { bucket: { name: bucket }, object: { key, size } } }],
});

beforeEach(() => {
  s3 = new FakeS3();
  logs = [];
  counter = 0;
  judge = vi.fn<Parameters<Judge>, ReturnType<Judge>>(async () => ({ decision: "share", reason: "a fact" }));
  handler = createHandler({
    bucket: BUCKET,
    store: createS3Store(s3 as unknown as S3Client, BUCKET),
    judge,
    now: () => new Date("2026-05-01T12:00:00.000Z"),
    log: (entry) => logs.push(JSON.stringify(entry)),
  });
});

function drop(author: string, request: MemoryRequest | Record<string, unknown>): string {
  counter += 1;
  const id = requestId(counter);
  s3.put(`incoming/${author}/${id}.json`, JSON.stringify(request));
  return id;
}

const run = (author: string, id: string) => handler(event(`incoming/${author}/${id}.json`));

const outcomeOf = (author: string, id: string): Outcome =>
  JSON.parse(s3.text(`outcomes/${author}/${id}.json`) ?? "null") as Outcome;

async function save(author: string, slug: string, body: string, metadata?: Record<string, string>) {
  const id = drop(author, {
    version: 1,
    action: "save",
    slug,
    content: memoryFile(slug, `About ${slug}`, body, metadata),
  });
  await run(author, id);
  return id;
}

async function act(author: string, request: MemoryRequest): Promise<Outcome> {
  const id = drop(author, request);
  await run(author, id);
  return outcomeOf(author, id);
}

describe("saving", () => {
  it("writes the memory, the index and the topic, then removes the request", async () => {
    const id = await save("jane", "deploy-order", "Migrations run first.", { topic: "deploy" });

    expect(outcomeOf("jane", id)).toMatchObject({ status: "shared", slug: "deploy-order", previousVersionId: null });
    const file = s3.text("team/deploy-order.md") ?? "";
    expect(file).toContain("  author: jane\n  updated_by: jane\n");
    expect(file).toContain(`  request: ${id}\n`);
    expect(s3.text("team/MEMORY.md")).toBe("## deploy\n- [deploy-order](deploy-order.md) — About deploy-order\n");
    expect(s3.text("team/topics/deploy.md")).toContain("(deploy-order.md)");
    expect(s3.keys("incoming/")).toEqual([]);
    expect(judge).toHaveBeenCalledWith({ memory: expect.stringContaining("Migrations run first."), current: null });
  });

  it("takes the author from the path and never from the request", async () => {
    const id = drop("jane", {
      version: 1,
      action: "save",
      slug: "a-fact",
      author: "mallory",
      content: memoryFile("a-fact", "x", "y", { author: "mallory", updated_by: "mallory", request: "forged" }),
    });
    await run("jane", id);

    const file = s3.text("team/a-fact.md") ?? "";
    expect(file).not.toContain("mallory");
    expect(file).not.toContain("forged");
    expect(file).toContain("  author: jane\n");
  });

  it("keeps the first author and gives the judge the current text on an update", async () => {
    await save("jane", "a-fact", "one");
    await save("bob", "a-fact", "one and two");

    const file = s3.text("team/a-fact.md") ?? "";
    expect(file).toContain("  author: jane\n  updated_by: bob\n");
    expect(judge.mock.calls[1][0].current).toContain("one");
  });

  it("holds what the judge holds and writes nothing to the team", async () => {
    judge.mockResolvedValueOnce({ decision: "hold", reason: "It is about a person" });
    const id = await save("jane", "about-bob", "Bob prefers mornings.");

    expect(outcomeOf("jane", id)).toMatchObject({ status: "held", reason: "It is about a person" });
    expect(s3.keys("team/")).toEqual([]);
    expect(s3.keys("incoming/")).toEqual([]);
  });

  it("holds a secret without asking the judge and never repeats it", async () => {
    const value = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");
    const id = await save("jane", "a-key", value);

    expect(outcomeOf("jane", id)).toMatchObject({ status: "held" });
    expect(judge).not.toHaveBeenCalled();
    expect(`${logs.join()}${s3.text(`outcomes/jane/${id}.json`)}`).not.toContain(value);
  });

  it("does not repeat a secret that the judge puts in its reason", async () => {
    const value = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");
    judge.mockResolvedValueOnce({ decision: "hold", reason: `it has ${value}` });
    const id = await save("jane", "a-fact", "y");

    expect(outcomeOf("jane", id).reason).toBe("the reason was withheld");
  });

  it.each([
    ["a request it does not understand", { version: 2 }],
    ["a slug that leaves the folder", { version: 1, action: "save", slug: "../MEMORY", content: "x" }],
  ])("holds %s", async (_label, request) => {
    const id = drop("jane", request);
    await run("jane", id);

    expect(outcomeOf("jane", id).status).toBe("held");
    expect(s3.keys("team/")).toEqual([]);
  });

  it("holds a request that is too large without reading it", async () => {
    const id = drop("jane", { version: 1 });
    await handler(event(`incoming/jane/${id}.json`, 1_000_000));

    expect(outcomeOf("jane", id).status).toBe("held");
    expect(s3.calls.some((call) => call.operation === "GetObject" && call.key.startsWith("incoming/"))).toBe(false);
  });
});

describe("failures", () => {
  it("throws twice, then writes failed and shares nothing", async () => {
    judge.mockRejectedValue(new ReviewFailure("ai-http-500"));
    const id = drop("jane", { version: 1, action: "save", slug: "a-fact", content: memoryFile("a-fact", "x") });

    await expect(run("jane", id)).rejects.toThrow("review failed: ai-http-500");
    expect(outcomeOf("jane", id)).toBeNull();
    await expect(run("jane", id)).rejects.toThrow("ai-http-500");
    expect(outcomeOf("jane", id)).toBeNull();
    await expect(run("jane", id)).rejects.toThrow("ai-http-500");

    expect(outcomeOf("jane", id)).toMatchObject({ status: "failed", slug: "a-fact" });
    expect(s3.keys("team/")).toEqual([]);
    expect(s3.keys("incoming/")).toEqual([]);
    expect(s3.keys("outcomes/")).toEqual([`outcomes/jane/${id}.json`]);

    await run("jane", id);
    expect(judge).toHaveBeenCalledTimes(3);
  });

  it("never puts an error message, which may quote content, in a log or an error", async () => {
    judge.mockRejectedValue(new SyntaxError('Unexpected token in "the private body"'));
    const id = drop("jane", { version: 1, action: "save", slug: "a-fact", content: memoryFile("a-fact", "x") });

    const failure = await run("jane", id).catch((error: Error) => error.message);

    expect(failure).toBe("review failed: SyntaxError");
    expect(logs.join()).not.toContain("private body");
  });

  it("finishes on the retry when the index could not be written", async () => {
    await save("jane", "a-fact", "one");
    let broken = true;
    s3.fault = (operation, key) =>
      broken && operation === "PutObject" && key === "team/MEMORY.md" ? awsError("SlowDown") : undefined;
    const id = drop("jane", {
      version: 1,
      action: "save",
      slug: "a-fact",
      content: memoryFile("a-fact", "changed", "two"),
    });

    await expect(run("jane", id)).rejects.toThrow("SlowDown");
    broken = false;
    await run("jane", id);

    expect(outcomeOf("jane", id)).toMatchObject({ status: "shared" });
    expect(outcomeOf("jane", id).previousVersionId).toBeTruthy();
    expect(s3.text("team/MEMORY.md")).toContain("changed");
    expect(judge).toHaveBeenCalledTimes(2);
  });

  it("reports shared, not failed, when the file was written and the index never was", async () => {
    s3.fault = (operation, key) =>
      operation === "PutObject" && key === "team/MEMORY.md" ? awsError("SlowDown") : undefined;
    const id = drop("jane", { version: 1, action: "save", slug: "a-fact", content: memoryFile("a-fact", "x") });
    for (let attempt = 0; attempt < 3; attempt++) await expect(run("jane", id)).rejects.toThrow();

    expect(outcomeOf("jane", id)).toMatchObject({ status: "shared" });
  });

  it("is harmless when the same event runs twice", async () => {
    const id = await save("jane", "a-fact", "one");
    const writes = s3.writes("team/");
    await run("jane", id);

    expect(judge).toHaveBeenCalledTimes(1);
    expect(s3.writes("team/")).toBe(writes);
    expect(outcomeOf("jane", id).status).toBe("shared");
  });

  it("ignores other buckets and keys outside incoming", async () => {
    await handler(event(`incoming/jane/${requestId(1)}.json`, 10, "other-bucket"));
    await handler(event("team/a-fact.md"));
    await handler(event(`incoming/%2E%2E/${requestId(1)}.json`));

    expect(s3.calls).toEqual([]);
  });

  it("reads the author from an encoded key", () => {
    expect(parseIncomingKey(`incoming/jane.doe%40example.com/${requestId(1)}.json`)?.author).toBe(
      "jane.doe@example.com",
    );
    expect(parseIncomingKey(`incoming/a/b/${requestId(1)}.json`)).toBeNull();
  });
});

describe("undo", () => {
  it("restores the version from before", async () => {
    await save("jane", "a-fact", "one");
    const before = s3.text("team/a-fact.md");
    const second = await save("bob", "a-fact", "two");

    expect(await act("bob", { version: 1, action: "undo", request: second })).toMatchObject({
      status: "undone",
      slug: "a-fact",
    });
    expect(s3.text("team/a-fact.md")).toBe(before);
  });

  it("removes a memory that was new", async () => {
    const id = await save("jane", "a-fact", "one", { topic: "api" });

    expect((await act("jane", { version: 1, action: "undo", request: id })).status).toBe("undone");
    expect(s3.keys("team/")).toEqual(["team/MEMORY.md"]);
    expect(s3.text("team/MEMORY.md")).toBe("");
  });

  it("is only for the sender of the request", async () => {
    const id = await save("jane", "a-fact", "one");

    expect((await act("bob", { version: 1, action: "undo", request: id })).status).toBe("held");
    expect(s3.text("team/a-fact.md")).not.toBeNull();
  });

  it("does nothing when the memory changed after that save", async () => {
    const first = await save("jane", "a-fact", "one");
    await save("bob", "a-fact", "two");

    expect((await act("jane", { version: 1, action: "undo", request: first })).status).toBe("held");
    expect(s3.text("team/a-fact.md")).toContain("two");
  });

  it("cancels a save that was not reviewed yet", async () => {
    const pending = drop("jane", { version: 1, action: "save", slug: "a-fact", content: memoryFile("a-fact", "x") });

    expect((await act("jane", { version: 1, action: "undo", request: pending })).status).toBe("undone");
    await run("jane", pending);
    expect(judge).not.toHaveBeenCalled();
    expect(s3.keys("team/")).toEqual([]);
  });
});

describe("remove", () => {
  it("is only for the first author", async () => {
    await save("jane", "a-fact", "one");
    await save("bob", "a-fact", "two");

    expect((await act("bob", { version: 1, action: "remove", slug: "a-fact" })).status).toBe("held");
    expect((await act("jane", { version: 1, action: "remove", slug: "a-fact" })).status).toBe("removed");
    expect(s3.text("team/a-fact.md")).toBeNull();
    expect(s3.text("team/MEMORY.md")).toBe("");
  });

  it("holds a name that does not exist", async () => {
    expect((await act("jane", { version: 1, action: "remove", slug: "nothing" })).status).toBe("held");
  });
});
