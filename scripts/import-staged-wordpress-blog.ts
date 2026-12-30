import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { createSection, emptyBlog } from "../src/features/blog-posts/blog-builder.ts";
import { convertArticle } from "../src/features/blog-posts/blog-import.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

assert.deepEqual(process.argv.slice(2), ["--apply"], "Run with --apply to create Blog drafts.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "Import is restricted to the local thefinch_dev database.",
);
const string = (value: unknown) => typeof value === "string" ? value : String(value ?? "");
const slug = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 160);
async function uniqueSlug(value: string, sourceId: number) {
  const base = value || `imported-${sourceId}`;
  if (!(await db.blogPost.findUnique({ where: { slug: base }, select: { id: true } }))) return base;
  const suffix = `-${sourceId}`;
  return `${base.slice(0, 160 - suffix.length).replace(/-$/, "")}${suffix}`;
}
const metadata = (source: Record<string, unknown>, key: string) => (Array.isArray(source.metadata) ? source.metadata : []).filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && (item as Record<string, unknown>).meta_key === key).map((item) => string(item.meta_value)).find(Boolean) ?? "";

async function categories(source: Record<string, unknown>, actor: string) {
  const values = Array.isArray(source.taxonomy) ? source.taxonomy : [];
  const result = [] as { id: string; name: string; slug: string }[];
  for (const value of values) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>, tax = item.taxonomy as Record<string, unknown> | null, term = item.term as Record<string, unknown> | null;
    if (!tax || tax.taxonomy !== "category" || !term) continue;
    const name = string(term.name).trim(), key = slug(string(term.slug) || name);
    if (!name || !key || result.some((entry) => entry.slug === key)) continue;
    const category = await db.blogCategory.upsert({ where: { slug: key }, update: {}, create: { name: name.slice(0, 80), slug: key.slice(0, 100), createdById: actor }, select: { id: true, name: true, slug: true } });
    result.push(category);
  }
  return result;
}

try {
  const actor = await db.user.findFirst({ where: { status: "ACTIVE", assignments: { some: { role: { permissions: { some: { permissionKey: "cms.blog.edit" } } } } } }, select: { id: true } });
  assert.ok(actor, "An active CMS editor is required for the import.");
  const sources = await db.wordpressBlogSource.findMany({ where: { sourceSite: "thefinch.design", targetPostId: null }, orderBy: { sourceId: "asc" } });
  assert.ok(sources.length, "No unstaged WordPress Blog records are available.");
  let imported = 0, imageReview = 0;
  for (const sourceRow of sources) {
    const source = sourceRow.source as Record<string, unknown>, post = source.post as Record<string, unknown>;
    assert.ok(post && typeof post === "object", `Source ${sourceRow.sourceId} has no post record.`);
    let converted: Pick<ReturnType<typeof convertArticle>, "blocks" | "suggestedTitle" | "titleBlockId" | "issues">;
    try {
      converted = convertArticle({ format: "html", source: string(post.post_content) });
    } catch {
      converted = { blocks: [], suggestedTitle: "", titleBlockId: null, issues: [] };
    }
    const title = string(post.post_title).trim().slice(0, 200) || converted.suggestedTitle || `Imported post ${sourceRow.sourceId}`;
    const section = createSection("blank");
    section.columns = [{ id: crypto.randomUUID(), blocks: converted.blocks.filter((block) => block.id !== converted.titleBlockId) }];
    const value = blogContent.parse({ ...emptyBlog(), title, slug: await uniqueSlug(slug(string(post.post_name) || title), sourceRow.sourceId), excerpt: string(post.post_excerpt).slice(0, 600), author: "TheFinch", seoTitle: metadata(source, "_yoast_wpseo_title").slice(0, 200), metaDescription: metadata(source, "_yoast_wpseo_metadesc").slice(0, 320), focusKeyphrase: metadata(source, "_yoast_wpseo_focuskw").slice(0, 200), categories: await categories(source, actor.id), sections: [section] });
    const postRecord = await db.blogPost.create({ data: { title: value.title, slug: value.slug, draft: value, createdById: actor.id, position: imported + 1 } });
    await db.wordpressBlogSource.update({ where: { sourceSite_sourceId: { sourceSite: sourceRow.sourceSite, sourceId: sourceRow.sourceId } }, data: { targetPostId: postRecord.id } });
    imported++;
    imageReview += converted.issues.filter((issue) => issue.code === "IMAGE_REVIEW").length;
  }
  console.log(JSON.stringify({ importedDrafts: imported, imageReviewIssues: imageReview, published: 0 }));
} finally {
  await db.$disconnect();
}
