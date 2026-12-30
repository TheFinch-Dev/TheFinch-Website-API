import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { s3MediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { parseWordPressTables } from "./wordpress-sql.ts";

const apply = process.argv.slice(2).includes("--apply");
assert.ok(process.argv.slice(2).length === (apply ? 1 : 0), "Use no argument for dry-run or --apply to upload.");
assert.equal(process.env.BLOG_S3_BUCKET, "thefinch-media", "Migration is restricted to the approved bucket.");
assert.equal(process.env.BLOG_S3_REGION, "us-east-1", "Migration is restricted to us-east-1.");
assert.equal(process.env.BLOG_S3_PREFIX, "dev/", "Migration is restricted to dev/.");
const bucket = process.env.BLOG_S3_BUCKET!, region = process.env.BLOG_S3_REGION!;
const root = process.env.BLOG_MEDIA_ROOT ?? join(process.cwd(), ".local", "cms-uploads");
const sourceSqlPath = "C:/Users/admin/Downloads/u209947160_HMhrp.sql";
const parse = (value: Buffer) => JSON.parse(value.toString("utf8")) as Record<string, unknown>;
const hash = (value: Buffer) => createHash("sha256").update(value).digest("base64");
const sourceSql = await readFile(sourceSqlPath, "utf8");
const wpRows = parseWordPressTables(sourceSql, ["wp_posts"]).wp_posts ?? [];
const postTypes = new Map(wpRows.map((row) => [String(row.ID), String(row.post_type ?? "")]));
const folderFor = (metadata: Record<string, unknown>) => {
  const current = typeof metadata.folder === "string" ? metadata.folder : "uncategorized";
  if (current !== "uncategorized") return current;
  const source = metadata.source && typeof metadata.source === "object" ? metadata.source as Record<string, unknown> : {};
  if (source.system !== "wordpress") return current;
  const type = postTypes.get(String(source.parentId ?? ""));
  return ({ post: "blog", page: "pages", portfolio: "portfolio", service: "services", "hire-us": "hire-us", solution: "solutions", testimonial: "testimonials" } as Record<string, string>)[type ?? ""] ?? current;
};
const names = (await readdir(root)).filter((name) => name.endsWith(".json"));
const s3 = new S3Client({ region }), storage = s3MediaStorage(s3, bucket, "dev/");
const existing = new Set(await storage.list());
const byFolder: Record<string, number> = {}, byMonth: Record<string, number> = {};
let alreadyPresent = 0, plannedBytes = 0, verified = 0;
const items: { id: string; metadata: Record<string, unknown> }[] = [];
for (const filename of names) {
  const metadata = parse(await readFile(join(root, filename)));
  const id = String(metadata.id ?? filename.slice(0, -5));
  assert.match(id, /^upload-[a-f0-9-]{36}$/);
  const folder = folderFor(metadata);
  metadata.folder = folder;
  byFolder[folder] = (byFolder[folder] ?? 0) + 1;
  const date = typeof metadata.createdAt === "string" ? metadata.createdAt : "";
  const sourcePath = metadata.source && typeof metadata.source === "object" ? String((metadata.source as Record<string, unknown>).path ?? "") : "";
  const month = /^(\d{4})\/(\d{2})\//.exec(sourcePath)?.slice(1).join("-") ?? /^(\d{4}-\d{2})/.exec(date)?.[1] ?? "undated";
  byMonth[month] = (byMonth[month] ?? 0) + 1;
  const file = await readFile(join(root, id));
  plannedBytes += file.length;
  if (existing.has(id)) alreadyPresent++;
  else items.push({ id, metadata });
}
if (apply) {
  let next = 0, completed = alreadyPresent;
  const worker = async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      const { id, metadata } = items[index];
      const bytes = await readFile(join(root, id));
      await storage.write(id, bytes, String(metadata.mime ?? "application/octet-stream"), JSON.stringify(metadata));
      const stored = parse(await storage.metadata(id));
      assert.ok(typeof stored.storageKey === "string" && stored.storageKey.startsWith("dev/"), "S3 metadata must store a relative dev object key.");
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: stored.storageKey, ChecksumMode: "ENABLED" }));
      assert.equal(head.ContentLength, bytes.length);
      if (head.ChecksumSHA256) assert.equal(head.ChecksumSHA256, hash(bytes));
      else assert.equal(hash(await storage.content(id)), hash(bytes));
      verified++;
      completed++;
      if (completed % 250 === 0 || completed === names.length) console.log(JSON.stringify({processed:completed,total:names.length}));
    }
  };
  await Promise.all(Array.from({ length: Math.min(12, items.length) }, () => worker()));
}
console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", bucket, prefix: "dev/", localRecords: names.length, alreadyPresent, plannedUpload: names.length - alreadyPresent, plannedBytes, verified, byFolder, byMonth, sourceObjectsDeleted: 0 }));
