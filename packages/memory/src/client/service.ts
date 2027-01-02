import { createHash } from "node:crypto";
import { join } from "node:path";
import { isSlug, TEAM_STAMPS, type MemoryType, type Scope } from "../core/contract.js";
import { screen } from "../core/checks.js";
import { metadataText, parseMemory, serializeMemory, setMetadata, type MemoryDocument } from "../core/frontmatter.js";
import { buildIndex, indexEntry, type BuiltIndex } from "../core/memory-index.js";
import { flatten, fold, slugify } from "../core/text.js";
import { FolderStore } from "../team/folder-store.js";
import { Mirror } from "../team/mirror.js";
import { Queue } from "../team/queue.js";
import { awsClients, S3Store } from "../team/s3-store.js";
import type { TeamStore } from "../team/store.js";
import { Team, type Change } from "../team/team.js";
import type { Config } from "./config.js";
import { describeMemory, PersonalDrawer, type StoredMemory } from "./personal.js";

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

export type SaveResult =
  | { scope: "personal"; path: string }
  | { scope: "team"; refused: string }
  | { scope: "team"; change: Change; replaced: boolean };

export interface SearchHit {
  drawer: Scope;
  memory: StoredMemory;
  score: number;
}

export const NO_TEAM = "No team drawer is configured (MEMORY_TEAM_URL).";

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
  for (const stamp of TEAM_STAMPS) document.metadata.delete(stamp);
  setMetadata(document, "type", input.type);
  setMetadata(document, "scope", input.scope);
  setMetadata(document, "topic", topic);
  return document;
}

export function openTeam(config: Config, store?: TeamStore, now: () => number = Date.now): Team | null {
  if (!config.team) return null;
  const drawer =
    store ??
    (config.team.kind === "s3"
      ? new S3Store(config.team.bucket, awsClients(config))
      : new FolderStore(config.team.root, config.author, now));
  const directory = join(
    config.cacheDir,
    createHash("sha256").update(config.team.url).digest("hex").slice(0, 16),
  );
  return new Team(
    drawer,
    new Mirror(directory, drawer, now),
    new Queue(join(directory, "waiting")),
    () => new Date(now()),
  );
}

export class MemoryService {
  readonly personal: PersonalDrawer;

  constructor(
    readonly config: Config,
    readonly team: Team | null = openTeam(config),
  ) {
    this.personal = new PersonalDrawer(config.personalDir);
  }

  private requireTeam(): Team {
    if (!this.team) throw new InputError(NO_TEAM);
    return this.team;
  }

  async teamIndex(): Promise<BuiltIndex> {
    const entries = ((await this.team?.all()) ?? []).flatMap(
      ({ slug, content }) => indexEntry(slug, content) ?? [],
    );
    return buildIndex(entries);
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
    const team = this.requireTeam();
    await team.refresh();
    const existing = await team.read(input.slug);
    const content = serializeMemory(draftMemory(input, existing));
    const screened = screen(input.slug, content);
    if ("problem" in screened) return { scope: "team", refused: screened.problem };
    return { scope: "team", change: await team.save(input.slug, content), replaced: existing !== null };
  }

  removeFromTeam(slug: string): Promise<Change> {
    if (!isSlug(slug)) throw new InputError("slug is not a valid team memory name");
    return this.requireTeam().remove(slug);
  }

  undo(slug: string): Promise<Change> {
    if (!isSlug(slug)) throw new InputError("slug is not a valid team memory name");
    return this.requireTeam().undo(slug);
  }

  async search(query: string, limit: number, drawer?: Scope): Promise<SearchHit[]> {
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
    const personal = drawer === "team" ? [] : await this.personal.all();
    const team =
      drawer === "personal"
        ? []
        : ((await this.team?.all()) ?? []).map(({ slug, content }) => describeMemory(slug, content));
    const hits: SearchHit[] = [
      ...personal.map((memory) => ({ drawer: "personal" as const, memory, score: score(memory) })),
      ...team.map((memory) => ({ drawer: "team" as const, memory, score: score(memory) })),
    ];
    return hits
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || a.memory.name.localeCompare(b.memory.name))
      .slice(0, limit);
  }
}
