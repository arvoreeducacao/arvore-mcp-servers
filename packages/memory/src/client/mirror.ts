import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Freshness } from "./backend.js";
import { classify, type Problem } from "./errors.js";
import { readText, removeFile, writeAtomic } from "./files.js";

const RELATIVE = /^(?:MEMORY\.md|[a-z0-9][a-z0-9-]{1,79}\.md|topics\/[a-z0-9][a-z0-9-]{0,39}\.md)$/;
const MAX_BYTES = 1024 * 1024;
export const REFRESH_INTERVAL_MS = 60_000;

export interface RemoteFile {
  relative: string;
  etag: string;
  size: number;
}

export interface MirrorSource {
  list(): Promise<RemoteFile[]>;
  get(relative: string): Promise<string | null>;
}

interface State {
  etags: Record<string, string>;
  syncedAt: number | null;
  attemptedAt: number;
  problem: Problem | null;
}

const EMPTY: State = { etags: {}, syncedAt: null, attemptedAt: 0, problem: null };

export class Mirror {
  constructor(
    private readonly directory: string,
    private readonly source: MirrorSource,
    private readonly now: () => number = Date.now,
  ) {}

  private pathOf(relative: string): string {
    return join(this.directory, "team", ...relative.split("/"));
  }

  private async state(): Promise<State> {
    const raw = await readText(join(this.directory, "state.json"));
    if (!raw) return { ...EMPTY, etags: {} };
    try {
      return { ...EMPTY, ...(JSON.parse(raw) as Partial<State>) };
    } catch {
      return { ...EMPTY, etags: {} };
    }
  }

  private async keep(state: State): Promise<void> {
    await writeAtomic(join(this.directory, "state.json"), JSON.stringify(state));
  }

  async status(): Promise<Freshness & { attemptedAt: number }> {
    const { syncedAt, problem, attemptedAt } = await this.state();
    return { syncedAt, problem, attemptedAt };
  }

  async refresh(force = false): Promise<Freshness> {
    const state = await this.state();
    if (!force && this.now() - state.attemptedAt < REFRESH_INTERVAL_MS) {
      return { syncedAt: state.syncedAt, problem: state.problem };
    }
    state.attemptedAt = this.now();
    await this.keep(state);
    try {
      const remote = (await this.source.list()).filter(
        (file) => RELATIVE.test(file.relative) && file.size <= MAX_BYTES,
      );
      for (const { relative, etag } of remote) {
        const present = await stat(this.pathOf(relative)).then(
          () => true,
          () => false,
        );
        if (present && state.etags[relative] === etag) continue;
        const content = await this.source.get(relative);
        if (content === null) continue;
        await writeAtomic(this.pathOf(relative), content);
        state.etags[relative] = etag;
      }
      const listed = new Set(remote.map((file) => file.relative));
      for (const relative of Object.keys(state.etags)) {
        if (listed.has(relative)) continue;
        if (RELATIVE.test(relative)) await removeFile(this.pathOf(relative));
        delete state.etags[relative];
      }
      state.syncedAt = this.now();
      state.problem = null;
    } catch (error) {
      state.problem = classify(error);
    }
    await this.keep(state);
    return { syncedAt: state.syncedAt, problem: state.problem };
  }

  async read(relative: string): Promise<string | null> {
    return RELATIVE.test(relative) ? readText(this.pathOf(relative)) : null;
  }

  async names(): Promise<string[]> {
    return Object.keys((await this.state()).etags)
      .filter((relative) => RELATIVE.test(relative))
      .sort();
  }
}
