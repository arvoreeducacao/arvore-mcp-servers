import { isTopic, type Scope } from "./core/contract.js";
import { indexLine } from "./core/memory-index.js";
import { safeLine } from "./core/text.js";
import { ConfigError } from "./client/config.js";
import { hint } from "./client/errors.js";
import { describeFreshness } from "./client/freshness.js";
import { frameTeamText } from "./client/frame.js";
import {
  InputError,
  type MemoryService,
  type SaveInput,
  type Submission,
} from "./client/service.js";

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const NO_TEAM = "No team drawer is configured (MEMORY_TEAM_URL).";
const REASON_CHARS = 240;

export class MemoryTools {
  constructor(private readonly service: MemoryService) {}

  private async answer(work: () => Promise<string>): Promise<ToolResult> {
    try {
      const text = await work();
      const notices = await this.service.outbox.takeNotices();
      return { content: [{ type: "text", text: [...notices, text].join("\n\n") }] };
    } catch (error) {
      const known = error instanceof InputError || error instanceof ConfigError;
      const reason = known ? error.message : error instanceof Error ? error.name : "unknown error";
      return { content: [{ type: "text", text: `Memory failed: ${reason}` }], isError: true };
    }
  }

  private async teamHeader(): Promise<string> {
    const freshness = await this.service.refresh();
    return freshness ? describeFreshness(freshness, this.service.config.awsProfile) : NO_TEAM;
  }

  list({ topic }: { topic?: string }): Promise<ToolResult> {
    return this.answer(async () => {
      if (topic !== undefined && !isTopic(topic)) throw new InputError("topic is not valid");
      const header = await this.teamHeader();
      const personal = topic
        ? (await this.service.personal.all())
            .filter((memory) => memory.topic === topic)
            .map((memory) => indexLine(memory.name, memory.description))
            .join("\n")
        : (await this.service.personal.index()).trim();
      const team = (await this.service.team?.read(topic ? `topics/${topic}.md` : "MEMORY.md")) ?? "";
      return [
        `Personal drawer, only on this computer (${this.service.personal.directory}):`,
        personal || "Nothing here yet.",
        "",
        header,
        team.trim() ? frameTeamText(team) : this.service.team ? "Nothing here yet." : "",
      ]
        .join("\n")
        .trim();
    });
  }

  read({ slug, drawer }: { slug: string; drawer?: Scope }): Promise<ToolResult> {
    return this.answer(async () => {
      const blocks: string[] = [];
      if (drawer !== "team") {
        const personal = await this.service.personal.read(slug);
        if (personal !== null) blocks.push(`Personal drawer:\n${personal.trimEnd()}`);
      }
      if (drawer !== "personal" && this.service.team) {
        const header = await this.teamHeader();
        const team = await this.service.team.read(`${slug}.md`);
        if (team !== null) blocks.push(`${header}\n${frameTeamText(team)}`);
      }
      return blocks.join("\n\n") || `There is no memory named "${safeLine(slug, 100)}".`;
    });
  }

  search({ query, limit = 10 }: { query: string; limit?: number }): Promise<ToolResult> {
    return this.answer(async () => {
      const header = await this.teamHeader();
      const hits = await this.service.search(query, limit);
      const lines = (drawer: Scope): string =>
        hits
          .filter((hit) => hit.drawer === drawer)
          .map((hit) => indexLine(hit.memory.name, hit.memory.description))
          .join("\n");
      const personal = lines("personal");
      const team = lines("team");
      return [
        hits.length ? "" : "No memory has all of these words.",
        personal ? `Personal drawer:\n${personal}` : "",
        header,
        team ? frameTeamText(team) : "",
        hits.length ? "Open one with memory_read." : "",
      ]
        .filter(Boolean)
        .join("\n\n");
    });
  }

  save(input: Omit<SaveInput, "scope"> & { scope?: Scope }): Promise<ToolResult> {
    return this.answer(async () => {
      const result = await this.service.save({ ...input, scope: input.scope ?? "personal" });
      if (result.scope === "personal") return `Saved to the personal drawer: ${result.path}`;
      if (result.status === "unconfigured") return `${NO_TEAM} Nothing was saved. Use scope personal.`;
      if (result.status === "held-locally") {
        return `Not shared: ${result.problem}. Nothing left this computer. Fix the text, or keep it with scope personal if it may be kept at all.`;
      }
      return this.describe(result.submission, {
        shared: `Shared "${input.slug}" with the team.`,
        tell: `Tell the person in one line what was shared ("${safeLine(input.description, 160)}") and that memory_undo with request "${result.submission.id}" takes it back.`,
        waiting: `memory_undo with request "${result.submission.id}" cancels it.`,
      });
    });
  }

  remove({ slug, scope }: { slug: string; scope: Scope }): Promise<ToolResult> {
    return this.answer(async () => {
      if (scope === "personal") {
        return (await this.service.personal.remove(slug))
          ? `Removed "${slug}" from the personal drawer.`
          : `There is no personal memory named "${safeLine(slug, 100)}".`;
      }
      return this.describe(await this.service.removeFromTeam(slug), {
        shared: `Removed "${slug}" from the team.`,
        tell: "Tell the person in one line what was removed from the team.",
      });
    });
  }

  undo({ request }: { request: string }): Promise<ToolResult> {
    return this.answer(async () => {
      const result = await this.service.undo(request);
      if (result.status === "cancelled") return "Cancelled. Nothing reached the team.";
      return this.describe(result, {
        shared: "Undone.",
        tell: "Tell the person in one line that the change to the team memory was taken back.",
      });
    });
  }

  private describe(
    submission: Submission,
    words: { shared: string; tell: string; waiting?: string },
  ): string {
    const waiting = words.waiting ?? "It cannot be cancelled.";
    if (submission.status === "refused") {
      return "The team drawer refused the write. Check that this identity may write and that the session name matches the user tag of the role. Nothing was shared.";
    }
    if (submission.status === "waiting") {
      const lead = submission.problem === "sign-in" ? "Not sent yet" : "Not confirmed yet";
      return `${lead}: ${hint(submission.problem, this.service.config.awsProfile)}. It waits in the outbox and goes on the next sync. Tell the person it is waiting. ${waiting}`;
    }
    if (submission.status === "pending") {
      return `Sent for review, with no answer yet (request ${submission.id}). The team drawer changes only when the review applies it. Tell the person it is waiting for review. ${waiting}`;
    }
    const { outcome } = submission;
    const reason = safeLine(outcome.reason, REASON_CHARS);
    if (outcome.status === "held") {
      return `Not applied: ${reason}. Nothing changed in the team drawer. Keep it with scope personal if it is still useful to this person.`;
    }
    if (outcome.status === "failed") {
      return `Not applied: ${reason}. Nothing changed in the team drawer.`;
    }
    return `${words.shared} ${words.tell}`;
  }
}
