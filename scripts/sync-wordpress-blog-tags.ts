import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

const apply = process.argv.slice(2).includes("--apply");
assert.deepEqual(
  process.argv.slice(2),
  apply ? ["--apply"] : [],
  "Use no arguments for a dry run or --apply.",
);
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "Sync is restricted to local thefinch_dev.",
);
try {
  const sources = await db.wordpressBlogSource.findMany({
    where: { sourceSite: "thefinch.design", targetPostId: { not: null } },
    include: {
      targetPost: {
        select: {
          id: true,
          draft: true,
          createdById: true,
          publishedRevision: true,
        },
      },
    },
  });
  let postsWithTags = 0,
    tagAssignments = 0,
    draftsUpdated = 0,
    publishedSnapshotsUpdated = 0;
  for (const source of sources) {
    if (!source.targetPost) continue;
    const taxonomy = (source.source as { taxonomy?: unknown[] }).taxonomy ?? [];
    const tags = [
      ...new Set(
        taxonomy.flatMap((value) => {
          if (!value || typeof value !== "object") return [];
          const item = value as {
            taxonomy?: { taxonomy?: unknown };
            term?: { name?: unknown };
          };
          const name =
            typeof item.term?.name === "string" ? item.term.name.trim() : "";
          return item.taxonomy?.taxonomy === "post_tag" && name
            ? [name.slice(0, 50)]
            : [];
        }),
      ),
    ].slice(0, 30);
    if (!tags.length) continue;
    postsWithTags++;
    tagAssignments += tags.length;
    const draft = blogContent.parse(source.targetPost.draft);
    const published = source.targetPost.publishedRevision
      ? blogContent.parse(source.targetPost.publishedRevision.content)
      : null;
    const updateDraft = JSON.stringify(draft.tags) !== JSON.stringify(tags);
    const updatePublished =
      published && JSON.stringify(published.tags) !== JSON.stringify(tags);
    if (!updateDraft && !updatePublished) continue;
    if (apply)
      await db.$transaction(async (tx) => {
        if (updateDraft)
          await tx.blogPost.update({
            where: { id: source.targetPost!.id },
            data: { draft: { ...draft, tags }, version: { increment: 1 } },
          });
        if (updatePublished && published) {
          const revision = await tx.blogRevision.create({
            data: {
              postId: source.targetPost!.id,
              actorId: source.targetPost!.createdById,
              content: { ...published, tags },
            },
          });
          await tx.blogPost.update({
            where: { id: source.targetPost!.id },
            data: {
              publishedRevisionId: revision.id,
              version: { increment: 1 },
            },
          });
        }
      });
    if (updateDraft) draftsUpdated++;
    if (updatePublished) publishedSnapshotsUpdated++;
  }
  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        sources: sources.length,
        postsWithTags,
        tagAssignments,
        draftsUpdated,
        publishedSnapshotsUpdated,
      },
      null,
      2,
    ),
  );
} finally {
  await db.$disconnect();
}
