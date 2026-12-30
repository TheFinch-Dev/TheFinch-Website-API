import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db.ts";
import { decodeImage } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { blogContent, type BlogContent } from "../src/features/blog-posts/blog-validation.ts";

const run = promisify(execFile);
const archive = "D:\\uploads.zip";
assert.deepEqual(process.argv.slice(2), ["--apply"], "Run with --apply to migrate referenced Blog media.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Migration is restricted to the local thefinch_dev database.");

const sourcePath = (value: string) => {
  const cleaned = value.trim().replace(/^https?:\/\//i, "");
  const marker = cleaned.indexOf("/wp-content/uploads/");
  return marker < 0
    ? null
    : cleaned.slice(marker + "/wp-content/".length).split(/[?#]/, 1)[0];
};
const imageBlocks = (content: BlogContent) => content.sections.flatMap((section) => section.columns.flatMap((column) => column.blocks.filter((block) => block.type === "image" && typeof block.data.unresolvedSource === "string")));

try {
  // The supplied ZIP contains a few malformed filenames. Windows tar still
  // lists the valid entries but exits non-zero, so retain its usable stdout.
  const listed = await run("tar", ["-tf", archive], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  const stdout = listed.stdout;
  const entries = stdout.split(/\r?\n/).filter(Boolean);
  const chooseEntry = (path: string) => entries.find((entry) => entry === `development/${path}`) ?? entries.find((entry) => entry === path) ?? entries.find((entry) => entry.endsWith(`/${path}`));
  const posts = await db.blogPost.findMany({ select: { id: true, draft: true } });
  const cache = new Map<string, { src: string } | null>();
  let uploaded = 0, relinked = 0, missing = 0, invalid = 0, updatedPosts = 0;
  for (const post of posts) {
    const draft = blogContent.parse(post.draft);
    const blocks = imageBlocks(draft);
    let changed = false;
    for (const block of blocks) {
      const original = block.data.unresolvedSource!;
      const path = sourcePath(original);
      if (!path) { missing++; continue; }
      let asset = cache.get(path);
      if (asset === undefined) {
        const entry = chooseEntry(path);
        if (!entry) { cache.set(path, null); missing++; continue; }
        const extracted = await run("tar", ["-xOf", archive, entry], { encoding: "buffer", maxBuffer: 3 * 1024 * 1024, windowsHide: true }).catch((error: { stdout?: Buffer }) => ({ stdout: error.stdout ?? Buffer.alloc(0) }));
        const bytes = extracted.stdout;
        try {
          const decoded = decodeImage({ filename: basename(path), data: bytes.toString("base64") });
          const id = `upload-${randomUUID()}`;
          asset = { src: `/blog-media/${id}` };
          await mediaStorage().write(id, decoded.bytes, decoded.mime, JSON.stringify({ id, src: asset.src, label: decoded.label, mime: decoded.mime, createdAt: new Date().toISOString() }));
          uploaded++;
        } catch { asset = null; invalid++; }
        cache.set(path, asset);
      }
      if (!asset) continue;
      block.data.src = asset.src;
      delete block.data.unresolvedSource;
      changed = true;
      relinked++;
    }
    if (changed) {
      await db.blogPost.update({ where: { id: post.id }, data: { draft, version: { increment: 1 } } });
      updatedPosts++;
    }
  }
  console.log(JSON.stringify({ uploaded, relinked, updatedPosts, missing, invalid }));
} finally {
  await db.$disconnect();
}
