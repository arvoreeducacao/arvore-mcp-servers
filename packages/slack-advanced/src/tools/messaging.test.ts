import { describe, it, expect, vi } from "vitest";
import { MessagingTools, isAiAttributionEnabled, parsePostAt } from "./messaging.js";
import { SlackAdvancedMCPError } from "../types.js";
import type { SlackClient } from "../slack-client.js";

const sentBlocks = async (attribution?: boolean): Promise<Array<Record<string, unknown>>> => {
  const request = vi.fn().mockResolvedValue({ ok: true, channel: "C1", ts: "1.0" });
  const slack = { resolveChannelId: vi.fn().mockResolvedValue("C1"), request } as unknown as SlackClient;
  const tools = attribution === undefined ? new MessagingTools(slack) : new MessagingTools(slack, attribution);

  await tools.sendChannelMessage({ channel: "C1", text: "oi" });

  const [, params] = request.mock.calls.find(([method]) => method === "chat.postMessage")!;
  return JSON.parse((params as { blocks: string }).blocks);
};

describe("AI attribution", () => {
  it("puts the attribution line on top by default", async () => {
    const blocks = await sentBlocks();
    expect(blocks[0]).toEqual({
      type: "context",
      elements: [{ type: "mrkdwn", text: "Mensagem gerada e enviada por um agente de IA" }],
    });
  });

  it("leaves the attribution line out when disabled", async () => {
    const blocks = await sentBlocks(false);
    expect(blocks.some((block) => block.type === "context")).toBe(false);
    expect(blocks[0].type).toBe("rich_text");
  });
});

describe("link previews", () => {
  const postedWith = async (linkPreviews?: boolean): Promise<Record<string, unknown>> => {
    const request = vi.fn().mockResolvedValue({ ok: true, channel: "C1", ts: "1.0" });
    const slack = { resolveChannelId: vi.fn().mockResolvedValue("C1"), request } as unknown as SlackClient;
    const tools = new MessagingTools(slack);
    await tools.sendChannelMessage({ channel: "C1", text: "see https://example.com", link_previews: linkPreviews });
    const [, params] = request.mock.calls.find(([method]) => method === "chat.postMessage")!;
    return params as Record<string, unknown>;
  };

  it("keeps link previews off by default", async () => {
    expect(await postedWith()).toMatchObject({ unfurl_links: false, unfurl_media: false });
  });

  it("turns link previews on when asked", async () => {
    expect(await postedWith(true)).toMatchObject({ unfurl_links: true, unfurl_media: true });
  });
});

describe("thread replies", () => {
  it("posts a thread reply with the user token, keeping the attribution line", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, channel: "C1", ts: "2.0" });
    const slack = { resolveChannelId: vi.fn().mockResolvedValue("C1"), request } as unknown as SlackClient;
    const tools = new MessagingTools(slack);

    await tools.sendChannelMessage({ channel: "C1", thread_ts: "1.0", text: "oi" });

    const [, params] = request.mock.calls.find(([method]) => method === "chat.postMessage")!;
    expect(params).toMatchObject({ channel: "C1", thread_ts: "1.0" });
    expect(JSON.parse((params as { blocks: string }).blocks)[0].type).toBe("context");
  });
});

describe("isAiAttributionEnabled", () => {
  it("stays on when the variable is unset or truthy", () => {
    expect(isAiAttributionEnabled(undefined)).toBe(true);
    expect(isAiAttributionEnabled("")).toBe(true);
    expect(isAiAttributionEnabled("true")).toBe(true);
  });

  it("turns off for false-like values", () => {
    for (const value of ["false", "FALSE", "0", "off", " no "]) {
      expect(isAiAttributionEnabled(value)).toBe(false);
    }
  });
});

