import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { db } from "../src/lib/db.ts";

assert.deepEqual(process.argv.slice(2), ["--apply"], "Run with --apply to replace local Blog import data.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Reset is restricted to local thefinch_dev.");
assert.equal(process.env.BLOG_MEDIA_BACKEND ?? "local", "local", "Reset refuses S3 media.");

const uploadId = /^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:\.json)?$/;
const mediaRoot = resolve(process.env.BLOG_MEDIA_ROOT ?? join(process.cwd(), ".local", "cms-uploads"));
const backupRoot = resolve(process.cwd(), ".local", "blog-import-backup", new Date().toISOString().replace(/[:.]/g, "-"));

async function uploads() {
  try {
    return (await readdir(mediaRoot)).filter((name) => uploadId.test(name)).map((name) => ({ name, source: join(mediaRoot, name) }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

try {
  const [posts, revisions, categories, sources, assets, references, files] = await Promise.all([
    db.blogPost.findMany(),
    db.blogRevision.findMany(),
    db.blogCategory.findMany(),
    db.wordpressBlogSource.findMany(),
    db.blogMediaAsset.findMany(),
    db.blogMediaReference.findMany(),
    uploads(),
  ]);
  await mkdir(join(backupRoot, "uploads"), { recursive: true });
  const snapshot = { posts, revisions, categories, sources, assets, references };
  await writeFile(join(backupRoot, "before-reset.json"), JSON.stringify(snapshot, null, 2), { encoding: "utf8", flag: "wx", mode: 0o600 });
  assert.deepEqual(JSON.parse(await readFile(join(backupRoot, "before-reset.json"), "utf8")), snapshot, "Backup verification failed");
  for (const file of files) await copyFile(file.source, join(backupRoot, "uploads", basename(file.source)));
  await db.$transaction(async (tx) => {
    await tx.blogMediaReference.deleteMany();
    await tx.wordpressBlogSource.deleteMany();
    await tx.blogPost.updateMany({ data: { publishedRevisionId: null } });
    await tx.blogRevision.deleteMany();
    await tx.blogPost.deleteMany();
    await tx.blogCategory.deleteMany();
    await tx.blogMediaAsset.deleteMany();
  });
  for (const file of files) await unlink(file.source);
  console.log(JSON.stringify({ backup: backupRoot, deleted: { posts: posts.length, revisions: revisions.length, categories: categories.length, sources: sources.length, assets: assets.length, references: references.length, uploadFiles: files.length } }));
} finally {
  await db.$disconnect();
}
