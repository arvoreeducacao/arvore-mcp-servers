import type { MemoryRequest, Outcome } from "../core/contract.js";
import type { Problem } from "./errors.js";

export interface Freshness {
  syncedAt: number | null;
  problem: Problem | null;
}

export interface TeamBackend {
  readonly url: string;
  readonly directory: string;
  refresh(force?: boolean): Promise<Freshness>;
  cached(): Promise<Freshness>;
  read(relative: string): Promise<string | null>;
  slugs(): Promise<string[]>;
  send(id: string, request: MemoryRequest): Promise<Outcome | null>;
  outcome(id: string): Promise<Outcome | null>;
}
