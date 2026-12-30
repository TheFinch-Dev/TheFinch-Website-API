import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import {
  mediaStorage,
  publicMediaUrl,
  s3MediaStorage,
  withLegacyLocalMedia,
} from "../src/features/blog-posts/blog-media-storage.ts";

test("S3 media storage preserves bytes, lists metadata and cleans up failed writes", async () => {
  const objects = new Map<string, Buffer>();
  let failMetadata = false;
  const client = {
    async send(
      command:
        | PutObjectCommand
        | GetObjectCommand
        | HeadObjectCommand
        | ListObjectsV2Command
        | DeleteObjectCommand,
    ) {
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key!;
        if (failMetadata && key.endsWith("/metadata.json"))
          throw new Error("metadata failed");
        objects.set(
          key,
          Buffer.from(command.input.Body as string | Uint8Array),
        );
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const value = objects.get(command.input.Key!);
        if (!value) {
          const error = new Error("missing");
          error.name = "NoSuchKey";
          throw error;
        }
        return { Body: { transformToByteArray: async () => value } };
      }
      if (command instanceof HeadObjectCommand) {
        const value = objects.get(command.input.Key!);
        if (!value) { const error = new Error("missing"); error.name = "NotFound"; throw error; }
        return { ContentLength: value.length };
      }
      if (command instanceof CopyObjectCommand) {
        const source = command.input.CopySource!.replace(/^[^/]+\//, "");
        const value = objects.get(source);
        if (!value) {
          const error = new Error("missing");
          error.name = "NoSuchKey";
          throw error;
        }
        objects.set(command.input.Key!, value);
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        objects.delete(command.input.Key!);
        return {};
      }
      return {
        Contents: [...objects.keys()]
          .filter((key) => key.startsWith(command.input.Prefix!))
          .map((Key) => ({ Key })),
        IsTruncated: false,
      };
    },
  } as unknown as S3Client;
  const storage = s3MediaStorage(client, "private-test");
  const original = Buffer.from([0, 1, 2, 255, 17]);
  await storage.write(
    "upload-one",
    original,
    "image/png",
    '{"id":"upload-one"}',
  );
  assert.deepEqual(await storage.list(), ["upload-one"]);
  assert.deepEqual(await storage.content("upload-one"), original);
  assert.equal(
    (await storage.metadata("upload-one")).toString(),
    '{"id":"upload-one","storageKey":"media/private/blog/upload-one/content"}',
  );
  await storage.publish("upload-one");
  assert.deepEqual(
    objects.get("media/public/blog/upload-one/content"),
    original,
  );
  failMetadata = true;
  await assert.rejects(
    storage.write("upload-two", original, "image/png", "{}"),
    /metadata failed/,
  );
  assert.equal(objects.has("media/private/blog/upload-two/content"), false);
  await assert.rejects(
    storage.content("missing"),
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
});

test("development S3 keys keep original filenames under category and year folders", async () => {
  const objects = new Map<string, Buffer>();
  const client = {
    async send(command: PutObjectCommand | GetObjectCommand | ListObjectsV2Command | HeadObjectCommand | DeleteObjectCommand) {
      if (command instanceof HeadObjectCommand) {
        const value = objects.get(command.input.Key!);
        if (!value) { const error = new Error("missing"); error.name = "NotFound"; throw error; }
        return { ContentLength: value.length };
      }
      if (command instanceof PutObjectCommand) { objects.set(command.input.Key!, Buffer.from(command.input.Body as string | Uint8Array)); return {}; }
      if (command instanceof GetObjectCommand) {
        const value = objects.get(command.input.Key!);
        if (!value) { const error = new Error("missing"); error.name = "NoSuchKey"; throw error; }
        return { Body: { transformToByteArray: async () => value } };
      }
      if (command instanceof DeleteObjectCommand) { objects.delete(command.input.Key!); return {}; }
      return { Contents: [...objects.keys()].filter(key => key.startsWith(command.input.Prefix!)).map(Key => ({ Key })), IsTruncated: false };
    },
  } as unknown as S3Client;
  const storage = s3MediaStorage(client, "development", "dev/");
  const bytes = Buffer.from("image-bytes");
  await storage.write("upload-one", bytes, "image/jpeg", JSON.stringify({ id: "upload-one", folder: "blog", label: "fallback.jpeg", createdAt: "2026-12-01T00:00:00.000Z", source: { system: "wordpress", path: "2025/04/Original Image.jpeg" } }));
  const metadata = JSON.parse((await storage.metadata("upload-one")).toString("utf8"));
  assert.equal(metadata.storageKey, "dev/media/private/blogs/2025/04/Original Image.jpeg");
  assert.deepEqual(await storage.content("upload-one"), bytes);
});

test("S3 configuration fails closed when bucket or region is missing", () => {
  const before = {
    backend: process.env.BLOG_MEDIA_BACKEND,
    bucket: process.env.BLOG_S3_BUCKET,
    region: process.env.BLOG_S3_REGION,
  };
  try {
    process.env.BLOG_MEDIA_BACKEND = "s3";
    delete process.env.BLOG_S3_BUCKET;
    delete process.env.BLOG_S3_REGION;
    assert.throws(() => mediaStorage(), /bucket and region/);
  } finally {
    for (const [key, value] of Object.entries({
      BLOG_MEDIA_BACKEND: before.backend,
      BLOG_S3_BUCKET: before.bucket,
      BLOG_S3_REGION: before.region,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("public media URLs use only an HTTPS custom media origin", () => {
  const before = process.env.MEDIA_PUBLIC_BASE_URL;
  try {
    process.env.MEDIA_PUBLIC_BASE_URL = "https://media.thefinchdesign.com";
    assert.equal(
      publicMediaUrl("upload-one"),
      "https://media.thefinchdesign.com/media/public/blog/upload-one/content",
    );
    process.env.MEDIA_PUBLIC_BASE_URL = "http://d2iebibwpgv059.cloudfront.net";
    assert.throws(() => publicMediaUrl("upload-one"), /HTTPS origin/);
  } finally {
    if (before === undefined) delete process.env.MEDIA_PUBLIC_BASE_URL;
    else process.env.MEDIA_PUBLIC_BASE_URL = before;
  }
});

test("S3 mode keeps existing local uploads readable without hiding S3 failures", async () => {
  const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
  const fail = Object.assign(new Error("denied"), { code: "AccessDenied" });
  let forbidden = false;
  let writes = 0;
  const primary = {
    list: async () => ["new"],
    metadata: async () => {
      throw forbidden ? fail : missing;
    },
    content: async () => {
      throw missing;
    },
    write: async () => {
      writes++;
    },
  };
  const legacy = {
    list: async () => ["old", "new"],
    metadata: async () => Buffer.from("metadata"),
    content: async () => Buffer.from("original"),
    write: async () => {
      throw Error("must not write locally");
    },
  };
  const storage = withLegacyLocalMedia(primary, legacy);
  assert.deepEqual(await storage.list(), ["new", "old"]);
  assert.equal((await storage.content("old")).toString(), "original");
  assert.equal((await storage.metadata("old")).toString(), "metadata");
  await storage.write("new", Buffer.from("x"), "image/png", "{}");
  assert.equal(writes, 1);
  forbidden = true;
  await assert.rejects(storage.metadata("old"), /denied/);
});

test("S3 listing follows every page beyond 1000 media entries", async () => {
  const client = {
    async send(command: ListObjectsV2Command) {
      assert.ok(command instanceof ListObjectsV2Command);
      return command.input.ContinuationToken
        ? {
            Contents: [{ Key: "blog-uploads/metadata/last.json" }],
            IsTruncated: false,
          }
        : {
            Contents: Array.from({ length: 1000 }, (_, i) => ({
              Key: "blog-uploads/metadata/item-" + i + ".json",
            })),
            IsTruncated: true,
            NextContinuationToken: "page-2",
          };
    },
  } as unknown as S3Client;
  const items = await s3MediaStorage(client, "private-test").list();
  assert.equal(items.length, 1001);
  assert.equal(items.at(-1), "last");
});
