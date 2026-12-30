import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { promisify } from "node:util";
import { Prisma } from "../src/generated/prisma/client.ts";
import { db } from "../src/lib/db.ts";
import { decodeImage } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { publishBlogContent } from "../src/features/blog-posts/blog-publication.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

const apply = process.argv.slice(2).includes("--apply");
const archive = "D:\\Default.html.zip";
const entry =
  "wp-content/uploads/2026/11/SaaS-Development-Cost-Breakdown-2026-1.png";
const title = "SaaS Application Development Cost in 2026: Full Breakdown by Stage";
const database = new URL(process.env.DATABASE_URL ?? "");
const run = promisify(execFile);

assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "This repair is restricted to local thefinch_dev.",
);

try {
  const post = await db.blogPost.findFirstOrThrow({
    where: { title, wordpressSource: { is: { sourceSite: "thefinch.design" } } },
    select: { id: true, draft: true, version: true },
  });
  const content = blogContent.parse(post.draft);
  const actor = await db.user.findFirst({
    where: {
      status: "ACTIVE",
      assignments: {
        some: { role: { permissions: { some: { permissionKey: "cms.blog.publish" } } } },
      },
    },
    select: { id: true },
  });
  assert.ok(actor, "An active CMS publisher is required.");

  // The supplied archive has unrelated malformed entries. GNU tar extracts the
  // requested valid file, then exits non-zero while reporting those entries.
  const extracted = await run("tar", ["-xOf", archive, entry], {
    encoding: "buffer",
    maxBuffer: 3 * 1024 * 1024,
    windowsHide: true,
  }).catch((error: { stdout?: Buffer }) => ({ stdout: error.stdout ?? Buffer.alloc(0) }));
  const decoded = decodeImage({
    filename: basename(entry),
    data: extracted.stdout.toString("base64"),
  });
  const id = `upload-${randomUUID()}`;
  const src = `/blog-media/${id}`;
  const asset = {
    id,
    src,
    label: decoded.label,
    mime: decoded.mime,
    createdAt: new Date().toISOString(),
  };
  content.featuredImage = {
    src,
    alt: "SaaS development cost breakdown for 2026",
    caption: "",
    size: "full",
    alignment: "center",
  };
  publishBlogContent.parse(content);

  if (!apply) {
    console.log(JSON.stringify({ mode: "dry-run", postId: post.id, entry, bytes: decoded.bytes.length, mime: decoded.mime }));
  } else {
    await mediaStorage().write(id, decoded.bytes, decoded.mime, JSON.stringify(asset));
    await db.$transaction(async (tx) => {
      const revision = await tx.blogRevision.create({
        data: { postId: post.id, actorId: actor.id, content },
      });
      await tx.blogPost.update({
        where: { id: post.id },
        data: {
          draft: content,
          publishedRevisionId: revision.id,
          scheduledAt: null,
          scheduledById: null,
          scheduledContent: Prisma.DbNull,
          scheduleError: null,
          version: { increment: 1 },
        },
      });
      await tx.auditEvent.create({
        data: {
          actor: actor.id,
          action: "blog.restore_wordpress_featured_image",
          target: post.id,
          details: { entry, src },
        },
      });
    });
    console.log(JSON.stringify({ mode: "apply", postId: post.id, entry, src, bytes: decoded.bytes.length, mime: decoded.mime }));
  }
} finally {
  await db.$disconnect();
}
