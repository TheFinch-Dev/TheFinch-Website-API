import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

const apply = process.argv.slice(2).includes("--apply");
assert.ok(
  process.argv.slice(2).length === 0 ||
    (process.argv.slice(2).length === 1 && apply),
  "Use no argument or --apply.",
);

try {
  const posts = await db.blogPost.findMany({
    where: { publishedRevisionId: { not: null }, authorId: { not: null } },
    include: { author: true, publishedRevision: true },
  });
  const plans = posts.flatMap((post) => {
    if (!post.author || !post.publishedRevision) return [];
    const raw = structuredClone(post.publishedRevision.content) as Record<
      string,
      unknown
    >;
    if (raw.authorProfile && typeof raw.authorProfile === "object") {
      const profile = raw.authorProfile as Record<string, unknown>;
      raw.authorProfile = {
        id: profile.id,
        name: profile.name,
        photoUrl: profile.photoUrl,
        bio: profile.bio,
      };
    }
    const content = blogContent.parse(raw);
    const authorProfile = {
      id: post.author.id,
      name: post.author.name,
      photoUrl: post.author.photoUrl,
      bio: post.author.bio,
    };
    return [
      {
        post,
        content: {
          ...content,
          authorId: post.author.id,
          author: post.author.name,
          authorProfile,
        },
      },
    ];
  });
  if (apply)
    for (const plan of plans)
      await db.$transaction(async (tx) => {
        const revision = await tx.blogRevision.create({
          data: {
            postId: plan.post.id,
            actorId: plan.post.createdById,
            content: plan.content,
          },
        });
        await tx.blogPost.update({
          where: { id: plan.post.id },
          data: { publishedRevisionId: revision.id, version: { increment: 1 } },
        });
      });
  console.log(
    JSON.stringify({
      mode: apply ? "apply" : "dry-run",
      published: posts.length,
      snapshotsToUpdate: plans.length,
      updated: apply ? plans.length : 0,
    }),
  );
} finally {
  await db.$disconnect();
}
