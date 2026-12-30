import assert from "node:assert/strict";
import { test } from "node:test";
import { db } from "../src/lib/db.ts";
import { resetTestDatabase, seedTestRoles, testUser } from "./data.ts";
import { getAuthor, listAuthors, saveAuthor } from "../src/features/blog-posts/authors.ts";
import { saveBlogDraft } from "../src/features/blog-posts/service.ts";

test("Blog authors are independent editorial profiles", async () => {
  await resetTestDatabase();
  await seedTestRoles();
  try {
    const editor = await testUser("CMS_EDITOR"), sales = await testUser("SALESPERSON");
    const author = await saveAuthor(editor.id, undefined, { name: "Ari Finch", email: "ari@example.test", photoUrl: "https://images.example.test/ari.jpg", bio: "Design writer." });
    assert.equal(author.name, "Ari Finch");
    assert.equal(await db.user.count({ where: { email: author.email } }), 0);
    assert.equal((await listAuthors(editor.id, {})).total, 1);
    await assert.rejects(listAuthors(sales.id, {}));
    await assert.rejects(saveAuthor(editor.id, undefined, { name: "Duplicate", email: author.email }), /already uses/i);
    const updated = await saveAuthor(editor.id, author.id, { name: author.name, email: author.email, photoUrl: "", bio: "Updated bio.", version: author.version });
    assert.equal((await getAuthor(editor.id, author.id)).bio, "Updated bio.");
    const post = await saveBlogDraft(editor.id, undefined, { version: 0, content: { title: "Author snapshot", slug: "author-snapshot", author: "Ignored by selected profile", authorId: updated.id, excerpt: "", featuredImage: null, seoTitle: "", metaDescription: "", blocks: [{ type: "paragraph", data: { text: "Draft" } }] } });
    const draft = await db.blogPost.findUniqueOrThrow({ where: { id: post.id } });
    assert.equal(draft.authorId, updated.id);
    const content = draft.draft as { author: string; authorProfile: { name: string; bio: string } };
    assert.equal(content.author, "Ari Finch");
    assert.equal(content.authorProfile.bio, "Updated bio.");
  } finally {
    await resetTestDatabase();
    await db.$disconnect();
  }
});
