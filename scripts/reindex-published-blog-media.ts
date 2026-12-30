import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { publicMedia } from "../src/features/blog-posts/blog-media-index.ts";

assert.deepEqual(
  process.argv.slice(2),
  [],
  "This script accepts no arguments.",
);

try {
  // publicMedia indexes every pending immutable publication before checking this id.
  await publicMedia("upload-00000000-0000-0000-0000-000000000000");
  const [result] = await db.$queryRaw<
    { referenceCount: bigint; media: bigint }[]
  >`
    SELECT COUNT(*) AS referenceCount, COUNT(DISTINCT mediaId) AS media FROM BlogMediaReference
  `;
  console.log(
    JSON.stringify({
      references: Number(result?.referenceCount ?? 0),
      media: Number(result?.media ?? 0),
    }),
  );
} finally {
  await db.$disconnect();
}
