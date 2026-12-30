import assert from "node:assert/strict";
import { appendFile, copyFile, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { db } from "../src/lib/db.ts";

assert.deepEqual(process.argv.slice(2), ["--apply"], "Run with --apply to replace local Blog import data.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Reset is restricted to local thefinch_dev.");
assert.equal(process.env.BLOG_MEDIA_BACKEND ?? "local", "local", "Reset refuses S3 media.");
const root = resolve(process.cwd(), ".local", "blog-import-backup", new Date().toISOString().replace(/[:.]/g, "-"));
const uploadId = /^upload-[a-f0-9-]+(?:\.json)?$/;
const mediaRoot = resolve(process.env.BLOG_MEDIA_ROOT ?? join(process.cwd(), ".local", "cms-uploads"));

async function backup(name: string, read: (skip: number) => Promise<unknown[]>) {
  const path = join(root, `${name}.ndjson`); let count = 0;
  for (let skip = 0;; skip += 10) {
    const rows = await read(skip); if (!rows.length) break;
    await appendFile(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8"); count += rows.length;
  }
  assert.equal((await (await import("node:fs/promises")).readFile(path, "utf8")).trim().split("\n").filter(Boolean).length, count, `Backup verification failed: ${name}`);
  return count;
}

try {
  await mkdir(root, { recursive: true });
  const counts = {
    posts: await backup("posts", (skip) => db.blogPost.findMany({ skip, take: 10, orderBy: { id: "asc" } })),
    revisions: await backup("revisions", (skip) => db.blogRevision.findMany({ skip, take: 10, orderBy: { id: "asc" } })),
    categories: await backup("categories", (skip) => db.blogCategory.findMany({ skip, take: 10, orderBy: { id: "asc" } })),
    sources: await backup("sources", (skip) => db.wordpressBlogSource.findMany({ skip, take: 10, orderBy: { sourceId: "asc" } })),
    assets: await backup("assets", (skip) => db.blogMediaAsset.findMany({ skip, take: 10, orderBy: { id: "asc" } })),
    references: await backup("references", (skip) => db.blogMediaReference.findMany({ skip, take: 10, orderBy: { mediaId: "asc" } })),
  };
  const files = await readdir(mediaRoot).catch(() => [] as string[]); const uploads = files.filter((name) => uploadId.test(name));
  await mkdir(join(root, "uploads"), { recursive: true }); for (const name of uploads) await copyFile(join(mediaRoot, name), join(root, "uploads", basename(name)));
  await db.$transaction(async (tx) => { await tx.blogMediaReference.deleteMany(); await tx.wordpressBlogSource.deleteMany(); await tx.blogPost.updateMany({ data: { publishedRevisionId: null } }); await tx.blogRevision.deleteMany(); await tx.blogPost.deleteMany(); await tx.blogCategory.deleteMany(); await tx.blogMediaAsset.deleteMany(); });
  for (const name of uploads) await unlink(join(mediaRoot, name));
  await writeFile(join(root, "manifest.json"), JSON.stringify({ counts, uploads: uploads.length }, null, 2), { flag: "wx" }); console.log(JSON.stringify({ backup: root, deleted: { ...counts, uploadFiles: uploads.length } }));
} finally { await db.$disconnect(); }
