import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";
import { renderBlog } from "../src/features/blog-posts/blog-render.ts";

assert.deepEqual(process.argv.slice(2), [], "This script accepts no arguments.");

try {
  const source = await db.wordpressBlogSource.findFirst({
    where: { sourceSite: "thefinch.design", sourceId: 8284 },
    include: { targetPost: { include: { publishedRevision: true } } },
  });
  assert.ok(source?.targetPost?.publishedRevision, "Published source 8284 is missing.");
  const html = renderBlog(blogContent.parse(source.targetPost.publishedRevision.content));
  assert.match(html, /https:\/\/www\.statista\.com\/graphic\/1\/259329\//);
  assert.match(html, /Find more statistics at/);
  assert.doesNotMatch(html, /<script|onerror=|javascript:/i);
  console.log(JSON.stringify({ sourceId: 8284, safeCustomHtml: true }));
} finally {
  await db.$disconnect();
}
