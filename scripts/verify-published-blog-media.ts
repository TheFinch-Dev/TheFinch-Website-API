import assert from "node:assert/strict";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { db } from "../src/lib/db.ts";

assert.deepEqual(
  process.argv.slice(2),
  [],
  "This script accepts no arguments.",
);
const bucket = process.env.BLOG_S3_BUCKET;
const region = process.env.BLOG_S3_REGION;
assert.ok(bucket && region, "BLOG_S3_BUCKET and BLOG_S3_REGION are required.");
const s3 = new S3Client({ region });
const key = (prefix: string, id: string) => `${prefix}/${id}/content`;

try {
  const media = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT ref.mediaId AS id
    FROM BlogMediaReference ref
    JOIN BlogPost p ON p.publishedRevisionId = ref.revisionId
    WHERE p.trashedAt IS NULL
    ORDER BY ref.mediaId
  `;
  for (const { id } of media) {
    const [source, target] = await Promise.all(
      ["media/private/blog", "media/public/blog"].map((prefix) =>
        s3.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: key(prefix, id),
            ChecksumMode: "ENABLED",
          }),
        ),
      ),
    );
    assert.ok(source.ChecksumSHA256, `Private checksum missing for ${id}.`);
    assert.equal(
      target.ChecksumSHA256,
      source.ChecksumSHA256,
      `Public checksum mismatch for ${id}.`,
    );
  }
  console.log(JSON.stringify({ verified: media.length }));
} finally {
  await db.$disconnect();
}
