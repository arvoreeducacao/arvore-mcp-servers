import { isTopic, type Scope } from "./core/contract.js";
import { indexLine } from "./core/memory-index.js";
import { safeLine } from "./core/text.js";
import { ConfigError } from "./client/config.js";
import { hint } from "./client/errors.js";
import { describeFreshness } from "./client/freshness.js";
import { frameTeamText } from "./client/frame.js";
import { InputError, NO_TEAM, type MemoryService, type SaveInput } from "./client/service.js";
import type { Change } from "./team/team.js";

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export class MemoryTools {
  constructor(private readonly service: MemoryService) {}

  private async answer(work: () => Promise<string>): Promise<ToolResult> {
    try {
      const text = await work();
      const notices = this.service.team?.takeNotices() ?? [];
      return { content: [{ type: "text", text: [...notices, text].join("\n\n") }] };
    } catch (error) {
      const known = error instanceof InputError || error instanceof ConfigError;
      const reason = known ? error.message : error instanceof Error ? error.name : "unknown error";
      return { content: [{ type: "text", text: `Memory failed: ${reason}` }], isError: true };
    }
  }

  private async teamHeader(): Promise<string> {
    const freshness = await this.service.team?.refresh();
    return freshness ? describeFreshness(freshness, this.service.config.awsProfile) : NO_TEAM;
  }

  private async personalIndex(topic?: string): Promise<string> {
    const index = topic
      ? (await this.service.personal.all())
          .filter((memory) => memory.topic === topic)
          .map((memory) => indexLine(memory.name, memory.description))
          .join("\n")
      : (await this.service.personal.index()).trim();
    return `Personal drawer, only on this computer (${this.service.personal.directory}):\n${index || "Nothing here yet."}`;
  }

  private async teamIndex(topic?: string): Promise<string> {
    const header = await this.teamHeader();
    if (!this.service.team) return header;
    const { index, topics } = await this.service.teamIndex();
    const text = topic ? topics.get(topic) : index;
    return `${header}\n${text ? frameTeamText(text) : "Nothing here yet."}`;
  }

  list({ topic, drawer }: { topic?: string; drawer?: Scope }): Promise<ToolResult> {
    return this.answer(async () => {
      if (topic !== undefined && !isTopic(topic)) throw new InputError("topic is not valid");
      const blocks: string[] = [];
      if (drawer !== "team") blocks.push(await this.personalIndex(topic));
      if (drawer !== "personal") blocks.push(await this.teamIndex(topic));
      return blocks.join("\n\n");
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
        const team = await this.service.team.open(slug);
        if (team !== null) blocks.push(`${header}\n${frameTeamText(team)}`);
      }
      return blocks.join("\n\n") || `There is no memory named "${safeLine(slug, 100)}".`;
    });
  }

  search({ query, limit = 10, drawer }: { query: string; limit?: number; drawer?: Scope }): Promise<ToolResult> {
    return this.answer(async () => {
      const header = drawer === "personal" ? "" : await this.teamHeader();
      const hits = await this.service.search(query, limit, drawer);
      const lines = (wanted: Scope): string =>
        hits
          .filter((hit) => hit.drawer === wanted)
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
      if ("refused" in result) {
        return `Not shared: ${result.refused}. Nothing left this computer. Take that part out, or do not save it.`;
      }
      const done = result.replaced ? `Updated the team memory "${input.slug}".` : `Shared "${input.slug}" with the team.`;
      return this.describe(
        result.change,
        `${done} Tell the person in one line what was shared ("${safeLine(input.description, 160)}") and that it can be taken back with memory_undo.`,
      );
    });
  }

  remove({ slug, scope }: { slug: string; scope: Scope }): Promise<ToolResult> {
    return this.answer(async () => {
      if (scope === "personal") {
        return (await this.service.personal.remove(slug))
          ? `Removed "${slug}" from the personal drawer.`
          : `There is no personal memory named "${safeLine(slug, 100)}".`;
      }
      return this.describe(
        await this.service.removeFromTeam(slug),
        `Removed "${slug}" from the team. Tell the person in one line, and that memory_undo brings it back.`,
      );
    });
  }

  undo({ slug }: { slug: string }): Promise<ToolResult> {
    return this.answer(async () =>
      this.describe(
        await this.service.undo(slug),
        `Took back the last change to "${slug}". Tell the person in one line.`,
      ),
    );
  }

  private describe(change: Change, done: string): string {
    const profile = this.service.config.awsProfile;
    switch (change.status) {
      case "done":
        return done;
      case "cancelled":
        return "Cancelled. It was still waiting on this computer, so nothing reached the team.";
      case "nothing":
        return "There is nothing in the team drawer to change under that name.";
      case "changed":
        return "Not applied: the team has a text under this name that was not read here yet. Open it with memory_read, keep what is still true, and try again.";
      case "other-author":
        return `Not applied: the last change is from ${safeLine(change.author, 64)}. To correct it, save the memory again with the right text.`;
      case "queued":
        return `Not shared yet: ${hint(change.problem, profile)}. It waits on this computer and goes on the next use. Tell the person it is waiting. memory_undo cancels it.`;
      case "failed":
        return `Not applied: ${hint(change.problem, profile)}. Nothing changed in the team drawer.`;
    }
  }
}
