import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseWordPressTables, type SqlRow } from "./wordpress-sql.ts";

const publicStatuses = new Set(["publish", "private", "future"]);
const nonContentTypes = new Set([
  "attachment",
  "revision",
  "nav_menu_item",
  "custom_css",
  "wp_global_styles",
  "wp_navigation",
  "wpcode",
  "acf-field",
  "acf-field-group",
  "acf-post-type",
  "acf-taxonomy",
  "acf-ui-options-page",
]);
const text = (value: unknown) => String(value ?? "");
const countBy = (values: readonly string[]) =>
  Object.fromEntries(
    [...new Set(values)]
      .sort()
      .map((value) => [value, values.filter((item) => item === value).length]),
  );
const sourcePath = (post: SqlRow, posts: Map<number, SqlRow>) => {
  const slug = text(post.post_name).trim();
  if (!slug) return post.post_type === "page" ? "/" : null;
  if (post.post_type === "page") {
    const parents = new Set<number>();
    let current = post;
    while (Number(current.post_parent) > 0) {
      const parentId = Number(current.post_parent), parent = posts.get(parentId);
      if (!parent || parent.post_type !== "page" || parents.has(parentId)) return null;
      parents.add(parentId);
      const parentSlug = text(parent.post_name).trim();
      if (!parentSlug) return null;
      current = parent;
    }
    return `/${[...parents].reverse().map((id) => text(posts.get(id)?.post_name).trim()).concat(slug).join("/")}/`;
  }
  return `/${slug}/`;
};
const valuesByPost = (rows: SqlRow[]) => {
  const grouped = new Map<number, SqlRow[]>();
  for (const row of rows) {
    const id = Number(row.post_id);
    grouped.set(id, [...(grouped.get(id) ?? []), row]);
  }
  return grouped;
};
const value = (rows: SqlRow[], key: string) =>
  text(rows.find((row) => row.meta_key === key)?.meta_value);
