import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { blogContent, type BlogContent } from "../src/features/blog-posts/blog-validation.ts";

assert.deepEqual(process.argv.slice(2), ["--apply"], "Run with --apply to restore verified external image URLs.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "This repair is restricted to local thefinch_dev.");
const isImageUrl = (value: string) => /\.(?:avif|gif|jpe?g|png|webp)(?:[?#].*)?$/i.test(value);
const blocks = (content: BlogContent) => content.sections.flatMap((section) => section.columns.flatMap((column) => column.blocks.filter((block) => block.type === "image")));

try {
  const posts = await db.blogPost.findMany({ where: { publishedRevisionId: null, wordpressSource: { is: { sourceSite: "thefinch.design" } } }, select: { id: true, draft: true } });
  let updatedPosts = 0, restoredImages = 0;
  for (const post of posts) {
    const draft = blogContent.parse(post.draft);
    let changed = false;
    for (const block of blocks(draft)) {
      const source = block.data.unresolvedSource?.trim() ?? "";
      const url = source && /^https?:\/\//i.test(source) ? source : source ? `https://${source}` : "";
      if (!url || !isImageUrl(url)) continue;
      block.data.src = url;
      delete block.data.unresolvedSource;
      changed = true;
      restoredImages++;
    }
    if (changed) {
      await db.blogPost.update({ where: { id: post.id }, data: { draft, version: { increment: 1 } } });
      updatedPosts++;
    }
  }
  console.log(JSON.stringify({ updatedPosts, restoredImages }));
} finally {
  await db.$disconnect();
}
