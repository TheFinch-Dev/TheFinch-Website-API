import { db } from "../src/lib/db.ts";
import { cleanContent } from "../src/features/blog-posts/blog-render.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";

const html = `<a href="https://www.statista.com/statistics/259329/ios-and-android-app-user-retention-rate/" rel="nofollow"><img src="https://www.statista.com/graphic/1/259329/ios-and-android-app-user-retention-rate.jpg" alt="Statistic: Retention rate on day 30 of mobile app installs worldwide in 3rd quarter 2023, by category | Statista" style="width:100%;height:auto;max-width:1000px"></a><br>Find more statistics at <a href="https://www.statista.com" rel="nofollow">Statista</a>`;

try {
  const source = await db.wordpressBlogSource.findUniqueOrThrow({ where: { sourceSite_sourceId: { sourceSite: "thefinch.design", sourceId: 8284 } }, select: { targetPostId: true } });
  const post = await db.blogPost.findUniqueOrThrow({ where: { id: source.targetPostId! }, select: { draft: true } });
  const content = blogContent.parse(post.draft);
  let replaced = 0;
  for (const section of content.sections) for (const column of section.columns) for (const block of column.blocks)
    if (block.type === "image" && block.data.unresolvedSource?.includes("statista.com/graphic/1/259329")) { Object.assign(block, { type: "html", data: { html } }); replaced++; }
  if (replaced !== 1) throw new Error("Expected one Statista image block");
  await db.blogPost.update({ where: { id: source.targetPostId! }, data: { draft: cleanContent(content), version: { increment: 1 } } });
  console.log(JSON.stringify({ sourceId: 8284, replaced }));
} finally { await db.$disconnect(); }
