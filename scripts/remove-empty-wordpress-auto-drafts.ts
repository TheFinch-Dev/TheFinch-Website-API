import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

assert.deepEqual(process.argv.slice(2), ["--apply"], "Run with --apply to remove empty WordPress Auto Drafts.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "This cleanup is restricted to local thefinch_dev.");

try {
  const candidates = await db.blogPost.findMany({
    where: { title: "Auto Draft", publishedRevisionId: null, trashedAt: null, wordpressSource: { is: { sourceSite: "thefinch.design" } } },
    select: { id: true, draft: true, wordpressSource: { select: { sourceSite: true, sourceId: true } } },
  });
  const targets = candidates.filter((post) => {
    const draft = blogContent.parse(post.draft);
    return draft.sections.every((section) => section.columns.every((column) => column.blocks.length === 0));
  });
  await db.$transaction(async (tx) => {
    for (const post of targets) {
      if (post.wordpressSource) await tx.wordpressBlogSource.delete({ where: { sourceSite_sourceId: post.wordpressSource } });
      await tx.blogPost.delete({ where: { id: post.id } });
    }
  });
  console.log(JSON.stringify({ removedEmptyAutoDrafts: targets.length }));
} finally {
  await db.$disconnect();
}
