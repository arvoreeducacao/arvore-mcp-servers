import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import type { ListedObject, ReviewStore, StoredObject } from "../core/review.js";
import { isMissingObject } from "../core/s3-objects.js";

export function createS3Store(client: S3Client, bucket: string): ReviewStore {
  async function get(key: string, version?: string): Promise<StoredObject | null> {
    try {
      const object = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: version }),
      );
      return {
        content: (await object.Body?.transformToString("utf-8")) ?? "",
        version: object.VersionId ?? null,
        metadata: object.Metadata ?? {},
      };
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  }

  return {
    read: (key) => get(key),
    readVersion: async (key, version) => (await get(key, version))?.content ?? null,
    async write(key, content, metadata) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: content,
          Metadata: metadata,
          ContentType: key.endsWith(".md") ? "text/markdown; charset=utf-8" : "application/json",
        }),
      );
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
    async list(prefix) {
      const objects: ListedObject[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
        );
        for (const object of page.Contents ?? []) {
          if (object.Key) objects.push({ key: object.Key, tag: object.ETag ?? "" });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return objects;
    },
  };
}
