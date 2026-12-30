import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { db } from "../src/lib/db.ts";
import { createSection } from "../src/features/blog-posts/blog-builder.ts";
import { convertArticle } from "../src/features/blog-posts/blog-import.ts";
import { pageContent } from "../src/features/blog-posts/blog-validation.ts";
import {
  convertWordPressService,
  parseAcfBlocks,
  wordPressAttachmentMap,
} from "../src/features/services/wordpress-import.ts";
import { parseWordPressTables, type SqlRow } from "./wordpress-sql.ts";

const [mode, source, kindArgument] = process.argv.slice(2);
const kindFilter = kindArgument?.startsWith("--kind=") ? kindArgument.slice("--kind=".length).toLowerCase() : undefined;
assert.ok(mode === "--dry-run" || mode === "--apply", "Usage: import-wordpress-pages <--dry-run|--apply> <sql-export> [--kind=solution]");
assert.ok(source, "Provide the WordPress SQL export path.");
assert.ok(!kindArgument || (kindFilter && Object.hasOwn({ page: 1, solution: 1, portfolio: 1, job: 1, testimonial: 1, "hire-us": 1, hire_us: 1 }, kindFilter)), "Unsupported kind filter.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Import is restricted to local thefinch_dev.");
const kinds = { page: "PAGE", solution: "SOLUTION", portfolio: "PORTFOLIO", job: "JOB", testimonial: "TESTIMONIAL", "hire-us": "HIRE_US", hire_us: "HIRE_US" } as const;
const text = (value: unknown) => String(value ?? "");
const meta = (rows: SqlRow[], key: string) => text(rows.find((row) => row.meta_key === key)?.meta_value).trim();
const keptMeta = (rows: SqlRow[]) => rows.filter((row) => !/(?:password|secret|token|api[_-]?key|smtp)/i.test(text(row.meta_key))).map((row) => ({ meta_key: text(row.meta_key), meta_value: text(row.meta_value) }));
function restoreSourceImageAlt(draft: unknown, altByPath: Map<string, string>) {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) return { content: draft, count: 0 };
  const content = JSON.parse(JSON.stringify(draft)) as Record<string, unknown>;
  let count = 0;
  if (!Array.isArray(content.sections)) return { content, count };
  for (const section of content.sections) {
    if (!section || typeof section !== "object" || !Array.isArray((section as Record<string, unknown>).columns)) continue;
    for (const column of (section as { columns: unknown[] }).columns) {
      if (!column || typeof column !== "object" || !Array.isArray((column as Record<string, unknown>).blocks)) continue;
      for (const block of (column as { blocks: unknown[] }).blocks) {
        if (!block || typeof block !== "object") continue;
        const value = block as { type?: unknown; data?: Record<string, unknown> };
        if (value.type !== "image" || !value.data || text(value.data.alt).trim()) continue;
        try {
          const alt = altByPath.get(new URL(text(value.data.src)).pathname)?.trim();
          if (alt) { value.data.alt = alt.slice(0, 300); count++; }
        } catch { /* An unresolved or invalid source path stays unchanged for review. */ }
      }
    }
  }
  return { content, count };
}
function pathFor(post: SqlRow, posts: Map<number, SqlRow>) { const slug = text(post.post_name).trim(); if (!slug) return post.post_type === "page" ? "/" : null; if (post.post_type !== "page") return `/${slug}/`; const ids: number[] = [], seen = new Set<number>(); let current = post; while (Number(current.post_parent) > 0) { const id = Number(current.post_parent), parent = posts.get(id); if (!parent || parent.post_type !== "page" || seen.has(id) || !text(parent.post_name).trim()) return null; seen.add(id); ids.push(id); current = parent; } return `/${ids.reverse().map((id) => text(posts.get(id)?.post_name).trim()).concat(slug).join("/")}/`; }

