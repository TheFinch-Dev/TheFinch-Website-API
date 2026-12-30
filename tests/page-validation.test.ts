import assert from "node:assert/strict";
import { test } from "node:test";
import { pageContent } from "../src/features/blog-posts/blog-validation.ts";

const content = {
  schemaVersion: 2 as const,
  title: "About TheFinch",
  excerpt: "",
  featuredImage: null,
  seoTitle: "About TheFinch",
  metaDescription: "About TheFinch Design.",
  sections: [
    {
      id: "about",
      type: "section" as const,
      layout: "blank" as const,
      width: "article" as const,
      spacing: "comfortable" as const,
      background: "plain" as const,
      anchor: "",
      hidden: false,
      columns: [
        {
          id: "about-column",
          blocks: [
            {
              id: "about-heading",
              type: "header" as const,
              data: { text: "About TheFinch", level: 2 },
            },
          ],
        },
      ],
    },
  ],
};

test("page content rejects Blog-only metadata", () => {
  assert.equal(pageContent.safeParse(content).success, true);
  assert.equal(
    pageContent.safeParse({ ...content, author: "WordPress author" }).success,
    false,
  );
});

test("page content retains shared structural validation", () => {
  assert.equal(
    pageContent.safeParse({
      ...content,
      sections: [content.sections[0], { ...content.sections[0] }],
    }).success,
    false,
  );
});
