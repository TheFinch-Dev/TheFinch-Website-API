import assert from "node:assert/strict";
import { test } from "node:test";
import { publicSeo, publicText } from "../src/features/blog-posts/public-article.ts";

test("public metadata decodes entities without treating text as markup", () => {
  assert.equal(publicText("Design &amp; Development &#8211; <UX>"), "Design & Development – <UX>");
  assert.equal(publicSeo("%%title%% %%sep%% %%sitename%%", "Design &amp; UX"), "Design & UX | The Finch Design");
  assert.equal(publicSeo("Title %%unknown%%", "Fallback &amp; UX"), "Fallback & UX");
});
