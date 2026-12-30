import assert from "node:assert/strict";
import { Prisma } from "../src/generated/prisma/client.ts";
import { db } from "../src/lib/db.ts";
import { resolveBlogContent } from "../src/features/blog-posts/blog-designs.ts";
import { assertResolvedImages } from "../src/features/blog-posts/blog-import.ts";
import { publishBlogContent } from "../src/features/blog-posts/blog-publication.ts";
import { cleanContent } from "../src/features/blog-posts/blog-render.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

const apply = process.argv.slice(2).includes("--apply");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "This migration is restricted to local thefinch_dev.");

try {
  const actor = await db.user.findFirst({
    where: { status: "ACTIVE", assignments: { some: { role: { permissions: { some: { permissionKey: "cms.blog.publish" } } } } } },
    select: { id: true },
  });
  assert.ok(actor, "An active CMS publisher is required.");
  const posts = await db.blogPost.findMany({
    where: { trashedAt: null, publishedRevisionId: null, wordpressSource: { is: { sourceSite: "thefinch.design", sourceStatus: "publish" } } },
    select: { id: true, title: true, version: true, draft: true },
    orderBy: { position: "asc" },
  });
  const failed: { id: string; title: string; reason: string }[] = [];
  let ready = 0, published = 0;
  for (const post of posts) {
    try {
      const content = await resolveBlogContent(db, cleanContent(blogContent.parse(post.draft)), "published");
      assertResolvedImages([...content.sections, ...(content.theme?.sections ?? [])]);
      publishBlogContent.parse(content);
      if (content.featuredImage && !content.featuredImage.src) throw new Error("Featured image is unresolved.");
      ready++;
      if (!apply) continue;
      await db.$transaction(async (tx) => {
        const fresh = await tx.blogPost.findUniqueOrThrow({ where: { id: post.id }, select: { publishedRevisionId: true, firstPublishedAt: true } });
        if (fresh.publishedRevisionId) return;
        const revision = await tx.blogRevision.create({ data: { postId: post.id, actorId: actor.id, content } });
        await tx.blogPost.update({ where: { id: post.id }, data: { publishedRevisionId: revision.id, firstPublishedAt: fresh.firstPublishedAt ?? new Date(), scheduledAt: null, scheduledById: null, scheduledContent: Prisma.DbNull, scheduleError: null, version: { increment: 1 } } });
        await tx.auditEvent.create({ data: { actor: actor.id, action: "blog.publish_wordpress_import", target: post.id, details: { source: "thefinch.design" } } });
        published++;
      });
    } catch (error) {
      failed.push({ id: post.id, title: post.title, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", originalDrafts: posts.length, valid: ready, published, failed }, null, 2));
  if (apply && failed.length) process.exitCode = 2;
} finally {
  await db.$disconnect();
}
