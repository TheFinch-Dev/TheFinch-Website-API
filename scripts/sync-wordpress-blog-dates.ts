import { db } from "../src/lib/db.ts";

const apply = process.argv.slice(2).includes("--apply");
try {
  const rows = await db.wordpressBlogSource.findMany({ where: { sourceSite: "thefinch.design", sourceStatus: "publish", targetPostId: { not: null } }, select: { targetPostId: true, source: true } });
  const plans = rows.flatMap((row) => {
    const post = (row.source as { post?: { post_date_gmt?: unknown; post_date?: unknown } }).post;
    const value = typeof post?.post_date_gmt === "string" && post.post_date_gmt !== "0000-00-00 00:00:00" ? post.post_date_gmt : post?.post_date;
    const date = typeof value === "string" ? new Date(value.replace(" ", "T") + "Z") : null;
    return date && Number.isFinite(date.getTime()) ? [{ id: row.targetPostId!, date }] : [];
  });
  if (apply) for (const plan of plans) await db.blogPost.update({ where: { id: plan.id }, data: { firstPublishedAt: plan.date } });
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", sourcePublished: rows.length, datesMapped: plans.length }));
} finally { await db.$disconnect(); }
