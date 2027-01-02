import type { Freshness } from "../team/mirror.js";
import { hint } from "./errors.js";

export function age(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const [value, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 2880
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1440), "day"];
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

export function describeFreshness(
  { syncedAt, problem }: Freshness,
  profile?: string,
  now: number = Date.now(),
): string {
  const copied = syncedAt ? `copy synced ${age(now - syncedAt)} ago` : "no local copy yet";
  return problem
    ? `Team drawer, ${copied}. Could not sync: ${hint(problem, profile)}.`
    : `Team drawer, ${copied}.`;
}