const tables = parseWordPressTables(await readFile(source, "utf8"), ["wp_posts", "wp_postmeta"]), posts = tables.wp_posts ?? [], byId = new Map(posts.map((post) => [Number(post.ID), post])), metaByPost = new Map<number, SqlRow[]>();
for (const row of tables.wp_postmeta ?? []) metaByPost.set(Number(row.post_id), [...(metaByPost.get(Number(row.post_id)) ?? []), row]);
const attachments = wordPressAttachmentMap(posts, tables.wp_postmeta ?? []), sourceAltByPath = new Map<string, string>();
for (const attachment of attachments.values()) if (attachment.alt.trim()) try { sourceAltByPath.set(new URL(attachment.url).pathname, attachment.alt); } catch { /* Invalid source URLs cannot provide alt metadata. */ }
const contentTypes = new Set(Object.keys(kinds));
const paths = new Map<string, number[]>();
for (const post of posts.filter((post) => contentTypes.has(text(post.post_type)) && ["publish", "private", "future"].includes(text(post.post_status)))) { const path = pathFor(post, byId); if (path) paths.set(path, [...(paths.get(path) ?? []), Number(post.ID)]); }
const actor = await db.user.findFirst({ where: { status: "ACTIVE", assignments: { some: { role: { permissions: { some: { permissionKey: "cms.page.edit" } } } } } }, select: { id: true } });
if (mode === "--apply") assert.ok(actor, "An active Page editor is required.");
const candidates = posts.filter((item) => Object.hasOwn(kinds, text(item.post_type)) && (!kindFilter || text(item.post_type) === kindFilter) && ["publish", "private", "future"].includes(text(item.post_status)));
let created = 0, unchanged = 0, invalid = 0, sourceAltUpdates = 0; const reviewSources: { sourceId: number; path: string; reason: string }[] = [];
const retainForReview = async (sourceId: number, post: SqlRow, sourceHash: string, sourceData: Record<string, unknown>) => { reviewSources.push({ sourceId, path: String(sourceData.path), reason: String(sourceData.importError ?? "review_required") }); if (mode === "--apply") await db.wordpressPageSource.upsert({ where: { sourceSite_sourceId: { sourceSite: "thefinch.design", sourceId } }, update: { sourceStatus: text(post.post_status), sourceHash, source: sourceData }, create: { sourceSite: "thefinch.design", sourceId, sourceType: text(post.post_type), sourceStatus: text(post.post_status), sourceHash, source: sourceData } }); };
for (const post of candidates) {
  const sourceId = Number(post.ID), path = pathFor(post, byId), kind = kinds[text(post.post_type) as keyof typeof kinds], rows = metaByPost.get(sourceId) ?? [];
  if (!path || !kind) { invalid++; continue; }
  const sourceHash = createHash("sha256").update(JSON.stringify({ post, metadata: keptMeta(rows), path })).digest("hex"), collisionIds = (paths.get(path) ?? []).filter((id) => id !== sourceId), acfBlocks = parseAcfBlocks(text(post.post_content)), sourceData = { post, metadata: keptMeta(rows), path, collisionIds };
  const existing = await db.wordpressPageSource.findUnique({ where: { sourceSite_sourceId: { sourceSite: "thefinch.design", sourceId } } });
  const existingReason = existing?.source && typeof existing.source === "object" && !Array.isArray(existing.source) && "importError" in existing.source && typeof existing.source.importError === "string" ? existing.source.importError : undefined;
  const heldEmptyPortfolio = kind === "PORTFOLIO" && !text(post.post_content).trim();
  const heldEmptyTestimonial = kind === "TESTIMONIAL" && !text(post.post_content).trim();
  const deterministicHold = existingReason === "source_path_collision" || existingReason === "reserved_frontend_path" || heldEmptyPortfolio || heldEmptyTestimonial;
  if (existing?.sourceHash === sourceHash && (existing.targetPageId || deterministicHold)) {
    if (kind === "PORTFOLIO" && existing.targetPageId) {
      const target = await db.cmsPage.findUnique({ where: { id: existing.targetPageId }, select: { draft: true, version: true, publishedRevisionId: true } });
      if (target?.version === 0 && !target.publishedRevisionId) {
        const repaired = restoreSourceImageAlt(target.draft, sourceAltByPath);
        if (repaired.count) {
          sourceAltUpdates += repaired.count;
          if (mode === "--apply") await db.cmsPage.update({ where: { id: existing.targetPageId }, data: { draft: pageContent.parse(repaired.content), version: { increment: 1 } } });
        }
      }
    }
    unchanged++;
    if (!existing.targetPageId) {
      const retained = existing.source;
      const importError = retained && typeof retained === "object" && !Array.isArray(retained) && "importError" in retained && typeof retained.importError === "string" ? retained.importError : "review_required";
      reviewSources.push({ sourceId, path, reason: importError });
    }
    continue;
  }
  if (collisionIds.length || path === "/blog/" || existing?.targetPageId) { await retainForReview(sourceId, post, sourceHash, { ...sourceData, importError: collisionIds.length ? "source_path_collision" : path === "/blog/" ? "reserved_frontend_path" : "existing_local_page" }); continue; }
  let content, conversion: Record<string, unknown> = { format: "html" };
  if (kind === "TESTIMONIAL" && !text(post.post_content).trim()) {
    const sourceQuote = meta(rows, "testimonial_content"), escapedQuote = sourceQuote.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
    const converted = convertArticle({ format: "html", source: `<blockquote>${escapedQuote}</blockquote>` });
    const section = createSection("blank"), attribution = [text(post.post_title).trim(), meta(rows, "testimonial_position")].filter(Boolean).join(" · ");
    for (const block of converted.blocks) if (block.type === "quote" && attribution) block.data.caption = attribution;
    section.columns = [{ id: crypto.randomUUID(), blocks: converted.blocks }];
    content = pageContent.parse({ schemaVersion: 2, title: text(post.post_title).trim().slice(0, 200) || meta(rows, "testimonial_name").slice(0, 200) || `Imported testimonial ${sourceId}`, excerpt: meta(rows, "testimonial_position").slice(0, 600), featuredImage: null, seoTitle: meta(rows, "_yoast_wpseo_title").slice(0, 200), metaDescription: meta(rows, "_yoast_wpseo_metadesc").slice(0, 320), focusKeyphrase: meta(rows, "_yoast_wpseo_focuskw").slice(0, 200), sections: converted.blocks.length ? [section] : [] });
    conversion = { format: "wordpress-testimonial-review", mappedFields: ["testimonial_content", "post_title", "testimonial_position"], reviewRequired: true, mediaFieldsRetained: true };
  } else if (kind === "PORTFOLIO" && !text(post.post_content).trim()) {
    content = pageContent.parse({ schemaVersion: 2, title: text(post.post_title).trim().slice(0, 200) || `Imported portfolio ${sourceId}`, excerpt: text(post.post_excerpt).slice(0, 600), featuredImage: null, seoTitle: meta(rows, "_yoast_wpseo_title").slice(0, 200), metaDescription: meta(rows, "_yoast_wpseo_metadesc").slice(0, 320), focusKeyphrase: meta(rows, "_yoast_wpseo_focuskw").slice(0, 200), sections: [] });
    conversion = { format: "empty-source-body-review", reviewRequired: true, sourceFieldsRetained: true };
  } else try {
    const converted = convertArticle({ format: "html", source: text(post.post_content) });
    const section = createSection("blank");
    section.columns = [{ id: crypto.randomUUID(), blocks: converted.blocks.filter((block) => block.id !== converted.titleBlockId) }];
    content = pageContent.parse({ schemaVersion: 2, title: text(post.post_title).trim().slice(0, 200) || converted.suggestedTitle || `Imported page ${sourceId}`, excerpt: text(post.post_excerpt).slice(0, 600), featuredImage: null, seoTitle: meta(rows, "_yoast_wpseo_title").slice(0, 200), metaDescription: meta(rows, "_yoast_wpseo_metadesc").slice(0, 320), focusKeyphrase: meta(rows, "_yoast_wpseo_focuskw").slice(0, 200), sections: section.columns[0].blocks.length ? [section] : [] });
  } catch (error) {
    if (!acfBlocks.length) { invalid++; await retainForReview(sourceId, post, sourceHash, { ...sourceData, importError: error instanceof Error ? error.message.slice(0, 200) : "content_conversion_failed" }); continue; }
    try {
      const converted = convertWordPressService({ post, meta: rows, termIds: [] }, attachments), { author: _author, authorId: _authorId, authorProfile: _authorProfile, categories: _categories, slug: _slug, sidebarOverride: _sidebarOverride, tags: _tags, ...page } = converted.content;
      content = pageContent.parse({ ...page, schemaVersion: 2 });
      conversion = { format: "acf", blocks: acfBlocks.map((block) => block.name), unmappedFields: converted.unmappedFields };
    } catch (fallbackError) { invalid++; await retainForReview(sourceId, post, sourceHash, { ...sourceData, importError: fallbackError instanceof Error ? fallbackError.message.slice(0, 200) : "acf_content_conversion_failed" }); continue; }
  }
  if (mode === "--dry-run") { created++; continue; }
  const page = await db.cmsPage.create({ data: { kind, title: content.title, path, draft: content, createdById: actor!.id } });
  await db.wordpressPageSource.upsert({ where: { sourceSite_sourceId: { sourceSite: "thefinch.design", sourceId } }, update: { sourceStatus: text(post.post_status), sourceHash, source: { ...sourceData, conversion }, targetPageId: page.id }, create: { sourceSite: "thefinch.design", sourceId, sourceType: text(post.post_type), sourceStatus: text(post.post_status), sourceHash, source: { ...sourceData, conversion }, targetPageId: page.id } });
  created++;
}
console.log(JSON.stringify({ mode, candidates: candidates.length, createdDrafts: created, unchanged, sourceAltUpdates, reviewRequired: reviewSources, invalid, published: 0 }));
await db.$disconnect();
