import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { basename, dirname, normalize, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import { db } from "../src/lib/db.ts";
import { mediaMetadataSchema, uploadId } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { parseWordPressTables } from "./wordpress-sql.ts";
import type { SqlRow } from "./wordpress-sql.ts";

const [mode] = process.argv.slice(2);
assert.ok(mode === "--dry-run" || mode === "--apply", "Usage: import-wordpress-media-attachments <--dry-run|--apply>");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Import is restricted to local thefinch_dev.");
const mediaRoot = resolve(process.cwd(), process.env.BLOG_MEDIA_ROOT ?? ".local/cms-uploads"), localMediaRoot = resolve(process.cwd(), ".local");
assert.ok(process.env.BLOG_MEDIA_BACKEND !== "s3" && (mediaRoot === localMediaRoot || mediaRoot.startsWith(localMediaRoot + sep)), "Import is restricted to local private media storage.");
const sqlPath = "C:\\Users\\admin\\Downloads\\u209947160_HMhrp.sql", archivePath = "D:\\uploads.zip", ledgerPath = ".local/wordpress-media-source-ledger.json", maxAttachmentBytes = 100 * 1024 * 1024;
const text = (value: unknown) => String(value ?? "");
const sourcePath = (value: unknown) => normalize(text(value).replace(/^\\+/, "")).replaceAll("\\", "/").replace(/^uploads\//, "");
const keyFor = (attachmentId: unknown, path: unknown) => `${text(attachmentId)}\0${sourcePath(path)}`;
const acceptedMime = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml", "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "video/mp4"]);
const hashMimes = (value: string) => {
  const mime = value.toLowerCase();
  if (!acceptedMime.has(mime)) return false;
  return true;
};
const dimensions = (value: string) => {
  const width = /s:\d+:"width";i:(\d+);/.exec(value)?.[1], height = /s:\d+:"height";i:(\d+);/.exec(value)?.[1];
  return width && height ? { width: Number(width), height: Number(height) } : {};
};
function verifiedMime(bytes: Buffer, mime: string) {
  if (mime === "image/png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === "image/jpeg") return bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === "image/webp") return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (mime === "image/gif") return ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6));
  if (mime === "image/svg+xml") {
    const header = bytes.subarray(0, Math.min(bytes.length, 8192)).toString("utf8").replace(/^\uFEFF/, "");
    return /<svg\b/i.test(header) && !/<!DOCTYPE|<!ENTITY/i.test(header);
  }
  if (mime === "application/pdf") return bytes.toString("ascii", 0, 5) === "%PDF-";
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || mime === "application/zip") return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && [0x03, 0x05, 0x07].includes(bytes[2]) && [0x04, 0x06, 0x08].includes(bytes[3]);
  if (mime === "video/mp4") return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
  return false;
}
async function zipIndex(path: string) {
  const file = await open(path, "r"), { size } = await file.stat(), tailSize = Math.min(size, 65_557), tail = Buffer.alloc(tailSize);
  await file.read(tail, 0, tail.length, size - tail.length);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) { await file.close(); throw new Error("WordPress archive directory could not be read."); }
  const count = tail.readUInt16LE(end + 10), directorySize = tail.readUInt32LE(end + 12), directoryOffset = tail.readUInt32LE(end + 16);
  if (directoryOffset === 0xffffffff || directorySize === 0xffffffff) { await file.close(); throw new Error("ZIP64 archives are not supported by this importer."); }
  const directory = Buffer.alloc(directorySize);
  await file.read(directory, 0, directory.length, directoryOffset);
  const entries = new Map<string, { method: number; size: number; compressedSize: number; offset: number }>();
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    if (directory.readUInt32LE(cursor) !== 0x02014b50) { await file.close(); throw new Error("WordPress archive directory is invalid."); }
    const nameLength = directory.readUInt16LE(cursor + 28), extraLength = directory.readUInt16LE(cursor + 30), commentLength = directory.readUInt16LE(cursor + 32), name = directory.toString("utf8", cursor + 46, cursor + 46 + nameLength).replaceAll("\\", "/");
    entries.set(name, { method: directory.readUInt16LE(cursor + 10), compressedSize: directory.readUInt32LE(cursor + 20), size: directory.readUInt32LE(cursor + 24), offset: directory.readUInt32LE(cursor + 42) });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, async read(name: string) {
    const entry = entries.get(name);
    if (!entry) return undefined;
    if (entry.size > maxAttachmentBytes) return undefined;
    const header = Buffer.alloc(30);
    await file.read(header, 0, header.length, entry.offset);
    if (header.readUInt32LE(0) !== 0x04034b50) return undefined;
    const offset = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), compressed = Buffer.alloc(entry.compressedSize);
    await file.read(compressed, 0, compressed.length, offset);
    const bytes = entry.method === 0 ? compressed : entry.method === 8 ? inflateRawSync(compressed) : undefined;
    return bytes && bytes.length === entry.size ? bytes : undefined;
  }, close: () => file.close() };
}

