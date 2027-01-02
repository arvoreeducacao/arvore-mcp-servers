import { stat } from "node:fs/promises";
import { join } from "node:path";
import { isSlug } from "../core/contract.js";
import { classify, type Problem } from "../client/errors.js";
import { readText, removeFile, writeAtomic } from "../client/files.js";
import type { StoredFile, TeamStore } from "./store.js";
import { oneAtATime } from "./turns.js";

const MAX_BYTES = 1024 * 1024;
const READS_AT_ONCE = 16;
export const REFRESH_INTERVAL_MS = 60_000;

export interface Freshness {
  syncedAt: number | null;
  problem: Problem | null;
}

interface State extends Freshness {
  tags: Record<string, string>;
  attemptedAt: number;
}

const empty = (): State => ({ tags: {}, syncedAt: null, attemptedAt: 0, problem: null });

export class Mirror {
  private readonly alone = oneAtATime();

  constructor(
    private readonly directory: string,
    private readonly store: TeamStore,
    private readonly now: () => number = Date.now,
  ) {}

  private get statePath(): string {
    return join(this.directory, "state.json");
  }

  private pathOf(slug: string): string {
    return join(this.directory, "memories", `${slug}.md`);
  }

  private async state(): Promise<State> {
    const raw = await readText(this.statePath);
    try {
      return { ...empty(), ...(JSON.parse(raw ?? "{}") as Partial<State>) };
    } catch {
      return empty();
    }
  }

  private async keep(state: State): Promise<void> {
    await writeAtomic(this.statePath, JSON.stringify(state));
  }

  async freshness(): Promise<Freshness> {
    const { syncedAt, problem } = await this.state();
    return { syncedAt, problem };
  }

  refresh(force = false): Promise<Freshness> {
    return this.alone(() => this.sync(force));
  }

  private async sync(force: boolean): Promise<Freshness> {
    const state = await this.state();
    if (!force && this.now() - state.attemptedAt < REFRESH_INTERVAL_MS) {
      return { syncedAt: state.syncedAt, problem: state.problem };
    }
    state.attemptedAt = this.now();
    try {
      const listed = (await this.store.list()).filter((file) => file.size <= MAX_BYTES);
      for (let start = 0; start < listed.length; start += READS_AT_ONCE) {
        await Promise.all(
          listed.slice(start, start + READS_AT_ONCE).map(async ({ slug, tag }) => {
            const present = await stat(this.pathOf(slug)).catch(() => null);
            if (present && state.tags[slug] === tag) return;
            const stored = await this.store.read(slug);
            if (!stored) return;
            await writeAtomic(this.pathOf(slug), stored.content);
            state.tags[slug] = stored.tag;
          }),
        );
      }
      const current = new Set(listed.map((file) => file.slug));
      for (const slug of Object.keys(state.tags)) {
        if (current.has(slug)) continue;
        if (isSlug(slug)) await removeFile(this.pathOf(slug));
        delete state.tags[slug];
      }
      state.syncedAt = this.now();
      state.problem = null;
    } catch (error) {
      state.problem = classify(error);
    }
    await this.keep(state);
    return { syncedAt: state.syncedAt, problem: state.problem };
  }

  async read(slug: string): Promise<StoredFile | null> {
    const tag = isSlug(slug) ? (await this.state()).tags[slug] : undefined;
    const content = tag === undefined ? null : await readText(this.pathOf(slug));
    return tag === undefined || content === null ? null : { content, tag };
  }

  async slugs(): Promise<string[]> {
    return Object.keys((await this.state()).tags).filter(isSlug).sort();
  }
}
