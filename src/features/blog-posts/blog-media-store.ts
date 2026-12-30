import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.ts";
import { z } from "zod";
import { db } from "../../lib/db.ts";
import { requirePermission } from "../../lib/access.ts";
import { sessionUserId } from "../../lib/session.ts";
import { AccessError } from "../../lib/errors.ts";
import { messages as m } from "../../lib/messages.ts";
import { blogMedia } from "./blog-media.ts";
import { enforceRateLimit } from "../../lib/rate-limit.ts";
import { publicMedia } from "./blog-media-index.ts";
import { mediaStorage, publicMediaUrl } from "./blog-media-storage.ts";
export const uploadId =
  /^upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const maxBlogImageBytes = 20 * 1024 * 1024;
export const maxBlogVideoBytes = 100 * 1024 * 1024;
const maxBlogImageBase64Length = 27_962_028;
const mediaVariant = z.object({ name: z.string().max(1024), path: z.string().max(1024), width: z.number().int().positive().max(12000).optional(), height: z.number().int().positive().max(12000).optional(), bytes: z.number().int().nonnegative().optional(), targetId: z.string().regex(uploadId).optional() }).strict();
const wordpressAttachment = z.object({ attachmentId: z.string().max(40), path: z.string().max(1024), parentId: z.string().max(40).optional(), parentTitle: z.string().max(500).optional(), uploadedBy: z.string().max(191).optional(), uploadedAt: z.string().max(40).optional(), title: z.string().max(160).optional(), alt: z.string().max(300).optional(), caption: z.string().max(1000).optional(), description: z.string().max(5000).optional(), bytes: z.number().int().nonnegative().optional(), width: z.number().int().positive().max(12000).optional(), height: z.number().int().positive().max(12000).optional(), variants: z.array(mediaVariant).max(100).default([]) }).strict();
const mediaMime = z.enum([
  "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml",
  "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/zip", "video/mp4",
]);
export const mediaMetadataSchema = z.object({
  id: z.string().regex(uploadId),
  src: z.string(),
  storageKey: z.string().max(1024).refine((value) => !/^https?:\/\//i.test(value) && !value.startsWith("/") && !value.split("/").includes(".."), "Use a relative S3 object key").optional(),
  label: z.string().max(160),
  mime: mediaMime,
  createdAt: z.string(),
  title: z.string().max(160).default(""),
  alt: z.string().max(300).default(""),
  caption: z.string().max(1000).default(""),
  description: z.string().max(5000).default(""),
  folder: z.enum(["uncategorized", "blog", "services", "pages", "solutions", "portfolio", "testimonials", "jobs", "hire-us"]).default("uncategorized"),
  bytes: z.number().int().nonnegative().optional(),
  width: z.number().int().positive().max(12000).optional(),
  height: z.number().int().positive().max(12000).optional(),
  source: z.object({ system: z.literal("wordpress"), attachmentId: z.string().max(40).optional(), path: z.string().max(1024).optional(), parentId: z.string().max(40).optional(), parentTitle: z.string().max(500).optional(), uploadedBy: z.string().max(191).optional(), uploadedAt: z.string().max(40).optional(), title: z.string().max(160).optional(), alt: z.string().max(300).optional(), caption: z.string().max(1000).optional(), description: z.string().max(5000).optional(), bytes: z.number().int().nonnegative().optional(), width: z.number().int().positive().max(12000).optional(), height: z.number().int().positive().max(12000).optional(), variants: z.array(mediaVariant).max(100).default([]), attachments: z.array(wordpressAttachment).max(2000).optional() }).strict().optional(),
});
const metadata = mediaMetadataSchema;
const mediaListQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  q: z.string().trim().max(160).default(""),
  sort: z.enum(["newest", "oldest", "name"]).default("newest"),
  folder: z.enum(["all", "uncategorized", "blog", "services", "pages", "solutions", "portfolio", "testimonials", "jobs", "hire-us"]).default("all"),
});
const mediaMetadataInput = z.object({ title: z.string().trim().max(160), alt: z.string().trim().max(300), caption: z.string().trim().max(1000), description: z.string().trim().max(5000), folder: z.enum(["uncategorized", "blog", "services", "pages", "solutions", "portfolio", "testimonials", "jobs", "hire-us"]) }).partial().strict();
export function decodeImage(raw: unknown) {
  const input = z
    .object({
      filename: z.string().min(1).max(160),
      data: z
        .string()
        .min(4)
        .max(maxBlogImageBase64Length)
        .regex(
          /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
        ),
    })
    .strict()
    .parse(raw);
  const bytes = Buffer.from(input.data, "base64");
  let mime = "";
  if (
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.length >= 24 &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0 &&
    bytes.readUInt32BE(16) <= 12000 &&
    bytes.readUInt32BE(20) <= 12000
  )
    mime = "image/png";
  else if (
    bytes.length >= 4 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255 &&
    bytes.at(-2) === 255 &&
    bytes.at(-1) === 217
  )
    mime = "image/jpeg";
  else if (
    bytes.length >= 16 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP" &&
    bytes.readUInt32LE(4) + 8 === bytes.length
  )
    mime = "image/webp";
  if (!mime || bytes.length > maxBlogImageBytes)
    throw new AccessError(m.imageUploadInvalid, 400, "IMAGE_INVALID");
  return { bytes, mime, label: input.filename };
}
export function decodeMedia(raw: unknown) {
  const input = z.object({ filename: z.string().min(1).max(160), data: z.string().min(4).max(139_810_136).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/) }).strict().parse(raw);
  const bytes = Buffer.from(input.data, "base64");
  const image = (() => { try { return decodeImage(raw); } catch { return null; } })();
  if (image) return image;
  const isMp4 = bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp" && bytes.length <= maxBlogVideoBytes;
  if (!isMp4) throw new AccessError(m.imageUploadInvalid, 400, "MEDIA_INVALID");
  return { bytes, mime: "video/mp4" as const, label: input.filename };
}
export function mediaScope() {
  return createHash("sha256")
    .update(
      JSON.stringify([
        process.cwd(),
        process.env.BLOG_MEDIA_ROOT,
        process.env.BLOG_MEDIA_BACKEND,
        process.env.BLOG_S3_BUCKET,
        process.env.BLOG_S3_REGION,
        process.env.BLOG_S3_PREFIX,
      ]),
    )
    .digest("hex");
}
async function uploads() {
  const store = mediaStorage(),
    ids = (await store.list()).filter((id) => uploadId.test(id)),
    scope = mediaScope();
  const known = await db.$queryRaw<
    { id: string }[]
  >`SELECT id FROM BlogMediaAsset WHERE scope = ${scope}`;
  const existing = new Set(known.map((item) => item.id)),
    current = new Set(ids);
  const missing = ids.filter((id) => !existing.has(id));
  for (let i = 0; i < missing.length; i += 16) {
    const items = await Promise.all(
      missing
        .slice(i, i + 16)
        .map(async (id) =>
          metadata.parse(
            JSON.parse((await store.metadata(id)).toString("utf8")),
          ),
        ),
    );
    if (items.length)
      await db.$executeRaw(
        Prisma.sql`INSERT INTO BlogMediaAsset (scope, id, metadata, createdAt) VALUES ${Prisma.join(items.map((item) => Prisma.sql`(${scope}, ${item.id}, ${JSON.stringify(item)}, ${item.createdAt})`))} ON DUPLICATE KEY UPDATE id = VALUES(id)`,
      );
  }
  const removed = known.filter((item) => !current.has(item.id));
  for (let i = 0; i < removed.length; i += 100)
    await db.$executeRaw(
      Prisma.sql`DELETE FROM BlogMediaAsset WHERE scope = ${scope} AND id IN (${Prisma.join(removed.slice(i, i + 100).map((item) => item.id))})`,
    );
  const rows = await db.$queryRaw<
    { metadata: unknown }[]
  >`SELECT metadata FROM BlogMediaAsset WHERE scope = ${scope}`;
  return rows.map((row) =>
    metadata.parse(
      typeof row.metadata === "string"
        ? JSON.parse(row.metadata)
        : row.metadata,
    ),
  );
}
export async function listMedia(userId: string, raw: unknown = {}) {
  await requirePermission(db, userId, "cms.blog.read");
  const query = mediaListQuery.parse(raw);
  const uploaded = await uploads();
  const wordpressVariantKeys = new Set(
    uploaded.flatMap((item) => {
      const attachmentId = item.source?.attachmentId;
      if (!attachmentId) return [];
      return [
        ...(item.source?.variants ?? []).map(
          (variant) => `${attachmentId}\0${variant.path}`,
        ),
        ...(item.source?.attachments ?? []).flatMap((attachment) =>
          attachment.variants.map(
            (variant) => `${attachment.attachmentId}\0${variant.path}`,
          ),
        ),
      ];
    }),
  );
  const visibleUploads = uploaded.filter((item) => {
      const attachmentId = item.source?.attachmentId;
      return !(
        item.source?.system === "wordpress" &&
        attachmentId &&
        item.source.path &&
        wordpressVariantKeys.has(`${attachmentId}\0${item.source.path}`)
      );
    });
  const attachmentAliases = visibleUploads.flatMap((root) =>
    (root.source?.attachments ?? []).map((attachment) => ({
      id: `wordpress-${attachment.attachmentId}`,
      src: root.src,
      label: attachment.path.split("/").at(-1) || attachment.path,
      mime: root.mime,
      createdAt: attachment.uploadedAt ?? root.createdAt,
      title: attachment.title ?? "",
      alt: attachment.alt ?? "",
      caption: attachment.caption ?? "",
      description: attachment.description ?? "",
      folder: root.folder,
      bytes: attachment.bytes,
      width: attachment.width,
      height: attachment.height,
      source: {
        system: "wordpress" as const,
        attachmentId: attachment.attachmentId,
        path: attachment.path,
        parentId: root.source?.parentId,
        parentTitle: attachment.parentTitle ?? root.source?.parentTitle,
        uploadedBy: attachment.uploadedBy ?? root.source?.uploadedBy,
        uploadedAt: attachment.uploadedAt ?? root.source?.uploadedAt,
        title: attachment.title,
        alt: attachment.alt,
        caption: attachment.caption,
        description: attachment.description,
        bytes: attachment.bytes,
        width: attachment.width,
        height: attachment.height,
        variants: attachment.variants,
      },
      _referenceId: root.id,
    })),
  );
  const catalog = [
    ...visibleUploads.map((item) => ({ ...item, _referenceId: item.id })),
    ...attachmentAliases,
    ...blogMedia.map((item) => ({ ...item, mime: "", createdAt: "", title: item.label, alt: "", caption: "", description: "", folder: "blog" as const })),
  ].filter((item) => {
    const needle = query.q.toLocaleLowerCase();
    const haystack = [item.label, item.title, item.alt, item.caption, item.description].join(" ").toLocaleLowerCase();
    return (query.folder === "all" || item.folder === query.folder) && (!needle || haystack.includes(needle));
  }).sort((left, right) => {
    if (query.sort === "name") return left.label.localeCompare(right.label);
    const order = left.createdAt.localeCompare(right.createdAt);
    return query.sort === "oldest" ? order : -order;
  });
  const pageSize = 25, start = (query.page - 1) * pageSize;
  const items = catalog.slice(start, start + pageSize);
  const uploadIds = [...new Set(items.flatMap((item) =>
    "_referenceId" in item && uploadId.test(item._referenceId) ? [item._referenceId] : [],
  ))];
  const references = uploadIds.length ? await db.$queryRaw<{ mediaId: string; count: bigint }[]>`
    SELECT mediaId, COUNT(*) AS count FROM BlogMediaReference
    WHERE mediaId IN (${Prisma.join(uploadIds)}) GROUP BY mediaId
  ` : [];
  const referenceCounts = new Map(references.map((item) => [item.mediaId, Number(item.count)]));
  return {
    items: items.map((item) => {
      const { _referenceId, ...publicItem } = item as typeof item & { _referenceId?: string };
      return { ...publicItem, publishedReferences: referenceCounts.get(_referenceId ?? item.id) ?? 0 };
    }),
    total: catalog.length,
    page: query.page,
    pageSize,
  };
}
export async function uploadMedia(userId: string, raw: unknown) {
  await requirePermission(db, userId, "cms.blog.edit");
  await enforceRateLimit(db, "blog-upload:" + userId, 30);
  const { bytes, mime, label } = decodeMedia(raw);
  const id = "upload-" + randomUUID(),
    asset = metadata.parse({
      id,
      src: "/blog-media/" + id,
      label,
      mime,
      createdAt: new Date().toISOString(),
      title: label.replace(/\.[^.]+$/, ""),
      folder: "uncategorized",
      bytes: bytes.length,
    });
  await mediaStorage().write(id, bytes, mime, JSON.stringify(asset));
  return asset;
}
export async function updateMediaMetadata(userId: string, id: string, raw: unknown) {
  await requirePermission(db, userId, "cms.blog.edit");
  if (!uploadId.test(id)) throw new AccessError(m.notFound, 404);
  await uploads();
  const asset = await db.blogMediaAsset.findUnique({ where: { scope_id: { scope: mediaScope(), id } } });
  if (!asset) throw new AccessError(m.notFound, 404);
  const updated = metadata.parse({ ...metadata.parse(asset.metadata), ...mediaMetadataInput.parse(raw) });
  await db.blogMediaAsset.update({ where: { scope_id: { scope: mediaScope(), id } }, data: { metadata: updated } });
  return updated;
}
export const updateMediaAlt = updateMediaMetadata;
export async function readMedia(id: string, credential?: string) {
  if (!uploadId.test(id)) throw new AccessError(m.notFound, 404);
  const published = await publicMedia(id);
  if (!published || credential)
    await requirePermission(
      db,
      await sessionUserId(credential),
      "cms.blog.read",
    );
  try {
    const store = mediaStorage();
    const row = await db.blogMediaAsset.findUnique({
      where: { scope_id: { scope: mediaScope(), id } },
      select: { metadata: true },
    });
    const raw = row?.metadata ?? JSON.parse((await store.metadata(id)).toString("utf8"));
    const asset = metadata.parse(typeof raw === "string" ? JSON.parse(raw) : raw);
    if (published && !credential && process.env.BLOG_MEDIA_BACKEND === "s3" && asset.storageKey) {
      const publicUrl = publicMediaUrl(asset.storageKey);
      if (!publicUrl) throw new Error("S3 public media URL is not configured");
      await store.publish(id);
      return new Response(null, { status: 302, headers: { Location: publicUrl, "Cache-Control": "no-store" } });
    }
    if (published && !credential && asset.source?.path) {
      const location = "/wp-content/uploads/" + asset.source.path.split("/").map(encodeURIComponent).join("/");
      return new Response(null, {
        status: 302,
        headers: { Location: location, "Cache-Control": "private, no-store" },
      });
    }
    return new Response(await store.content(id), {
      headers: {
        "Content-Type": asset.mime,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        ...(asset.mime === "image/png" || asset.mime === "image/jpeg" || asset.mime === "image/webp" || asset.mime === "image/gif"
          ? {}
          : { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(asset.label.replace(/[\r\n]/g, ""))}` }),
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new AccessError(m.notFound, 404);
    throw error;
  }
}

export async function readMediaBySourcePath(path: string, credential?: string) {
  const segments = path.split("/");
  if (!path || path.length > 1024 || segments.some((segment) => !segment || segment === "." || segment === ".." || /[\\\\\0?#]/.test(segment)))
    throw new AccessError(m.notFound, 404);
  const matches = (await uploads()).filter((asset) => asset.source?.path === path || asset.source?.attachments?.some((attachment) => attachment.path === path));
  if (matches.length !== 1) throw new AccessError(m.notFound, 404);
  const asset = matches[0];
  const published = await publicMedia(asset.id);
  if (!published)
    await requirePermission(db, await sessionUserId(credential), "cms.blog.read");
  try {
    const bytes = await mediaStorage().content(asset.id);
    return new Response(bytes, {
      headers: {
        "Content-Type": asset.mime,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(bytes.length),
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new AccessError(m.notFound, 404);
    throw error;
  }
}
