import { TEAM_STAMPS } from "../core/contract.js";
import { metadataText, parseMemory, serializeMemory, setMetadata, type MemoryDocument } from "../core/frontmatter.js";
import { ConfigError } from "../client/config.js";
import { classify, type Problem } from "../client/errors.js";
import type { Freshness, Mirror } from "./mirror.js";
import type { Queue, QueuedSave } from "./queue.js";
import { ChangedError, type TeamStore } from "./store.js";

export type Change =
  | { status: "done" }
  | { status: "nothing" }
  | { status: "changed" }
  | { status: "cancelled" }
  | { status: "other-author"; author: string }
  | { status: "queued"; problem: Problem }
  | { status: "failed"; problem: Problem };

function documentOf(content: string | undefined): MemoryDocument | null {
  try {
    return content === undefined ? null : parseMemory(content);
  } catch {
    return null;
  }
}

const stampOf = (content: string | undefined, key: string): string | undefined => {
  const document = documentOf(content);
  return document ? metadataText(document, key) : undefined;
};

function stamped(content: string, current: string | undefined, author: string, at: string): string {
  const document = parseMemory(content);
  for (const stamp of TEAM_STAMPS) document.metadata.delete(stamp);
  setMetadata(document, "scope", "team");
  setMetadata(document, "author", stampOf(current, "author") ?? author);
  setMetadata(document, "updated_by", author);
  setMetadata(document, "updated_at", at);
  return serializeMemory(document);
}

export class Team {
  private readonly notices: string[] = [];

  constructor(
    private readonly store: TeamStore,
    private readonly mirror: Mirror,
    private readonly queue: Queue,
    private readonly now: () => Date = () => new Date(),
  ) {}

  freshness(): Promise<Freshness> {
    return this.mirror.freshness();
  }

  async refresh(force = false): Promise<Freshness> {
    const freshness = await this.mirror.refresh(force);
    if (!freshness.problem) await this.flush();
    return freshness;
  }

  read(slug: string): Promise<string | null> {
    return this.mirror.read(slug);
  }

  async all(): Promise<Array<{ slug: string; content: string }>> {
    const slugs = await this.mirror.slugs();
    const contents = await Promise.all(slugs.map((slug) => this.mirror.read(slug)));
    return slugs.flatMap((slug, index) => {
      const content = contents[index];
      return content === null ? [] : [{ slug, content }];
    });
  }

  takeNotices(): string[] {
    return this.notices.splice(0);
  }

  private async attempt(work: () => Promise<Change>): Promise<Change> {
    try {
      const change = await work();
      if (change.status === "done" || change.status === "changed") await this.mirror.refresh(true);
      return change;
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      return { status: "failed", problem: classify(error) };
    }
  }

  private async apply({ slug, content, expected, at }: QueuedSave): Promise<Change> {
    const author = await this.store.author();
    const current = await this.store.read(slug);
    const next = stamped(content, current?.content, author, at);
    if (current?.content === next) return { status: "done" };
    if ((current?.tag ?? null) !== expected) return { status: "changed" };
    try {
      await this.store.write(slug, next, expected);
    } catch (error) {
      if (error instanceof ChangedError) return { status: "changed" };
      throw error;
    }
    return { status: "done" };
  }

  async save(slug: string, content: string): Promise<Change> {
    const save = { slug, content, expected: await this.mirror.tag(slug), at: this.now().toISOString() };
    const change = await this.attempt(() => this.apply(save));
    if (change.status !== "failed" || change.problem === "denied") {
      await this.queue.take(slug);
      return change;
    }
    await this.queue.put(save);
    return { status: "queued", problem: change.problem };
  }

  private async flush(): Promise<void> {
    for (const save of await this.queue.all()) {
      const change = await this.attempt(() => this.apply(save));
      if (change.status === "failed" && change.problem !== "denied") break;
      if (change.status === "done") {
        await this.queue.take(save.slug);
        this.notices.push(`The team memory "${save.slug}" that was waiting is now shared.`);
        continue;
      }
      const path = await this.queue.giveBack(save);
      const why = change.status === "changed" ? "someone changed it first" : "the team drawer refused it";
      this.notices.push(`The team memory "${save.slug}" that was waiting was not shared, because ${why}. It is kept in ${path}.`);
    }
  }

  remove(slug: string): Promise<Change> {
    return this.attempt(async () => {
      if (!(await this.store.read(slug))) return { status: "nothing" };
      await this.store.remove(slug);
      return { status: "done" };
    });
  }

  async undo(slug: string): Promise<Change> {
    if (await this.queue.take(slug)) return { status: "cancelled" };
    return this.attempt(async () => {
      const current = await this.store.read(slug);
      const author = stampOf(current?.content, "updated_by");
      if (current && author !== (await this.store.author())) {
        return { status: "other-author", author: author ?? "someone else" };
      }
      const previous = await this.store.previous(slug);
      if (previous === null && !current) return { status: "nothing" };
      if (previous === null) await this.store.remove(slug);
      else await this.store.write(slug, previous, current?.tag ?? null);
      return { status: "done" };
    });
  }
}
