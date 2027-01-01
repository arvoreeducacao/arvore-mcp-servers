import { describe, expect, it, vi } from "vitest";
import { completionsUrl, createJudge, readVerdict } from "./judge.js";

const answer = (content: unknown) => ({ choices: [{ message: { content } }] });
const reply = (content: string) =>
  vi.fn(async () => new Response(JSON.stringify(answer(content)), { status: 200 }));

const judgeWith = (fetchImpl: unknown, key = "example-key") =>
  createJudge({
    endpoint: "https://ai.example.com/v1",
    model: "example-model",
    apiKey: async () => key,
    fetchImpl: fetchImpl as typeof fetch,
  });

const input = { memory: "the file", current: null };

describe("AI check", () => {
  it("sends the memory as data and reads the decision", async () => {
    const fetchImpl = reply('{"decision":"share","reason":"a fact"}');

    await expect(judgeWith(fetchImpl)(input)).resolves.toEqual({ decision: "share", reason: "a fact" });

    const [url, options] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(options.body as string) as { model: string; messages: Array<{ content: string }> };
    expect(url).toBe("https://ai.example.com/v1/chat/completions");
    expect(options.redirect).toBe("error");
    expect(body.model).toBe("example-model");
    expect(JSON.parse(body.messages[1].content)).toEqual(input);
  });

  it("accepts one code fence around the object", () => {
    expect(readVerdict(answer('```json\n{"decision":"hold","reason":"r"}\n```')).decision).toBe("hold");
  });

  it.each([
    "yes",
    '{"decision":"maybe","reason":"r"}',
    '{"decision":"share"}',
    '{"decision":"share","reason":"r","extra":1}',
    '["share"]',
    'Sure! {"decision":"share","reason":"r"}',
    "null",
  ])("treats %s as a failure", (content) => {
    expect(() => readVerdict(answer(content))).toThrow(/^ai-answer/);
  });

  it("fails with a code and never with the key or the body", async () => {
    const down = vi.fn(async () => new Response("error with example-key and the file", { status: 429 }));
    await expect(judgeWith(down)(input)).rejects.toThrow(/^ai-http-429$/);
    const broken = vi.fn(async () => {
      throw new Error("connect failed for example-key");
    });
    await expect(judgeWith(broken)(input)).rejects.toThrow(/^ai-unreachable$/);
    await expect(judgeWith(down, "")(input)).rejects.toThrow(/^ai-key-unusable$/);
  });

  it("only talks https", () => {
    expect(() => completionsUrl("http://ai.example.com/v1")).toThrow("ai-endpoint-not-https");
    expect(() => completionsUrl("not a url")).toThrow("ai-endpoint-invalid");
    expect(completionsUrl("https://ai.example.com/v1/chat/completions")).toBe(
      "https://ai.example.com/v1/chat/completions",
    );
  });
});
