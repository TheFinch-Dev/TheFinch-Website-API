import assert from "node:assert/strict";
import { copyFile, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { db } from "../src/lib/db.ts";

const apply = process.argv.slice(2);
assert.deepEqual(apply, ["--apply"], "Run with --apply to reset Blog/CMS data.");

const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "This reset is restricted to the local thefinch_dev database.",
);
assert.equal(
  process.env.BLOG_MEDIA_BACKEND ?? "local",
  "local",
  "Blog reset refuses S3 media. Remove the objects through a reviewed S3 procedure.",
);

const uploadId = /^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:\.json)?$/;
const mediaRoot = resolve(process.env.BLOG_MEDIA_ROOT ?? join(process.cwd(), ".local", "cms-uploads"));
const backupRoot = resolve(process.cwd(), ".local", "blog-reset", new Date().toISOString().replace(/[:.]/g, "-"));

async function uploadFiles() {
  try {
    return (await readdir(mediaRoot))
      .filter((name) => uploadId.test(name))
      .map((name) => ({ name, source: join(mediaRoot, name) }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

try {
  const [posts, revisions, categories, designs, designRevisions, sources, assets, references] = await Promise.all([
    db.blogPost.findMany(),
    db.blogRevision.findMany(),
    db.blogCategory.findMany(),
    db.cmsDesign.findMany(),
    db.cmsDesignRevision.findMany(),
    db.wordpressBlogSource.findMany(),
    db.blogMediaAsset.findMany(),
    db.blogMediaReference.findMany(),
  ]);
  const uploads = await uploadFiles();
  await mkdir(join(backupRoot, "uploads"), { recursive: true });
  await writeFile(
    join(backupRoot, "blog-cms-before-reset.json"),
    JSON.stringify({ posts, revisions, categories, designs, designRevisions, sources, assets, references }, null, 2),
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  for (const upload of uploads)
    await copyFile(upload.source, join(backupRoot, "uploads", basename(upload.source)));

  await db.$transaction(async (tx) => {
    await tx.blogMediaReference.deleteMany();
    await tx.wordpressBlogSource.deleteMany();
    await tx.blogPost.updateMany({ data: { publishedRevisionId: null } });
    await tx.blogRevision.deleteMany();
    await tx.blogPost.deleteMany();
    await tx.cmsDesign.updateMany({ data: { publishedRevisionId: null } });
    await tx.cmsDesignRevision.deleteMany();
    await tx.cmsDesign.deleteMany();
    await tx.blogCategory.deleteMany();
    await tx.blogMediaAsset.deleteMany();
  });
  for (const upload of uploads) await unlink(upload.source);
  console.log(JSON.stringify({ backup: backupRoot, deleted: {
    posts: posts.length, revisions: revisions.length, categories: categories.length,
    designs: designs.length, designRevisions: designRevisions.length,
    sources: sources.length, mediaAssets: assets.length, mediaReferences: references.length,
    uploadFiles: uploads.length,
  } }, null, 2));
} finally {
  await db.$disconnect();
}