const contentPatterns = (content: string) => ({
  headingLevels: [...content.matchAll(/<h([1-6])\b/gi)].map((match) =>
    Number(match[1]),
  ),
  shortcodes: [
    ...new Set(
      [...content.matchAll(/\[([a-z][a-z0-9_-]*)\b/gi)].map((match) =>
        match[1].toLowerCase(),
      ),
    ),
  ].sort(),
  hasTable: /<table\b/i.test(content),
  hasEmbed: /<(?:iframe|script|video|audio)\b/i.test(content),
  hasExternalImage: /<img\b[^>]+\bsrc=["']https?:\/\//i.test(content),
});
const seo = (rows: SqlRow[]) => ({
  title: value(rows, "_yoast_wpseo_title") || null,
  description: value(rows, "_yoast_wpseo_metadesc") || null,
  canonical: value(rows, "_yoast_wpseo_canonical") || null,
  robotsNoindex: value(rows, "_yoast_wpseo_meta-robots-noindex") || null,
  openGraphTitle: value(rows, "_yoast_wpseo_opengraph-title") || null,
  openGraphDescription:
    value(rows, "_yoast_wpseo_opengraph-description") || null,
  openGraphImage: value(rows, "_yoast_wpseo_opengraph-image") || null,
  twitterTitle: value(rows, "_yoast_wpseo_twitter-title") || null,
  twitterDescription: value(rows, "_yoast_wpseo_twitter-description") || null,
  twitterImage: value(rows, "_yoast_wpseo_twitter-image") || null,
});
const uploadPaths = (source: string) =>
  [
    ...source.matchAll(
      /(?:https?:)?\/\/[^\s"'<>()]+\/wp-content\/(uploads\/[^\s"'<>()]+)|(?:^|["'(\s])((?:wp-content\/)?uploads\/[^\s"'<>()]+)/gi,
    ),
  ]
    .map((match) => match[1] ?? match[2])
    .filter((path): path is string => !!path)
    .map((path) => path.replace(/^wp-content\//, "").split(/[?#]/, 1)[0]);

export function inventoryWordPressSite(sql: string) {
  const tables = parseWordPressTables(sql, [
    "wp_posts",
    "wp_postmeta",
    "wp_terms",
    "wp_term_taxonomy",
    "wp_term_relationships",
    "wp_options",
    "wp_gf_form",
    "wp_gf_form_meta",
    "wp_redirection_groups",
    "wp_redirection_items",
    "wp_yoast_indexable",
  ]);
  const posts = tables.wp_posts ?? [];
  const postsById = new Map(posts.map((post) => [Number(post.ID), post]));
  const metadata = valuesByPost(tables.wp_postmeta ?? []);
  const attachments = new Map(
    posts
      .filter((post) => post.post_type === "attachment")
      .map((post) => {
        const rows = metadata.get(Number(post.ID)) ?? [];
        return [
          Number(post.ID),
          {
            path: value(rows, "_wp_attached_file") || null,
            alt: value(rows, "_wp_attachment_image_alt") || null,
            title: text(post.post_title) || null,
          },
        ];
      }),
  );
  const terms = new Map(
    (tables.wp_terms ?? []).map((term) => [Number(term.term_id), term]),
  );
  const taxonomies = new Map(
    (tables.wp_term_taxonomy ?? []).map((term) => [
      Number(term.term_taxonomy_id),
      term,
    ]),
  );
  const taxonomyByPost = new Map<
    number,
    { taxonomy: string; id: number; name: string; slug: string }[]
  >();
  for (const relationship of tables.wp_term_relationships ?? []) {
    const postId = Number(relationship.object_id);
    const taxonomy = taxonomies.get(Number(relationship.term_taxonomy_id));
    const term = taxonomy ? terms.get(Number(taxonomy.term_id)) : undefined;
    if (!taxonomy || !term) continue;
    taxonomyByPost.set(postId, [
      ...(taxonomyByPost.get(postId) ?? []),
      {
        taxonomy: text(taxonomy.taxonomy),
        id: Number(term.term_id),
        name: text(term.name),
        slug: text(term.slug),
      },
    ]);
  }
  const publicRecords = posts
    .filter((post) => publicStatuses.has(text(post.post_status)))
    .filter((post) => !nonContentTypes.has(text(post.post_type)))
    .map((post) => {
      const id = Number(post.ID),
        rows = metadata.get(id) ?? [];
      const featuredId = Number(value(rows, "_thumbnail_id"));
      const featured =
        Number.isSafeInteger(featuredId) && featuredId > 0
          ? {
              id: featuredId,
              ...(attachments.get(featuredId) ?? {
                path: null,
                alt: null,
                title: null,
              }),
            }
          : null;
      const mediaPaths = new Set([
        ...uploadPaths(text(post.post_content)),
        ...rows.flatMap((row) => uploadPaths(text(row.meta_value))),
      ]);
      if (featured?.path) mediaPaths.add(featured.path);
      return {
        id,
        type: text(post.post_type),
        status: text(post.post_status),
        path: sourcePath(post, postsById),
        slug: text(post.post_name),
        title: text(post.post_title),
        publishedAt: text(post.post_date),
        modifiedAt: text(post.post_modified),
        contentHash: createHash("sha256")
          .update(text(post.post_content))
          .digest("hex"),
        taxonomy: taxonomyByPost.get(id) ?? [],
        featuredMedia: featured,
        mediaPaths: [...mediaPaths].sort(),
        seo: seo(rows),
        metadataKeys: [
          ...new Set(rows.map((row) => text(row.meta_key))),
        ].sort(),
        contentPatterns: contentPatterns(text(post.post_content)),
      };
    })
    .sort((left, right) => left.path?.localeCompare(right.path ?? "") ?? 0);
  const paths = publicRecords
    .map((record) => record.path)
    .filter((path): path is string => !!path);
  const duplicatePaths = paths.filter(
    (path, index) => paths.indexOf(path) !== index,
  );
  assert.equal(
    new Set(publicRecords.map((record) => record.id)).size,
    publicRecords.length,
    "Duplicate WordPress post IDs",
  );

  return {
    source: {
      postTableRows: posts.length,
      sourceHash: createHash("sha256").update(sql).digest("hex"),
    },
    postTypes: countBy(posts.map((post) => text(post.post_type))),
    postStatuses: countBy(posts.map((post) => text(post.post_status))),
    publicRecords,
    duplicatePaths: [...new Set(duplicatePaths)].sort(),
    taxonomyCounts: countBy(
      (tables.wp_term_taxonomy ?? []).map((term) => text(term.taxonomy)),
    ),
    menus: {
      menuItems: posts.filter((post) => post.post_type === "nav_menu_item")
        .length,
      configuredLocations: (tables.wp_options ?? []).filter((option) =>
        /^theme_mods_/.test(text(option.option_name)),
      ).length,
      items: posts
        .filter((post) => post.post_type === "nav_menu_item")
        .map((post) => {
          const rows = metadata.get(Number(post.ID)) ?? [];
          return {
            id: Number(post.ID),
            title: text(post.post_title),
            type: value(rows, "_menu_item_type"),
            targetId: value(rows, "_menu_item_object_id") || null,
            url: value(rows, "_menu_item_url") || null,
            parentId: value(rows, "_menu_item_menu_item_parent") || null,
          };
        }),
    },
    plugins: {
      gravityForms: (tables.wp_gf_form ?? []).map((form) => ({
        id: Number(form.id),
        title: text(form.title),
        isActive: text(form.is_active) === "1",
      })),
      gravityFormDefinitions: (tables.wp_gf_form_meta ?? []).length,
      redirects: (tables.wp_redirection_items ?? []).map((rule) => ({
        id: Number(rule.id),
        source: text(rule.url),
        target: text(rule.action_data),
        status: text(rule.action_code),
        groupId: Number(rule.group_id),
      })),
      redirectGroups: (tables.wp_redirection_groups ?? []).length,
      yoastIndexables: (tables.wp_yoast_indexable ?? []).length,
    },
  };
}

async function main() {
  const [sqlPath, output] = process.argv.slice(2);
  assert.ok(
    sqlPath && output,
    "Usage: inventory-wordpress-site <sql-export> <output.json>",
  );
  const inventory = inventoryWordPressSite(await readFile(sqlPath, "utf8"));
  await writeFile(
    output,
    JSON.stringify(
      { generatedAt: new Date().toISOString(), ...inventory },
      null,
      2,
    ),
    { flag: "wx" },
  );
  console.log(
    JSON.stringify({
      publicRecords: inventory.publicRecords.length,
      duplicatePaths: inventory.duplicatePaths.length,
      forms: inventory.plugins.gravityForms.length,
      redirects: inventory.plugins.redirects.length,
      output,
    }),
  );
}

if (process.argv[1]?.endsWith("inventory-wordpress-site.ts"))
  main().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Site inventory failed",
    );
    process.exitCode = 1;
  });
