import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { parseWordPressTables, type SqlRow } from "./wordpress-sql.ts";

const run = promisify(execFile);
const statuses = new Set(["publish", "draft", "private", "future", "auto-draft"]);
const uploads = /(?:https?:)?\/\/[^\s"'<>()]+\/wp-content\/uploads\/[^\s"'<>()]+|(?:^|["'(\s])((?:wp-content\/)?uploads\/[^\s"'<>()]+)/gi;
const string = (value: unknown) => (typeof value === "string" ? value : String(value ?? ""));
const sourcePath = (value: string) => {
  const marker = value.indexOf("wp-content/uploads/");
  if (marker >= 0) return value.slice(marker + "wp-content/".length).split(/[?#]/, 1)[0];
  const clean = value.replace(/^['"'(\s]+/, "");
  return clean.startsWith("uploads/") ? clean.split(/[?#]/, 1)[0] : null;
};
const archivePath = (value: string) =>
  value.startsWith("uploads/") ? value : `uploads/${value}`;
const paths = (value: string) => [...value.matchAll(uploads)].flatMap((match) => {
  const path = sourcePath(match[1] ?? match[0]);
  return path ? [path] : [];
});
const metadata = (rows: SqlRow[]) =>
  rows.map((row) => ({ key: string(row.meta_key), value: string(row.meta_value) }));

export function inventoryWordPressBlog(sql: string) {
  const tables = parseWordPressTables(sql, [
    "wp_posts",
    "wp_postmeta",
    "wp_terms",
    "wp_term_taxonomy",
    "wp_term_relationships",
  ]);
  const posts = tables.wp_posts ?? [];
  const selected = posts.filter((post) => post.post_type === "post" && statuses.has(string(post.post_status)));
  const ids = new Set(selected.map((post) => Number(post.ID)));
  assert.equal(ids.size, selected.length, "Duplicate WordPress Blog IDs");
  const metaByPost = new Map<number, SqlRow[]>();
  for (const row of tables.wp_postmeta ?? []) {
    const id = Number(row.post_id);
    const group = metaByPost.get(id) ?? [];
    group.push(row);
    metaByPost.set(id, group);
  }
  const attachmentPath = new Map<number, string>();
  const attachmentAlt = new Map<number, string>();
  for (const [id, rows] of metaByPost) {
    for (const row of rows) {
      if (row.meta_key === "_wp_attached_file") attachmentPath.set(id, string(row.meta_value));
      if (row.meta_key === "_wp_attachment_image_alt") attachmentAlt.set(id, string(row.meta_value));
    }
  }
  const taxonomies = new Map((tables.wp_term_taxonomy ?? []).map((row) => [Number(row.term_taxonomy_id), row]));
  const terms = new Map((tables.wp_terms ?? []).map((row) => [Number(row.term_id), row]));
  const taxonomyByPost = new Map<number, { kind: string; id: number; name: string; slug: string }[]>();
  for (const relation of tables.wp_term_relationships ?? []) {
    const postId = Number(relation.object_id);
    if (!ids.has(postId)) continue;
    const taxonomy = taxonomies.get(Number(relation.term_taxonomy_id));
    const term = taxonomy ? terms.get(Number(taxonomy.term_id)) : undefined;
    const group = taxonomyByPost.get(postId) ?? [];
    group.push({ kind: string(taxonomy?.taxonomy), id: Number(term?.term_id), name: string(term?.name), slug: string(term?.slug) });
    taxonomyByPost.set(postId, group);
  }
  const records = selected.map((post) => {
    const id = Number(post.ID);
    const rows = metadata(metaByPost.get(id) ?? []);
    const attachmentIds = new Set<number>();
    const uploadPaths = new Set(paths(string(post.post_content)));
    for (const item of rows) {
      if (item.key === "_thumbnail_id" && /^\d+$/.test(item.value)) attachmentIds.add(Number(item.value));
      for (const path of paths(item.value)) uploadPaths.add(path);
      for (const idMatch of item.value.matchAll(/(?:attachment_id|image_id|gallery|thumbnail)[^0-9]{0,16}(\d+)/gi)) attachmentIds.add(Number(idMatch[1]));
    }
    for (const attachmentId of attachmentIds) {
      const path = attachmentPath.get(attachmentId);
      if (path) uploadPaths.add(archivePath(path));
    }
    return {
      id,
      status: string(post.post_status),
      slug: string(post.post_name),
      date: string(post.post_date),
      modified: string(post.post_modified),
      title: string(post.post_title),
      sourceHash: createHash("sha256").update(JSON.stringify({ post, rows, taxonomy: taxonomyByPost.get(id) ?? [] })).digest("hex"),
      metadataKeys: [...new Set(rows.map((item) => item.key))].sort(),
      taxonomy: taxonomyByPost.get(id) ?? [],
      attachments: [...attachmentIds].sort((a, b) => a - b).map((attachmentId) => ({ id: attachmentId, path: attachmentPath.get(attachmentId) ?? null, alt: attachmentAlt.get(attachmentId) ?? null })),
      uploadPaths: [...uploadPaths].sort(),
    };
  });
  return {
    recordCount: records.length,
    statusCounts: Object.fromEntries([...statuses].map((status) => [status, records.filter((record) => record.status === status).length]).filter(([, count]) => count)),
    duplicateSlugs: records.filter((record, index) => records.findIndex((item) => item.slug === record.slug) !== index).map((record) => record.slug),
    records,
  };
}

async function archivePaths(archive: string) {
  const listed = await run("tar", ["-tf", archive], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  return new Set(listed.stdout.split(/\r?\n/).map((entry) => entry.replace(/^.*?uploads\//, "uploads/")).filter((entry) => entry.startsWith("uploads/")));
}

async function main() {
  const [sqlPath, archive, output] = process.argv.slice(2);
  assert.ok(sqlPath && archive && output, "Usage: inventory-wordpress-blog-migration <sql> <uploads.zip> <manifest.json>");
  const inventory = inventoryWordPressBlog(await readFile(sqlPath, "utf8"));
  const archiveEntries = await archivePaths(archive);
  const missing = inventory.records.flatMap((record) => record.uploadPaths.filter((path) => !archiveEntries.has(path)).map((path) => ({ sourceId: record.id, path })));
  await writeFile(output, JSON.stringify({ generatedAt: new Date().toISOString(), sqlPath, archive, archiveEntries: archiveEntries.size, missingArchivePaths: missing, ...inventory }, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ records: inventory.recordCount, archiveEntries: archiveEntries.size, missingArchivePaths: missing.length, output }));
}

if (process.argv[1]?.endsWith("inventory-wordpress-blog-migration.ts"))
  main().catch((error) => { console.error(error instanceof Error ? error.message : "Inventory failed"); process.exitCode = 1; });
