import { randomUUID } from "node:crypto";
import {
  isRequestId,
  isSlug,
  REVIEWER_METADATA,
  type MemoryRequest,
  type MemoryType,
  type Outcome,
  type Scope,
} from "../core/contract.js";
import { screen } from "../core/checks.js";
import {
  metadataText,
  parseMemory,
  serializeMemory,
  setMetadata,
  type MemoryDocument,
} from "../core/frontmatter.js";
import { fold, flatten, safeLine, slugify } from "../core/text.js";
import type { Freshness, TeamBackend } from "./backend.js";
import { ConfigError, type Config } from "./config.js";
import { classify, type Problem } from "./errors.js";
import { Outbox, type OutboxEntry } from "./outbox.js";
import { describeMemory, PersonalDrawer, type StoredMemory } from "./personal.js";

export interface WaitOptions {
  timeoutMs: number;
  intervalMs: number;
}

export const DEFAULT_WAIT: WaitOptions = { timeoutMs: 25_000, intervalMs: 1_000 };

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

export interface SaveInput {
  slug: string;
  description: string;
  content: string;
  type: MemoryType;
  scope: Scope;
  topic?: string;
}

export type Submission =
  | { status: "done"; id: string; outcome: Outcome }
  | { status: "pending"; id: string }
  | { status: "waiting"; id: string; problem: Problem }
  | { status: "refused"; id: string; problem: Problem };

export type SaveResult =
  | { scope: "personal"; path: string }
  | { scope: "team"; status: "unconfigured" }
  | { scope: "team"; status: "held-locally"; problem: string }
  | { scope: "team"; status: "submitted"; submission: Submission };

export interface SearchHit {
  drawer: Scope;
  memory: StoredMemory;
  score: number;
}

const REASON_CHARS = 240;
const ANSWER_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const neverArrived = (request: MemoryRequest, outcome: Outcome): boolean =>
  request.action === "undo" && outcome.status === "held" && !outcome.slug;

export const reasonOf = (outcome: Outcome): string =>
  safeLine(outcome.reason, REASON_CHARS).replace(/[.\s]+$/, "");

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function draftMemory(input: SaveInput, existing: string | null): MemoryDocument {
  let previous: MemoryDocument | null = null;
  try {
    previous = existing ? parseMemory(existing) : null;
  } catch {
    previous = null;
  }
  const document: MemoryDocument = {
    name: input.slug,
    description: flatten(input.description),
    metadata: new Map(previous?.metadata),
    extra: new Map(previous?.extra),
    body: input.content.replace(/\r\n?/g, "\n").trim(),
  };
  const topic = input.topic
    ? slugify(input.topic, 40)
    : (previous && metadataText(previous, "topic")) || undefined;
  for (const field of REVIEWER_METADATA) document.metadata.delete(field);
  setMetadata(document, "type", input.type);
  setMetadata(document, "scope", input.scope);
  setMetadata(document, "topic", topic);
  return document;
}

export class MemoryService {
  readonly personal: PersonalDrawer;
  readonly outbox: Outbox;

  constructor(
    readonly config: Config,
    readonly team: TeamBackend | null,
    private readonly wait: WaitOptions = DEFAULT_WAIT,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.personal = new PersonalDrawer(config.personalDir);
    this.outbox = new Outbox(config.personalDir);
  }

  async refresh(force = false): Promise<Freshness | null> {
    if (!this.team) return null;
    const freshness = await this.team.refresh(force);
    if (!freshness.problem) await this.flush(0);
    return freshness;
  }

  async flush(timeoutMs: number): Promise<void> {
    const team = this.team;
    if (!team) return;
    for (const entry of await this.outbox.entries(team.url)) {
      const { maybeSent } = entry;
      try {
        let outcome: Outcome | null;
        if (entry.sentAt) {
          outcome = await team.outcome(entry.id);
        } else {
          entry.maybeSent = true;
          await this.outbox.put(entry);
          outcome = await team.send(entry.id, entry.request);
          entry.sentAt = this.now().toISOString();
          await this.outbox.put(entry);
        }
        outcome ??= timeoutMs ? await this.waitFor(entry.id, timeoutMs) : null;
        if (outcome) await this.settle(entry, outcome, true);
        else if (this.now().getTime() - Date.parse(entry.sentAt) > ANSWER_TIMEOUT_MS) {
          await this.outbox.giveBack(entry);
          await this.outbox.notify(
            `A team request got no answer in a day, so it was not applied. It is kept in ${this.outbox.returnedPath(entry.id)}.`,
          );
        }
      } catch (error) {
        const problem = classify(error);
        if (!entry.sentAt && problem === "sign-in") await this.outbox.put({ ...entry, maybeSent });
        if (entry.sentAt || problem !== "denied") return;
        await this.outbox.giveBack(entry);
        await this.outbox.notify(
          `A team memory that was waiting could not be sent because the team drawer refused it. It is kept in ${this.outbox.returnedPath(entry.id)}.`,
        );
      }
    }
  }

