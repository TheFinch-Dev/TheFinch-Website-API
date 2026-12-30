import assert from "node:assert/strict";
import {
  CopyObjectCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { db } from "../src/lib/db.ts";

const apply = process.argv.slice(2).includes("--apply");
assert.ok(
  process.argv.slice(2).length === 0 ||
    (process.argv.slice(2).length === 1 && apply),
  "Use no argument or --apply.",
);

const bucket = process.env.BLOG_S3_BUCKET;
const region = process.env.BLOG_S3_REGION;
assert.ok(bucket && region, "BLOG_S3_BUCKET and BLOG_S3_REGION are required.");

const privateKey = (id: string) => `media/private/blog/${id}/content`;
const publicKey = (id: string) => `media/public/blog/${id}/content`;
const s3 = new S3Client({ region });

try {
  const media = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT ref.mediaId AS id
    FROM BlogMediaReference ref
    JOIN BlogPost p ON p.publishedRevisionId = ref.revisionId
    WHERE p.trashedAt IS NULL
    ORDER BY ref.mediaId
  `;
  let promoted = 0;
  for (const { id } of media) {
    const source = await s3.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: privateKey(id),
        ChecksumMode: "ENABLED",
      }),
    );
    assert.ok(source.ChecksumSHA256, `Missing SHA-256 checksum for ${id}.`);
    if (apply) {
      await s3.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: publicKey(id),
          CopySource: `${bucket}/${privateKey(id)}`,
          ChecksumAlgorithm: "SHA256",
        }),
      );
      const target = await s3.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: publicKey(id),
          ChecksumMode: "ENABLED",
        }),
      );
      assert.equal(
        target.ChecksumSHA256,
        source.ChecksumSHA256,
        `Checksum mismatch for ${id}.`,
      );
      promoted += 1;
    }
  }
  console.log(
    JSON.stringify({
      mode: apply ? "apply" : "dry-run",
      media: media.length,
      promoted,
    }),
  );
} finally {
  await db.$disconnect();
}