describe("parsePostAt", () => {
  it("reads Unix seconds as a number or a string", () => {
    expect(parsePostAt(1790365612)).toBe(1790365612);
    expect(parsePostAt("1790365612")).toBe(1790365612);
  });

  it("reads an ISO date with timezone", () => {
    expect(parsePostAt("2026-10-01T09:00:00-03:00")).toBe(Date.parse("2026-10-01T12:00:00Z") / 1000);
  });

  it("refuses an ISO date without timezone, which would silently use the server clock zone", () => {
    expect(parsePostAt("2026-10-01T09:00:00")).toBeNull();
  });
});

describe("sendDm", () => {
  it("posts straight to a DM id, without resolving a person", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true, channel: "D0DIRECTMS1", ts: "1.0" });
    const resolveDm = vi.fn().mockResolvedValue({ channelId: "D0DIRECTMS1", userId: null });
    const slack = { resolveDm, request } as unknown as SlackClient;

    const result = await new MessagingTools(slack).sendDm({ user: "D0DIRECTMS1", text: "oi" });

    expect(result.isError).toBeUndefined();
    expect(resolveDm).toHaveBeenCalledWith("D0DIRECTMS1");
    expect(request).toHaveBeenCalledWith("chat.postMessage", expect.objectContaining({ channel: "D0DIRECTMS1" }));
  });
});

describe("tool errors", () => {
  const slackThatFails = (error: Error) =>
    ({
      resolveChannelId: vi.fn().mockResolvedValue("C0123ABCD"),
      resolveUserId: vi.fn().mockRejectedValue(error),
      request: vi.fn().mockRejectedValue(error),
    }) as unknown as SlackClient;

  it("marks a failed send as an error so the agent does not read it as sent", async () => {
    const tools = new MessagingTools(slackThatFails(new SlackAdvancedMCPError("Slack API error: channel_not_found", "SLACK_API_ERROR")));

    const result = await tools.sendChannelMessage({ channel: "C0123ABCD", text: "oi" });

    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ code: "SLACK_API_ERROR" });
  });

  it("does not open a group DM when one of the names is ambiguous", async () => {
    const request = vi.fn();
    const slack = {
      resolveUserId: vi
        .fn()
        .mockResolvedValueOnce("U001")
        .mockRejectedValueOnce(new SlackAdvancedMCPError("matches more than one user", "AMBIGUOUS_USER")),
      request,
    } as unknown as SlackClient;

    const result = await new MessagingTools(slack).createGroupDm({ users: ["ana", "joão"], message: "oi" });

    expect(result.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses a schedule in the past without calling Slack", async () => {
    const request = vi.fn();
    const slack = { resolveChannelId: vi.fn(), request } as unknown as SlackClient;

    const result = await new MessagingTools(slack).scheduleMessage({ channel: "C0123ABCD", text: "oi", post_at: 1 });

    expect(result.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("channel names on message actions", () => {
  it("resolves #name before reacting", async () => {
    const request = vi.fn().mockResolvedValue({ ok: true });
    const slack = { resolveChannelId: vi.fn().mockResolvedValue("C0123ABCD"), request } as unknown as SlackClient;

    await new MessagingTools(slack).addReaction({ channel: "#eng-prs", ts: "1.2", emoji: "eyes" });

    expect(request).toHaveBeenCalledWith("reactions.add", { channel: "C0123ABCD", timestamp: "1.2", name: "eyes" });
  });
});

describe("createChannel", () => {
  it("reports the channel as created when only the topic fails, so the agent does not retry into name_taken", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "conversations.create") return { ok: true, channel: { id: "C0NEWCHAN", name: "novo", is_private: false } };
      throw new SlackAdvancedMCPError("Slack API error: too_long", "SLACK_API_ERROR");
    });
    const slack = { request } as unknown as SlackClient;

    const result = await new MessagingTools(slack).createChannel({ name: "novo", is_private: false, topic: "x".repeat(300) });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
      created: true,
      channel_id: "C0NEWCHAN",
      setup_errors: [{ step: "topic" }],
    });
  });
});
