import { S3Client } from "@aws-sdk/client-s3";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { ReviewFailure } from "../core/review.js";
import { createHandler, type S3Event } from "./handler.js";
import { createJudge } from "./judge.js";
import { createS3Store } from "./s3-store.js";

const KEY_LIFETIME_MS = 5 * 60_000;

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new ReviewFailure(`missing-setting-${name}`);
  return value;
}

function secretReader(secretId: string): () => Promise<string> {
  const secrets = new SecretsManagerClient({});
  let cached: { value: string; until: number } | undefined;
  return async () => {
    if (cached && cached.until > Date.now()) return cached.value;
    try {
      const secret = await secrets.send(new GetSecretValueCommand({ SecretId: secretId }));
      cached = { value: secret.SecretString ?? "", until: Date.now() + KEY_LIFETIME_MS };
    } catch (error) {
      throw new ReviewFailure(`ai-key-${error instanceof Error ? error.name : "unreadable"}`);
    }
    return cached.value;
  };
}

function build(): (event: S3Event) => Promise<void> {
  const bucket = setting("MEMORY_BUCKET");
  return createHandler({
    bucket,
    store: createS3Store(new S3Client({}), bucket),
    judge: createJudge({
      endpoint: setting("AI_ENDPOINT_URL"),
      model: setting("AI_MODEL"),
      apiKey: secretReader(setting("AI_KEY_SECRET_ID")),
    }),
    now: () => new Date(),
    log: (entry) => console.log(JSON.stringify(entry)),
  });
}

let built: ((event: S3Event) => Promise<void>) | undefined;

export const handler = async (event: S3Event): Promise<void> => {
  built ??= build();
  await built(event);
};
