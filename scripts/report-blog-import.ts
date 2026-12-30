import { db } from "../src/lib/db.ts";

try {
  console.log(JSON.stringify({
    posts: await db.blogPost.count(),
    sourceRecords: await db.wordpressBlogSource.count(),
    linkedSources: await db.wordpressBlogSource.count({ where: { targetPostId: { not: null } } }),
    unlinkedSources: await db.wordpressBlogSource.count({ where: { targetPostId: null } }),
    published: await db.blogPost.count({ where: { publishedRevisionId: { not: null } } }),
  }));
} finally {
  await db.$disconnect();
}