const [sql, ledgerText, zip] = await Promise.all([readFile(sqlPath, "utf8"), readFile(ledgerPath, "utf8"), zipIndex(archivePath)]);
const sourceLedger = JSON.parse(ledgerText) as { sqlSha256?: string; items?: { source?: { sourceId?: string | number; path?: string }; sha256?: string }[] };
assert.equal(sourceLedger.sqlSha256, createHash("sha256").update(sql).digest("hex"), "The private source ledger must match the supplied SQL export.");
const sourceChecksums = new Map((sourceLedger.items ?? []).map((item) => [keyFor(item.source?.sourceId, item.source?.path), item.sha256]));
const tables = parseWordPressTables(sql, ["wp_posts", "wp_postmeta", "wp_users"]), posts = tables.wp_posts ?? [], postById = new Map(posts.map((post) => [Number(post.ID), post])), metadata = new Map<number, SqlRow[]>(), users = new Map((tables.wp_users ?? []).map((user) => [Number(user.ID), text(user.display_name) || text(user.user_login)]));
for (const row of tables.wp_postmeta ?? []) metadata.set(Number(row.post_id), [...(metadata.get(Number(row.post_id)) ?? []), row]);
const metaValue = (rows: SqlRow[], key: string) => text(rows.find((row) => text(row.meta_key) === key)?.meta_value);
const sourceAttachments = posts.filter((post) => text(post.post_type) === "attachment" && hashMimes(text(post.post_mime_type)));
const invalidMetadataFields = new Map<string, number>();
const storedIds = (await mediaStorage().list()).filter((id) => uploadId.test(id)), stored = await Promise.all(storedIds.map(async (id) => {
  try {
    const raw = JSON.parse((await mediaStorage().metadata(id)).toString("utf8")) as Record<string, unknown>;
    const result = mediaMetadataSchema.safeParse(raw);
    if (!result.success) for (const issue of result.error.issues) { const field = issue.path.join(".") || "root"; invalidMetadataFields.set(field, (invalidMetadataFields.get(field) ?? 0) + 1); }
    return { id, value: raw };
  }
  catch { return { id, value: {} as Record<string, unknown> }; }
}));
const existing = new Set<string>(), storedSourceIds = new Map<string, string>();
const storedIdSet = new Set(storedIds);
const ledgerMediaIds = new Set((sourceLedger.items ?? []).map((item) => text((item as { mediaId?: unknown }).mediaId)).filter(Boolean));
const ledgerMediaIdsPresent = [...ledgerMediaIds].filter((id) => storedIdSet.has(id)).length;
let topLevelWordPressSources = 0, nestedWordPressSources = 0, numericWordPressIds = 0;
for (const row of stored) {
  const source = row.value.source && typeof row.value.source === "object" ? row.value.source as Record<string, unknown> : undefined;
  if (source?.system !== "wordpress") continue;
  if (source.attachmentId && source.path) { topLevelWordPressSources++; if (/^\d+$/.test(String(source.attachmentId))) numericWordPressIds++; existing.add(keyFor(source.attachmentId, source.path)); storedSourceIds.set(keyFor(source.attachmentId, source.path), row.id); }
  if (Array.isArray(source?.attachments)) for (const attachment of source.attachments) if (attachment && typeof attachment === "object") {
    const item = attachment as Record<string, unknown>;
    if (item.attachmentId && item.path) { nestedWordPressSources++; existing.add(keyFor(item.attachmentId, item.path)); }
  }
}
for (const item of sourceLedger.items ?? []) {
  const mediaId = text((item as { mediaId?: unknown }).mediaId);
  if (mediaId && storedIdSet.has(mediaId) && item.source?.sourceId && item.source.path) {
    const key = keyFor(item.source.sourceId, item.source.path);
    existing.add(key);
    storedSourceIds.set(key, mediaId);
  }
}
const existingPaths = new Set([...existing].map((key) => key.slice(key.indexOf("\0") + 1)));
const planned: { id: string; bytes: Buffer; mime: string; metadata: Record<string, unknown> }[] = [], held = { missingArchive: 0, tooLarge: 0, missingSourceChecksum: 0, checksumMismatch: 0, invalidFileSignature: 0 };
const byMime = new Map<string, number>();
for (const post of sourceAttachments) {
  const id = Number(post.ID), rows = metadata.get(id) ?? [], path = sourcePath(metaValue(rows, "_wp_attached_file")), mime = text(post.post_mime_type).toLowerCase(), attachmentKey = keyFor(id, path);
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp") continue;
  if (!path || existing.has(attachmentKey)) continue;
  const basenameOnly = basename(path), candidates = [`uploads/${path}`, `development/uploads/${path}`], entry = candidates.find((candidate) => zip.entries.has(candidate)) ?? [...zip.entries.keys()].find((candidate) => candidate.endsWith(`/uploads/${path}`));
  if (!entry) { held.missingArchive++; continue; }
  const entryInfo = zip.entries.get(entry)!;
  if (entryInfo.size > maxAttachmentBytes) { held.tooLarge++; continue; }
  const bytes = await zip.read(entry), expectedHash = sourceChecksums.get(attachmentKey);
  if (!bytes) { held.missingArchive++; continue; }
  if (!expectedHash) { held.missingSourceChecksum++; continue; }
  if (createHash("sha256").update(bytes).digest("hex") !== expectedHash) { held.checksumMismatch++; continue; }
  if (!verifiedMime(bytes, mime)) { held.invalidFileSignature++; continue; }
  const serialized = metaValue(rows, "_wp_attachment_metadata"), rootDimensions = dimensions(serialized), sourceFiles = [...serialized.matchAll(/s:\d+:"file";s:\d+:"([^"\\]+)"/g)], variants: Record<string, unknown>[] = [];
  for (let i = 1; i < sourceFiles.length; i++) {
    const name = sourceFiles[i]?.[1], next = sourceFiles[i + 1];
    if (!name) continue;
    const variantPath = `${dirname(path)}/${name}`.replace(/^\.\//, ""), segment = serialized.slice(sourceFiles[i]?.index ?? 0, next?.index ?? serialized.length), targetId = storedSourceIds.get(keyFor(id, variantPath));
    variants.push({ name, path: variantPath, ...dimensions(segment), ...(targetId ? { targetId } : {}) });
  }
  const parentId = Number(post.post_parent), parent = postById.get(parentId), title = text(post.post_title).slice(0, 160), alt = metaValue(rows, "_wp_attachment_image_alt").slice(0, 300), caption = text(post.post_excerpt).slice(0, 1000), description = text(post.post_content).slice(0, 5000), createdAt = text(post.post_date) || new Date().toISOString(), newId = "upload-" + randomUUID();
  const asset = { id: newId, src: "/blog-media/" + newId, label: basenameOnly.slice(0, 160), mime, createdAt, title, alt, caption, description, folder: "uncategorized", bytes: bytes.length, ...rootDimensions, source: { system: "wordpress", attachmentId: String(id), path, ...(parentId ? { parentId: String(parentId) } : {}), ...(parent ? { parentTitle: text(parent.post_title).slice(0, 500) } : {}), ...(users.get(Number(post.post_author)) ? { uploadedBy: users.get(Number(post.post_author))!.slice(0, 191) } : {}), uploadedAt: createdAt.slice(0, 40), title, alt, caption, description, bytes: bytes.length, ...rootDimensions, variants } };
  mediaMetadataSchema.parse(asset);
  planned.push({ id: newId, bytes, mime, metadata: asset });
  byMime.set(mime, (byMime.get(mime) ?? 0) + 1);
}
await zip.close();
if (mode === "--apply") for (const item of planned) await mediaStorage().write(item.id, item.bytes, item.mime, JSON.stringify(item.metadata));
const sourcePathMatches = sourceAttachments.filter((post) => existingPaths.has(sourcePath(metaValue(metadata.get(Number(post.ID)) ?? [], "_wp_attached_file")))).length;
const sourceExactMatches = sourceAttachments.filter((post) => existing.has(keyFor(post.ID, sourcePath(metaValue(metadata.get(Number(post.ID)) ?? [], "_wp_attached_file"))))).length;
const existingBasenames = new Set([...existingPaths].map((path) => basename(path).toLocaleLowerCase()));
const sourceBasenameMatches = sourceAttachments.filter((post) => existingBasenames.has(basename(sourcePath(metaValue(metadata.get(Number(post.ID)) ?? [], "_wp_attached_file"))).toLocaleLowerCase())).length;
const pathShape = (paths: Set<string>) => ({ yearMonth: [...paths].filter((path) => /^\d{4}\/\d{2}\//.test(path)).length, uploadsPrefix: [...paths].filter((path) => /^uploads\//i.test(path)).length, wpUploadsPrefix: [...paths].filter((path) => /wp-content\/uploads\//i.test(path)).length, other: [...paths].filter((path) => !/^\d{4}\/\d{2}\//.test(path) && !/^uploads\//i.test(path) && !/wp-content\/uploads\//i.test(path)).length });
const sqlPaths = new Set(sourceAttachments.map((post) => sourcePath(metaValue(metadata.get(Number(post.ID)) ?? [], "_wp_attached_file"))).filter(Boolean));
const nonRasterSourceCount = sourceAttachments.filter((post) => !["image/png", "image/jpeg", "image/webp"].includes(text(post.post_mime_type).toLowerCase())).length;
console.log(JSON.stringify({ mode, privateLocalStorageOnly: true, invalidStoredMetadataFields: Object.fromEntries(invalidMetadataFields), storedUploadItems: storedIds.length, sourceLedgerLinkedMediaIds: ledgerMediaIds.size, sourceLedgerLinkedMediaIdsPresent: ledgerMediaIdsPresent, wordpressSourceItemsInStorage: existing.size, topLevelWordPressSources, nestedWordPressSources, numericWordPressIds, sourcePathMatches, sourceExactMatches, sourceBasenameMatches, storedPathShape: pathShape(existingPaths), sqlPathShape: pathShape(sqlPaths), supportedWordPressAttachments: sourceAttachments.length, nonRasterSourceAttachments: nonRasterSourceCount, nonRasterAlreadyRepresented: nonRasterSourceCount - planned.length - held.missingArchive - held.tooLarge - held.missingSourceChecksum - held.checksumMismatch - held.invalidFileSignature, newPrivateAttachmentRecords: planned.length, newByMime: Object.fromEntries([...byMime.entries()].sort(([a], [b]) => a.localeCompare(b))), held, published: 0 }));
await db.$disconnect();
