import assert from "node:assert/strict";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { db } from "../src/lib/db.ts";
import { parseWordPressTables } from "./wordpress-sql.ts";
import { decodeImage } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

const apply = process.argv.slice(2).includes("--apply");
assert.ok(
  process.argv.slice(2).length === 0 ||
    (process.argv.slice(2).length === 1 && apply),
  "Use no argument or --apply.",
);
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "Migration is restricted to the local thefinch_dev database.",
);
const sqlPath = "C:\\Users\\admin\\Downloads\\u209947160_HMhrp.sql";
const archive = "D:\\uploads.zip";
const run = promisify(execFile);
const string = (value: unknown) => (typeof value === "string" ? value : "");
const meta = (source: Record<string, unknown>, key: string) =>
  (Array.isArray(source.metadata) ? source.metadata : [])
    .filter(
      (value): value is Record<string, unknown> =>
        !!value && typeof value === "object" && value.meta_key === key,
    )
    .map((value) => string(value.meta_value))
    .find(Boolean) ?? "";

try {
  const [sql, listing] = await Promise.all([
    readFile(sqlPath, "utf8"),
    run("tar", ["-tf", archive], {
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" })),
  ]);
  const tables = parseWordPressTables(sql, ["wp_posts", "wp_postmeta"]);
  const attachments = new Map(
    (tables.wp_posts ?? [])
      .filter((post) => post.post_type === "attachment")
      .map((post) => [Number(post.ID), post]),
  );
  const attachmentMeta = new Map<number, Record<string, string>>();
  for (const row of tables.wp_postmeta ?? []) {
    const id = Number(row.post_id);
    if (!attachments.has(id)) continue;
    const values = attachmentMeta.get(id) ?? {};
    values[string(row.meta_key)] = string(row.meta_value);
    attachmentMeta.set(id, values);
  }
  const entries = listing.stdout.split(/\r?\n/).filter(Boolean);
  const entry = (path: string) =>
    entries.find((value) => value === `uploads/${path}`) ??
    entries.find((value) => value.endsWith(`/uploads/${path}`));
  const sources = await db.wordpressBlogSource.findMany({
    where: { sourceSite: "thefinch.design", targetPostId: { not: null } },
    include: {
      targetPost: { include: { publishedRevision: true } },
    },
  });
  let reviewed = 0,
    mapped = 0,
    uploaded = 0,
    missing = 0,
    invalid = 0,
    publishedSnapshots = 0;
  for (const source of sources) {
    if (!source.targetPost) continue;
    const raw = source.source as Record<string, unknown>;
    const attachmentId = Number(meta(raw, "_thumbnail_id"));
    if (!attachmentId) continue;
    reviewed += 1;
    const draft = blogContent.parse(source.targetPost.draft);
    if (draft.featuredImage) continue;
    const attachment = attachments.get(attachmentId);
    const attachmentData = attachmentMeta.get(attachmentId);
    const path = attachmentData?._wp_attached_file;
    if (!attachment || !path || !entry(path)) {
      missing += 1;
      continue;
    }
    const extracted = await run("tar", ["-xOf", archive, entry(path)!], {
      encoding: "buffer",
      maxBuffer: 24 * 1024 * 1024,
      windowsHide: true,
    }).catch((error: { stdout?: Buffer }) => ({
      stdout: error.stdout ?? Buffer.alloc(0),
    }));
    let image: {
      src: string;
      alt: string;
      caption: string;
      size: "full";
      alignment: "center";
    };
    try {
      const decoded = decodeImage({
        filename: basename(path),
        data: extracted.stdout.toString("base64"),
      });
      const id = `upload-${randomUUID()}`;
      image = {
        src: `/blog-media/${id}`,
        alt:
          attachmentData?._wp_attachment_image_alt ||
          string(attachment.post_title),
        caption: string(attachment.post_excerpt),
        size: "full",
        alignment: "center",
      };
      if (apply)
        await mediaStorage().write(
          id,
          decoded.bytes,
          decoded.mime,
          JSON.stringify({
            id,
            src: image.src,
            label: decoded.label,
            mime: decoded.mime,
            createdAt: new Date().toISOString(),
          }),
        );
      uploaded += 1;
    } catch {
      invalid += 1;
      continue;
    }
    const published = source.targetPost.publishedRevision
      ? blogContent.parse(source.targetPost.publishedRevision.content)
      : null;
    if (apply)
      await db.$transaction(async (tx) => {
        await tx.blogPost.update({
          where: { id: source.targetPost!.id },
          data: {
            draft: { ...draft, featuredImage: image },
            version: { increment: 1 },
          },
        });
        if (published && !published.featuredImage) {
          const revision = await tx.blogRevision.create({
            data: {
              postId: source.targetPost!.id,
              actorId: source.targetPost!.createdById,
              content: { ...published, featuredImage: image },
            },
          });
          await tx.blogPost.update({
            where: { id: source.targetPost!.id },
            data: {
              publishedRevisionId: revision.id,
              version: { increment: 1 },
            },
          });
          publishedSnapshots += 1;
        }
      });
    mapped += 1;
  }
  console.log(
    JSON.stringify({
      mode: apply ? "apply" : "dry-run",
      reviewed,
      mapped,
      uploaded,
      missing,
      invalid,
      publishedSnapshots,
    }),
  );
} finally {
  await db.$disconnect();
}
