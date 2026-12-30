import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { dirname, normalize } from "node:path";
import { inflateRawSync } from "node:zlib";
import { db } from "../src/lib/db.ts";
import { mediaScope, uploadId } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { parseWordPressTables } from "./wordpress-sql.ts";

const args = process.argv.slice(2), apply = args.includes("--apply"), importVariants = args.includes("--import-variants");
assert.ok(args.every((arg) => arg === "--apply" || arg === "--import-variants") && new Set(args).size === args.length, "Use --apply to write local media metadata, and optionally --import-variants to add archive-verified variants as private media files.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Import is restricted to local thefinch_dev.");
const sqlPath = "C:\\Users\\admin\\Downloads\\u209947160_HMhrp.sql", archive = "D:\\uploads.zip";
const string = (value: unknown) => typeof value === "string" ? value : "";
const stable = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))) : item);
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const chooseEntry = (entries: string[], path: string) => entries.find(entry => entry === `uploads/${path}`) ?? entries.find(entry => entry === `development/uploads/${path}`) ?? entries.find(entry => entry.endsWith(`/uploads/${path}`));
const sourcePath = (value: string) => normalize(value.replace(/^\\+/, "")).replaceAll("\\", "/").replace(/^uploads\//, "");
const serializedDimensions = (value: string) => {
  const width = /s:\d+:"width";i:(\d+);/.exec(value)?.[1], height = /s:\d+:"height";i:(\d+);/.exec(value)?.[1];
  return width && height ? { width: Number(width), height: Number(height) } : {};
};
async function zipIndex(path: string) {
  const file = await open(path, "r"), { size } = await file.stat();
  const tailSize = Math.min(size, 65_557), tail = Buffer.alloc(tailSize);
  await file.read(tail, 0, tailSize, size - tailSize);
  let end = -1;
  for (let index = tail.length - 22; index >= 0; index--) if (tail.readUInt32LE(index) === 0x06054b50) { end = index; break; }
  if (end < 0) { await file.close(); throw new Error("Source archive directory could not be read."); }
  const entriesCount = tail.readUInt16LE(end + 10), directorySize = tail.readUInt32LE(end + 12), directoryOffset = tail.readUInt32LE(end + 16);
  if (directoryOffset === 0xffffffff || directorySize === 0xffffffff) { await file.close(); throw new Error("ZIP64 source archives are not supported by the metadata importer."); }
  const directory = Buffer.alloc(directorySize);
  await file.read(directory, 0, directorySize, directoryOffset);
  const entries = new Map<string, { method: number; compressedSize: number; size: number; offset: number }>();
  let cursor = 0;
  for (let index = 0; index < entriesCount; index++) {
    if (directory.readUInt32LE(cursor) !== 0x02014b50) { await file.close(); throw new Error("Source archive directory has an invalid entry."); }
    const method = directory.readUInt16LE(cursor + 10), compressedSize = directory.readUInt32LE(cursor + 20), entrySize = directory.readUInt32LE(cursor + 24), nameLength = directory.readUInt16LE(cursor + 28), extraLength = directory.readUInt16LE(cursor + 30), commentLength = directory.readUInt16LE(cursor + 32), offset = directory.readUInt32LE(cursor + 42), name = directory.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    if (compressedSize !== 0xffffffff && entrySize !== 0xffffffff && offset !== 0xffffffff) entries.set(name, { method, compressedSize, size: entrySize, offset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, async read(name: string) {
    const entry = entries.get(name);
    if (!entry) return undefined;
    const header = Buffer.alloc(30);
    await file.read(header, 0, header.length, entry.offset);
    if (header.readUInt32LE(0) !== 0x04034b50) throw new Error("Source archive entry has an invalid header.");
    const dataOffset = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), compressed = Buffer.alloc(entry.compressedSize);
    await file.read(compressed, 0, compressed.length, dataOffset);
    const bytes = entry.method === 0 ? compressed : entry.method === 8 ? inflateRawSync(compressed) : undefined;
    if (!bytes || bytes.length !== entry.size) throw new Error("Source archive contains an unsupported or incomplete media entry.");
    return bytes;
  }, close: () => file.close() };
}

try {
  const [sql, zip] = await Promise.all([readFile(sqlPath, "utf8"), zipIndex(archive)]);
  const tables = parseWordPressTables(sql, ["wp_posts", "wp_postmeta", "wp_users"]), entries = [...zip.entries.keys()];
  const posts = new Map((tables.wp_posts ?? []).map(post => [Number(post.ID), post]));
  const attachments = [...posts.values()].filter(post => post.post_type === "attachment" && /^image\/(?:png|jpeg|webp)$/i.test(string(post.post_mime_type)));
  const postMeta = new Map<number, Record<string, string>>();
  for (const row of tables.wp_postmeta ?? []) {
    const id = Number(row.post_id);
    if (!posts.has(id)) continue;
    const current = postMeta.get(id) ?? {};
    current[string(row.meta_key)] = string(row.meta_value);
    postMeta.set(id, current);
  }
  const users = new Map((tables.wp_users ?? []).map(user => [Number(user.ID), string(user.display_name) || string(user.user_login)]));
  const store = mediaStorage(), localHashes = new Map<string, string[]>();
  const ids = (await store.list()).filter(id => uploadId.test(id));
  for (const id of ids) {
    try {
      const bytes = await store.content(id), key = hash(bytes), matches = localHashes.get(key) ?? [];
      matches.push(id); localHashes.set(key, matches);
    } catch { /* Missing local bytes stay unmatched. */ }
  }
  const attachmentRows: { id: number; path: string; entry: string; post: (typeof attachments)[number]; meta: Record<string, string>; bytes: Buffer }[] = [];
  let noArchive = 0;
  for (const post of attachments) {
    const id = Number(post.ID), meta = postMeta.get(id) ?? {}, path = sourcePath(meta._wp_attached_file ?? ""), entry = path && chooseEntry(entries, path);
    if (!path || !entry) { noArchive++; continue; }
    const bytes = await zip.read(entry);
    if (!bytes) { noArchive++; continue; }
    attachmentRows.push({ id, path, entry, post, meta, bytes });
  }
  const plans = new Map<string, { current: Record<string, unknown>; next: Record<string, unknown> }>();
  let unmatched = 0, ambiguous = 0, variantsSeen = 0, variantsMatched = 0, variantsImported = 0;
  const variantTargets = new Map<string, string>();
  const duplicateTargets = new Set<string>();
  for (const attachment of attachmentRows) {
    const targets = localHashes.get(hash(attachment.bytes)) ?? [];
    if (!targets.length) { unmatched++; continue; }
    let targetId = targets.length === 1 ? targets[0] : undefined;
    if (!targetId) {
      const basename = attachment.path.split("/").pop()?.toLowerCase();
      const candidates = await Promise.all(targets.map(async (id) => {
        try {
          const raw = await store.metadata(id), item = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          const source = item.source && typeof item.source === "object" ? item.source as Record<string, unknown> : {};
          const aliases = Array.isArray(source.attachments) ? source.attachments as Record<string, unknown>[] : [];
          const exactPath = source.path === attachment.path || aliases.some((alias) => alias.path === attachment.path);
          const exactBasename = string(item.label).toLowerCase() === basename;
          return { id, exactPath, exactBasename };
        } catch { return { id, exactPath: false, exactBasename: false }; }
      }));
      const exactPath = candidates.filter((item) => item.exactPath);
      const exactName = candidates.filter((item) => item.exactBasename);
      if (exactPath.length === 1) targetId = exactPath[0].id;
      else if (exactPath.length === 0 && exactName.length === 1) targetId = exactName[0].id;
    }
    if (!targetId) { ambiguous++; continue; }
    const row = await db.blogMediaAsset.findUnique({ where: { scope_id: { scope: mediaScope(), id: targetId } }, select: { metadata: true } });
    if (!row) { unmatched++; continue; }
    let current: Record<string, unknown>;
    try { current = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata as Record<string, unknown>; }
    catch { unmatched++; continue; }
    const serialized = attachment.meta._wp_attachment_metadata ?? "", rootDimensions = serializedDimensions(serialized);
    const sourceFiles = [...serialized.matchAll(/s:\d+:"file";s:\d+:"([^"\\]+)"/g)];
    const variants: Record<string, unknown>[] = [];
    for (let index = 1; index < sourceFiles.length; index++) {
      const match = sourceFiles[index], next = sourceFiles[index + 1], name = match[1], segment = serialized.slice(match.index ?? 0, next?.index ?? serialized.length);
      if (!name) continue;
      const path = `${dirname(attachment.path)}/${name}`.replace(/^\.\//, ""), entry = chooseEntry(entries, path);
      const bytes = entry ? await zip.read(entry) : undefined;
      const targetsForVariant = bytes ? localHashes.get(hash(bytes)) ?? [] : [];
      const dimensions = serializedDimensions(segment);
      variantsSeen++;
      let targetId = targetsForVariant.length === 1 ? targetsForVariant[0] : variantTargets.get(path);
      if (targetsForVariant.length === 1 || targetId) variantsMatched++;
      else if (importVariants && bytes && bytes.length <= 20 * 1024 * 1024 && !targetsForVariant.length) {
        const extension = name.toLowerCase().split(".").pop(), mime = extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : extension === "jpg" || extension === "jpeg" ? "image/jpeg" : undefined;
        if (mime) {
          targetId = "upload-" + randomUUID();
          variantTargets.set(path, targetId);
          const label = name.slice(0, 160), title = label.replace(/\.[^.]+$/, "").slice(0, 160);
          const asset = { id: targetId, src: "/blog-media/" + targetId, label, mime, createdAt: string(attachment.post.post_date) || new Date().toISOString(), title, alt: "", caption: "", description: "", folder: "uncategorized", bytes: bytes.length, ...dimensions, source: { system: "wordpress", attachmentId: String(attachment.id), path, parentId: Number(attachment.post.post_parent) ? String(attachment.post.post_parent) : undefined, parentTitle: posts.get(Number(attachment.post.post_parent)) ? string(posts.get(Number(attachment.post.post_parent))?.post_title).slice(0, 500) : undefined, uploadedAt: string(attachment.post.post_date).slice(0, 40), title, bytes: bytes.length, ...dimensions, variants: [] } };
          if (apply) await store.write(targetId, bytes, mime, JSON.stringify(asset));
          variantsImported++;
        }
      }
      variants.push({ name, path, ...dimensions, ...(bytes ? { bytes: bytes.length } : {}), ...(targetId ? { targetId } : {}) });
    }
    const parentId = Number(attachment.post.post_parent), parent = posts.get(parentId), title = string(attachment.post.post_title).slice(0, 160), alt = (attachment.meta._wp_attachment_image_alt ?? "").slice(0, 300), caption = string(attachment.post.post_excerpt).slice(0, 1000), description = string(attachment.post.post_content).slice(0, 5000);
    const oldTitle = string(current.title), defaultTitle = string(current.label).replace(/\.[^.]+$/, "");
    const priorSource = current.source && typeof current.source === "object" ? current.source as Record<string, unknown> : {};
    const source = { system: "wordpress", attachmentId: String(attachment.id), path: attachment.path, parentId: parentId ? String(parentId) : undefined, parentTitle: parent ? string(parent.post_title).slice(0, 500) : undefined, uploadedBy: users.get(Number(attachment.post.post_author))?.slice(0, 191), uploadedAt: string(attachment.post.post_date).slice(0, 40), title, alt, caption, description, bytes: attachment.bytes.length, ...rootDimensions, variants, ...(Array.isArray(priorSource.attachments) && priorSource.attachments.length ? { attachments: priorSource.attachments } : {}) };
    const next = { ...current, title: !oldTitle || oldTitle === defaultTitle ? title : oldTitle, alt: string(current.alt) || alt, caption: string(current.caption) || caption, description: string(current.description) || description, bytes: Number(current.bytes) || attachment.bytes.length, width: Number(current.width) || rootDimensions.width, height: Number(current.height) || rootDimensions.height, source };
    if (plans.has(targetId)) {
      duplicateTargets.add(targetId);
      const existingPlan = plans.get(targetId)!;
      const existingSource = existingPlan.next.source as Record<string, unknown>;
      const aliases = Array.isArray(existingSource.attachments) ? [...existingSource.attachments as Record<string, unknown>[]] : [];
      const attachmentSource = { attachmentId: source.attachmentId, path: source.path, parentId: source.parentId, parentTitle: source.parentTitle, uploadedBy: source.uploadedBy, uploadedAt: source.uploadedAt, title: source.title, alt: source.alt, caption: source.caption, description: source.description, bytes: source.bytes, width: source.width, height: source.height, variants: source.variants };
      if (source.attachmentId !== existingSource.attachmentId && !aliases.some((item) => item.attachmentId === source.attachmentId)) aliases.push(attachmentSource);
      existingPlan.next = { ...existingPlan.next, source: { ...existingSource, ...(aliases.length ? { attachments: aliases } : {}) } };
      continue;
    }
    plans.set(targetId, { current, next });
  }
  const safePlans = [...plans];
  const changed = safePlans.filter(([, plan]) => stable(plan.current) !== stable(plan.next)).length;
  if (apply) for (const [id, plan] of safePlans) if (stable(plan.current) !== stable(plan.next)) await db.blogMediaAsset.update({ where: { scope_id: { scope: mediaScope(), id } }, data: { metadata: plan.next as never } });
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", importVariants, sourceAttachments: attachments.length, exactSourceFiles: attachmentRows.length, exactUniqueTargets: safePlans.length, changed, unmatched, ambiguousLocalTargets: ambiguous, duplicateSourceTargets: duplicateTargets.size, missingArchive: noArchive, sourceVariants: variantsSeen, exactVariantTargets: variantsMatched, verifiedVariantsImportedOrPlanned: variantsImported }, null, 2));
  await zip.close();
} finally { await db.$disconnect(); }
