import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db } from "../src/lib/db.ts";
import {
  changeBlog,
  publicBlog,
  saveBlogDraft,
} from "../src/features/blog-posts/service.ts";
import { resetTestDatabase, seedTestRoles, testUser } from "./data.ts";

test("Blog draft retries are unique, versioned and independent of live and scheduled revisions", async () => {
  await resetTestDatabase();
  try {
    await seedTestRoles();
    const editor = await testUser("CMS_MANAGER");
    const other = await testUser("CMS_MANAGER");
    const publisher = await testUser("SUPER_ADMIN");
    const creationKey = randomUUID();
    const content = {
      title: "Autosave test",
      slug: "autosave-test",
      author: "Editorial team",
      excerpt: "",
      featuredImage: null,
      seoTitle: "",
      metaDescription: "",
      blocks: [{ type: "paragraph", data: { text: "Published body" } }],
    };
    const create = () =>
      saveBlogDraft(editor.id, undefined, { version: 0, creationKey, content });
    const [a, b] = await Promise.all([create(), create()]);
    assert.equal(a.id, b.id);
    assert.equal(await db.blogPost.count({ where: { creationKey } }), 1);
    assert.equal(
      await db.auditEvent.count({
        where: { target: a.id, action: "blog.draft_saved" },
      }),
      1,
    );
    // Bypass the service lock to independently verify the unique index.
    await assert.rejects(
      db.blogPost.create({
        data: {
          title: "Duplicate",
          slug: "different-slug",
          createdById: editor.id,
          creationKey,
          draft: content,
        },
      }),
      { code: "P2002" },
    );
    const independent = await saveBlogDraft(other.id, undefined, {
      version: 0,
      creationKey,
      content: { ...content, slug: "other-author" },
    });
    assert.notEqual(independent.id, a.id);
    const read = () => db.blogPost.findUniqueOrThrow({ where: { id: a.id } });
    const retry = await saveBlogDraft(editor.id, undefined, {
      version: 0,
      creationKey,
      content: { ...content, title: "Typed after lost response" },
    });
    assert.equal(retry.id, a.id);
    assert.ok("replayed" in retry && retry.replayed);
    assert.equal((await read()).title, content.title);
    await changeBlog(publisher.id, a.id, "publish", { version: a.version });
    const live = await read();
    assert.ok(live.publishedRevisionId);
    const update = (
      version: number,
      title: string,
      confirmScheduleCancellation = false,
    ) =>
      saveBlogDraft(editor.id, a.id, {
        version,
        content: { ...content, title },
        confirmScheduleCancellation,
      });
    const next = await update(live.version, "Draft only");
    await assert.rejects(update(live.version, "Stale tab"), {
      code: "VERSION_CONFLICT",
    });
    assert.equal((await read()).title, "Draft only");
    assert.equal((await read()).publishedRevisionId, live.publishedRevisionId);
    const publicPost = await publicBlog(content.slug);
    assert.ok("content" in publicPost);
    assert.equal(publicPost.content.title, content.title);
    await changeBlog(publisher.id, a.id, "schedule", {
      version: next.version,
      scheduledAt: new Date(Date.now() + 3600000).toISOString(),
    });
    const scheduled = await read();
    assert.ok(scheduled.scheduledAt);
    await assert.rejects(update(scheduled.version, "No confirmation"), {
      code: "SCHEDULE_CONFIRMATION_REQUIRED",
    });
    assert.deepEqual(await read(), scheduled);
    await update(scheduled.version, "Confirmed edit", true);
    const final = await read();
    assert.equal(final.scheduledAt, null);
    assert.equal(final.publishedRevisionId, live.publishedRevisionId);
    assert.equal(final.title, "Confirmed edit");
  } finally {
    await resetTestDatabase();
    await db.$disconnect();
  }
});
