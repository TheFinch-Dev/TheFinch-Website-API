import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { Prisma } from "../src/generated/prisma/client.ts";
import { db } from "../src/lib/db.ts";
import { decodeImage } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { publishBlogContent } from "../src/features/blog-posts/blog-publication.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";
import { parseWordPressTables } from "./wordpress-sql.ts";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const replaceWithOriginal = args.includes("--replace-original");
const archive = "D:\\Default.html.zip";
const sqlExport = "C:\\Users\\admin\\Downloads\\u209947160_HMhrp (1).sql";
const run = promisify(execFile);
const database = new URL(process.env.DATABASE_URL ?? "");

assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "This repair is restricted to local thefinch_dev.",
);

const value = (input: unknown) => (typeof input === "string" ? input : String(input ?? ""));
const sourcePath = (guid: string) => {
  try {
    const path = new URL(guid).pathname;
    const marker = path.indexOf("/wp-content/uploads/");
    return marker < 0 ? null : path.slice(marker + 1);
  } catch {
    return null;
  }
};

try {
  const sql = await readFile(sqlExport, "utf8");
  const tables = parseWordPressTables(sql, ["wp_posts"]);
  const attachments = new Map(
    (tables.wp_posts ?? [])
      .filter((post) => post.post_type === "attachment")
      .map((post) => [Number(post.ID), { path: sourcePath(value(post.guid)), title: value(post.post_title) }]),
  );
  const listed = await run("tar", ["-tf", archive], { maxBuffer: 64 * 1024 * 1024, windowsHide: true })
    .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  const entries = listed.stdout.split(/\r?\n/).filter(Boolean);
  const entrySet = new Set(entries);
  const imageEntry = (entry: string) => /\.(?:jpe?g|png|webp)$/i.test(entry) && !/\.bk\./i.test(entry);
  const comparableStem = (path: string) => basename(path)
    .replace(/\.(?:jpe?g|png|webp)$/i, "")
    .replace(/-\d+x\d+$/i, "")
    .replace(/-scaled(?:-\d+)?$/i, "")
    .replace(/-\d+$/i, "")
    .toLowerCase();
  const chooseEntry = (path: string) => {
    const stem = comparableStem(path);
    // Some WordPress originals refer to "-scaled" while the supplied
    // archive retains its full file as "-scaled-1". Match only the same
    // normalized filename and never choose a generated size thumbnail.
    const candidates = entries.filter((entry) => imageEntry(entry) && comparableStem(entry) === stem);
    const original = (entrySet.has(path) ? path : undefined)
      ?? (entrySet.has(`development/${path}`) ? `development/${path}` : undefined)
      ?? candidates.find((entry) => !/-\d+x\d+\.(?:jpe?g|png|webp)$/i.test(entry));
    if (replaceWithOriginal) return original ?? candidates[0];
    return candidates.find((entry) => /-1024x\d+\.(?:jpe?g|png|webp)$/i.test(entry))
      ?? candidates.find((entry) => /-768x\d+\.(?:jpe?g|png|webp)$/i.test(entry))
      ?? original ?? candidates[0];
  };
  const actor = await db.user.findFirst({
    where: { status: "ACTIVE", assignments: { some: { role: { permissions: { some: { permissionKey: "cms.blog.publish" } } } } } },
    select: { id: true },
  });
  assert.ok(actor, "An active CMS publisher is required.");
  const sources = await db.wordpressBlogSource.findMany({
    where: { sourceSite: "thefinch.design", targetPostId: { not: null } },
    include: { targetPost: { select: { id: true, draft: true, publishedRevisionId: true } } },
  });

  let linked = 0, skipped = 0, missingAttachment = 0, missingArchiveFile = 0, invalid = 0, updated = 0;
  const failures: { sourceId: number; reason: string }[] = [];
  for (const source of sources) {
    const target = source.targetPost;
    if (!target) continue;
    const sourceData = source.source as { metadata?: { meta_key?: unknown; meta_value?: unknown }[] };
    const current = blogContent.parse(target.draft);
    if (current.featuredImage?.src && !replaceWithOriginal) { skipped++; continue; }
    const thumbnailId = Number(sourceData.metadata?.find((item) => item.meta_key === "_thumbnail_id")?.meta_value);
    if (!Number.isSafeInteger(thumbnailId) || thumbnailId <= 0) continue;
    const attachment = attachments.get(thumbnailId);
    if (!attachment?.path) { missingAttachment++; failures.push({ sourceId: source.sourceId, reason: "attachment mapping missing" }); continue; }
    const entry = chooseEntry(attachment.path);
    if (!entry) { missingArchiveFile++; failures.push({ sourceId: source.sourceId, reason: `archive file missing: ${attachment.path}` }); continue; }
    linked++;
    try {
      const extracted = await run("tar", ["-xOf", archive, entry], {
        encoding: "buffer", maxBuffer: 24 * 1024 * 1024, windowsHide: true,
      }).catch((error: { stdout?: Buffer }) => ({ stdout: error.stdout ?? Buffer.alloc(0) }));
      const image = decodeImage({ filename: basename(attachment.path), data: extracted.stdout.toString("base64") });
      if (!apply) continue;
      const id = `upload-${randomUUID()}`, src = `/blog-media/${id}`;
      const content = current;
      content.featuredImage = { src, alt: attachment.title.slice(0, 300) || content.title, caption: "", size: "full", alignment: "center" };
      publishBlogContent.parse(content);
      await mediaStorage().write(id, image.bytes, image.mime, JSON.stringify({ id, src, label: image.label, mime: image.mime, createdAt: new Date().toISOString() }));
      await db.$transaction(async (tx) => {
        let publishedRevisionId = target.publishedRevisionId;
        if (publishedRevisionId) {
          const revision = await tx.blogRevision.create({ data: { postId: target.id, actorId: actor.id, content } });
          publishedRevisionId = revision.id;
        }
        await tx.blogPost.update({ where: { id: target.id }, data: { draft: content, publishedRevisionId, scheduledAt: null, scheduledById: null, scheduledContent: Prisma.DbNull, scheduleError: null, version: { increment: 1 } } });
        await tx.auditEvent.create({ data: { actor: actor.id, action: "blog.restore_wordpress_thumbnail", target: target.id, details: { sourceId: source.sourceId, attachmentId: thumbnailId, archive: entry, src } } });
      });
      updated++;
    } catch (error) {
      invalid++;
      failures.push({ sourceId: source.sourceId, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", replaceWithOriginal, sources: sources.length, linked, skipped, updated, missingAttachment, missingArchiveFile, invalid, failures: failures.slice(0, 20) }, null, 2));
} finally {
  await db.$disconnect();
}
