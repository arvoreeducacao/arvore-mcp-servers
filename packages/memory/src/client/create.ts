import type { TeamBackend } from "./backend.js";
import type { Config } from "./config.js";
import { FileTeam } from "./file-team.js";
import { awsClients, S3Team } from "./s3-team.js";
import { MemoryService } from "./service.js";

export function createService(config: Config): MemoryService {
  let team: TeamBackend | null = null;
  if (config.team?.kind === "s3") team = new S3Team(config.team, awsClients(config), config.cacheDir);
  if (config.team?.kind === "file") team = new FileTeam(config.team.root, config.team.url, config);
  return new MemoryService(config, team);
}
