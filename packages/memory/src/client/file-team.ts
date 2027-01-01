import { userInfo } from "node:os";
import { join } from "node:path";
import { isAuthor, isSlug, type MemoryRequest, type Outcome } from "../core/contract.js";
import { readOutcome, review } from "../core/review.js";
import { slugify } from "../core/text.js";
import type { Freshness, TeamBackend } from "./backend.js";
import { ConfigError, type Config } from "./config.js";
import { FsStore, reachable } from "./fs-store.js";

export function localAuthor(configured?: string): string {
  if (configured) {
    if (!isAuthor(configured)) throw new ConfigError("MEMORY_AUTHOR has characters that are not allowed");
    return configured;
  }
  const name = userInfo().username;
  return isAuthor(name) ? name : slugify(name, 64) || "unknown";
}

export class FileTeam implements TeamBackend {
  private readonly store: FsStore;
  private readonly author: string;
  readonly directory: string;

  constructor(
    private readonly root: string,
    readonly url: string,
    config: Config,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.store = new FsStore(root);
    this.directory = join(root, "team");
    this.author = localAuthor(config.author);
  }

  async cached(): Promise<Freshness> {
    return (await reachable(this.root))
      ? { syncedAt: this.now().getTime(), problem: null }
      : { syncedAt: null, problem: "unreachable" };
  }

  refresh(): Promise<Freshness> {
    return this.cached();
  }

  async read(relative: string): Promise<string | null> {
    if (!(await reachable(this.root))) return null;
    try {
      return (await this.store.read(`team/${relative}`))?.content ?? null;
    } catch {
      return null;
    }
  }

  async slugs(): Promise<string[]> {
    if (!(await reachable(this.root))) return [];
    return (await this.store.list("team/"))
      .map(({ key }) => key.slice("team/".length, -3))
      .filter(isSlug);
  }

  send(id: string, request: MemoryRequest): Promise<Outcome> {
    return this.store.locked(async () => {
      const done = await readOutcome(this.store, this.author, id);
      if (done) return done;
      return review({
        store: this.store,
        author: this.author,
        id,
        request,
        judge: null,
        now: this.now,
        retry: false,
      });
    });
  }

  async outcome(id: string): Promise<Outcome | null> {
    if (!(await reachable(this.root))) return null;
    return readOutcome(this.store, this.author, id);
  }
}
