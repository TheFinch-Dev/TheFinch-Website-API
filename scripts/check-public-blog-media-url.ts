import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";

assert.deepEqual(
  process.argv.slice(2),
  [],
  "This script accepts no arguments.",
);
const base = process.env.MEDIA_PUBLIC_BASE_URL;
assert.ok(base, "MEDIA_PUBLIC_BASE_URL is required.");
const origin = new URL(base);
assert.equal(
  origin.protocol,
  "https:",
  "MEDIA_PUBLIC_BASE_URL must use HTTPS.",
);

try {
  const [media] = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT ref.mediaId AS id
    FROM BlogMediaReference ref
    JOIN BlogPost p ON p.publishedRevisionId = ref.revisionId
    WHERE p.trashedAt IS NULL
    ORDER BY ref.mediaId
    LIMIT 1
  `;
  assert.ok(media, "No published media is available to check.");
  const response = await fetch(
    new URL(`/media/public/blog/${media.id}/content`, origin).href,
    { method: "HEAD" },
  );
  assert.ok(
    response.ok,
    `Custom media domain returned HTTP ${response.status}.`,
  );
  const privateResponse = await fetch(
    new URL(`/media/private/blog/${media.id}/content`, origin).href,
    { method: "HEAD" },
  );
  assert.ok(
    !privateResponse.ok,
    "Private media is reachable through the public media domain.",
  );
  console.log(
    JSON.stringify({
      publicStatus: response.status,
      contentType: response.headers.get("content-type"),
      privateStatus: privateResponse.status,
    }),
  );
} finally {
  await db.$disconnect();
}