  private async waitFor(id: string, timeoutMs: number): Promise<Outcome | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const outcome = await this.team?.outcome(id).catch(() => null);
      if (outcome) return outcome;
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await sleep(Math.min(this.wait.intervalMs, left));
    }
  }

  private async settle(entry: OutboxEntry, outcome: Outcome, late: boolean): Promise<void> {
    const nothingToUndo = neverArrived(entry.request, outcome);
    const rejected = !nothingToUndo && (outcome.status === "held" || outcome.status === "failed");
    if (late && rejected) await this.outbox.giveBack({ ...entry, outcome });
    else await this.outbox.remove(entry.id);
    if (entry.request.action === "undo" && outcome.status === "undone") {
      await this.outbox.remove(entry.request.request);
    }
    if (!rejected && !nothingToUndo) await this.team?.refresh(true);
    if (!late) return;
    if (nothingToUndo) {
      await this.outbox.notify("Your earlier undo is done: that save never reached the team.");
      return;
    }
    const subject = outcome.slug ? `the team memory "${outcome.slug}"` : "a team request";
    const notice = rejected
      ? `Your earlier request about ${subject} was not applied: ${reasonOf(outcome)}. It is kept in ${this.outbox.returnedPath(entry.id)}.`
      : `Your earlier request about ${subject} was applied: ${outcome.status}. Request id ${entry.id}.`;
    await this.outbox.notify(notice);
  }

  async submit(request: MemoryRequest): Promise<Submission> {
    const team = this.team;
    if (!team) throw new InputError("no team drawer is configured (MEMORY_TEAM_URL)");
    const id = randomUUID();
    const entry: OutboxEntry = {
      id,
      team: team.url,
      request,
      queuedAt: this.now().toISOString(),
      sentAt: null,
      maybeSent: true,
    };
    await this.outbox.put(entry);
    let outcome: Outcome | null;
    try {
      outcome = await team.send(id, request);
    } catch (error) {
      if (error instanceof ConfigError) {
        await this.outbox.remove(id);
        throw error;
      }
      const problem = classify(error);
      if (problem === "sign-in") await this.outbox.put({ ...entry, maybeSent: false });
      if (problem !== "denied") return { status: "waiting", id, problem };
      await this.outbox.remove(id);
      return { status: "refused", id, problem };
    }
    entry.sentAt = this.now().toISOString();
    if (!outcome) {
      await this.outbox.put(entry);
      outcome = await this.waitFor(id, this.wait.timeoutMs);
    }
    if (!outcome) return { status: "pending", id };
    await this.settle(entry, outcome, false);
    return { status: "done", id, outcome };
  }

  async save(input: SaveInput): Promise<SaveResult> {
    if (!isSlug(input.slug)) {
      throw new InputError("slug must be 2 to 80 lowercase letters, digits or dashes, and not 'memory'");
    }
    if (!flatten(input.description)) throw new InputError("description is required");
    if (input.content.trimStart().startsWith("---\n")) {
      throw new InputError("content is the body only, without front matter");
    }
    if (input.scope === "personal") {
      const document = draftMemory(input, await this.personal.read(input.slug));
      return { scope: "personal", path: await this.personal.save(input.slug, document) };
    }
    if (!this.team) return { scope: "team", status: "unconfigured" };
    const content = serializeMemory(draftMemory(input, await this.team.read(`${input.slug}.md`)));
    const screened = screen(input.slug, content);
    if ("problem" in screened) {
      return { scope: "team", status: "held-locally", problem: screened.problem };
    }
    const submission = await this.submit({ version: 1, action: "save", slug: input.slug, content });
    return { scope: "team", status: "submitted", submission };
  }

  async removeFromTeam(slug: string): Promise<Submission> {
    if (!isSlug(slug)) throw new InputError("slug is not a valid team memory name");
    return this.submit({ version: 1, action: "remove", slug });
  }

  async undo(request: string): Promise<Submission | { status: "cancelled"; id: string }> {
    if (!isRequestId(request)) throw new InputError("request must be the id of a team save");
    const queued = await this.outbox.get(request);
    if (queued?.maybeSent && queued.request.action !== "save") {
      throw new InputError("only a team save can be taken back, and that request may be under way already");
    }
    if (queued && !queued.sentAt && queued.team === this.team?.url) {
      await this.outbox.remove(request);
      if (!queued.maybeSent) return { status: "cancelled", id: request };
    }
    const undo: MemoryRequest = { version: 1, action: "undo", request };
    const submission = await this.submit(undo);
    const arrived = submission.status !== "done" || !neverArrived(undo, submission.outcome);
    return arrived || !queued ? submission : { status: "cancelled", id: request };
  }

  async teamMemories(): Promise<StoredMemory[]> {
    if (!this.team) return [];
    const memories: StoredMemory[] = [];
    for (const slug of await this.team.slugs()) {
      const raw = await this.team.read(`${slug}.md`);
      if (raw !== null) memories.push(describeMemory(slug, raw));
    }
    return memories;
  }

  async search(query: string, limit: number): Promise<SearchHit[]> {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const score = (memory: StoredMemory): number => {
      const fields = [fold(memory.name), fold(memory.description), fold(memory.body)];
      let total = 0;
      for (const word of words) {
        const weight = [4, 2, 1].reduce(
          (sum, value, index) => sum + (fields[index].includes(word) ? value : 0),
          0,
        );
        if (!weight) return 0;
        total += weight;
      }
      return total;
    };
    const hits: SearchHit[] = [
      ...(await this.personal.all()).map((memory) => ({ drawer: "personal" as const, memory, score: score(memory) })),
      ...(await this.teamMemories()).map((memory) => ({ drawer: "team" as const, memory, score: score(memory) })),
    ];
    return hits
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || a.memory.name.localeCompare(b.memory.name))
      .slice(0, limit);
  }
}
