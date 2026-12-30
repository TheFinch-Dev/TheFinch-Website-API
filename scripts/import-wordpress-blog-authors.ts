import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { db } from "../src/lib/db.ts";
import { decodeImage } from "../src/features/blog-posts/blog-media-store.ts";
import { mediaStorage } from "../src/features/blog-posts/blog-media-storage.ts";
import { blogContent } from "../src/features/blog-posts/blog-validation.ts";
import { parseWordPressTables } from "./wordpress-sql.ts";

const args = process.argv.slice(2), apply = args.includes("--apply"), run = promisify(execFile);
assert.ok(args.every((value) => value === "--apply"), "Run with --apply after reviewing the dry run.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Import is restricted to local thefinch_dev.");
const archive = "D:\\uploads.zip", sqlExport = "C:\\Users\\admin\\Downloads\\u209947160_HMhrp.sql";
const string = (value: unknown) => typeof value === "string" ? value : String(value ?? "");
const publicFields = new Set(["description", "user_designation", "user_profile_image"]);
try {
  const sql = await readFile(sqlExport, "utf8"), tables = parseWordPressTables(sql, ["wp_posts", "wp_users", "wp_usermeta", "wp_postmeta"]);
  const ids = new Set((tables.wp_posts ?? []).filter((post) => post.post_type === "post" && ["publish", "draft", "private", "future", "auto-draft"].includes(string(post.post_status))).map((post) => Number(post.post_author)));
  const meta = new Map<number, Record<string, string>>();
  for (const row of tables.wp_usermeta ?? []) { const id = Number(row.user_id), key = string(row.meta_key); if (ids.has(id) && publicFields.has(key)) Object.assign(meta.get(id) ?? (meta.set(id, {}), meta.get(id)!), { [key]: string(row.meta_value) }); }
  const attachmentPaths = new Map((tables.wp_postmeta ?? []).filter((row) => string(row.meta_key) === "_wp_attached_file").map((row) => [Number(row.post_id), string(row.meta_value)]));
  const listed = await run("tar", ["-tf", archive], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
  const entries = listed.stdout.split(/\r?\n/).filter(Boolean), choose = (path: string) => entries.find((entry) => entry === `development/wp-content/uploads/${path}`) ?? entries.find((entry) => entry === `wp-content/uploads/${path}`);
  let authors = 0, avatars = 0, linkedPosts = 0, missingAvatars = 0;
  const sourceToAuthor = new Map<number, string>();
  for (const user of (tables.wp_users ?? []).filter((row) => ids.has(Number(row.ID)))) {
    const wordpressId = Number(user.ID), profile = meta.get(wordpressId) ?? {}, name = string(user.display_name).trim() || string(user.user_login).trim();
    const email = string(user.user_email).trim().toLowerCase();
    assert.ok(name && email, `WordPress author ${wordpressId} is missing a display name or email.`);
    const bio = [profile.user_designation?.trim(), profile.description?.trim()].filter(Boolean).join("\n\n");
    let author = apply
      ? await db.blogAuthor.upsert({ where: { wordpressId }, create: { wordpressId, name: name.slice(0, 120), email, bio }, update: { name: name.slice(0, 120), email, bio }, select: { id: true, photoUrl: true } })
      : await db.blogAuthor.findUnique({ where: { wordpressId }, select: { id: true, photoUrl: true } });
    const attachmentId = Number(profile.user_profile_image), path = attachmentPaths.get(attachmentId), entry = path ? choose(path) : undefined;
    if (apply && author && !author.photoUrl && entry) {
      const extracted = await run("tar", ["-xOf", archive, entry], { encoding: "buffer", maxBuffer: 24 * 1024 * 1024, windowsHide: true }).catch((error: { stdout?: Buffer }) => ({ stdout: error.stdout ?? Buffer.alloc(0) }));
      const image = decodeImage({ filename: basename(path), data: extracted.stdout.toString("base64") });
      const id = `upload-${randomUUID()}`, photoUrl = `/blog-media/${id}`;
      await mediaStorage().write(id, image.bytes, image.mime, JSON.stringify({ id, src: photoUrl, label: image.label, mime: image.mime, createdAt: new Date().toISOString() }));
      author = await db.blogAuthor.update({ where: { id: author.id }, data: { photoUrl }, select: { id: true, photoUrl: true } }); avatars++;
    } else if (attachmentId && !entry) missingAvatars++;
    if (author) sourceToAuthor.set(wordpressId, author.id); authors++;
  }
  for (const source of await db.wordpressBlogSource.findMany({ where: { sourceSite: "thefinch.design", targetPostId: { not: null } }, select: { sourceId: true, targetPostId: true, source: true } })) {
    const sourcePost = (source.source as { post?: { post_author?: unknown } }).post, authorId = sourcePost ? sourceToAuthor.get(Number(sourcePost.post_author)) : undefined;
    if (!authorId || !source.targetPostId) continue;
    const author = await db.blogAuthor.findUniqueOrThrow({ where: { id: authorId }, select: { id: true, name: true, photoUrl: true, bio: true } });
    const post = await db.blogPost.findUniqueOrThrow({ where: { id: source.targetPostId }, select: { id: true, authorId: true, draft: true } });
    if (post.authorId) continue;
    const draft = blogContent.parse(post.draft); draft.authorId = author.id; draft.author = author.name; draft.authorProfile = author;
    if (apply) await db.blogPost.update({ where: { id: post.id }, data: { authorId: author.id, draft, version: { increment: 1 } } });
    linkedPosts++;
  }
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", authors, avatars, linkedPosts, missingAvatars }, null, 2));
} finally { await db.$disconnect(); }
