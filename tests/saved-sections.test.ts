import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupUsage,
  resolveSections,
} from "../src/features/pages/saved-sections.ts";
import { pageContent } from "../src/features/blog-posts/blog-validation.ts";

test("usage counts distinct draft pages, including multiple placements, separately from variants", () => {
  const home = { id: "a", title: "Home", path: "/" };
  const team = { id: "b", title: "Team", path: "/team/" };
  const usage = groupUsage([
    { ...home, links: ["original", "variant", "original"] },
    { ...team, links: '["original"]' },
  ]);
  assert.deepEqual(usage.get("original"), [
    { ...home, placements: 2 },
    { ...team, placements: 1 },
  ]);
  assert.deepEqual(usage.get("variant"), [{ ...home, placements: 1 }]);
  assert.equal(usage.has("copy"), false);
});

const source = {
  id: "original",
  name: "Intro",
  version: 2,
  draft: {
    type: "TwoColumns",
    props: {
      id: "root",
      left: [{ type: "Text", props: { id: "child", body: "new" } }],
    },
  },
};
const linked = (id: string) => ({
  type: "TwoColumns",
  props: { id, sharedSection: { id: source.id, version: 1 }, left: [] },
});
const page = pageContent.parse({
  schemaVersion: 2,
  title: "Example",
  excerpt: "",
  featuredImage: null,
  seoTitle: "",
  metaDescription: "",
  sections: [],
  puck: {
    content: [
      linked("one"),
      { type: "Text", props: { id: "copy", body: "independent" } },
      linked("two"),
    ],
  },
});
const load = async (ids: string[]) => {
  assert.deepEqual(ids, ["original"]);
  return [source];
};
test("shared drafts resolve the original once and preserve independent copies and unique IDs", async () => {
  const draft = await resolveSections(page, load);
  const { content } = draft.puck as { content: Array<typeof source.draft> };
  assert.deepEqual(
    content.map((n) => n.props.id),
    ["one", "copy", "two"],
  );
  assert.equal(content[0].props.left[0].props.body, "new");
  assert.notEqual(
    content[0].props.left[0].props.id,
    content[2].props.left[0].props.id,
  );
  assert.deepEqual(content[1], {
    type: "Text",
    props: { id: "copy", body: "independent" },
  });
  const snapshot = await resolveSections(draft, load, "publish");
  assert.doesNotMatch(JSON.stringify(snapshot), /sharedSection/);
  assert.equal(
    await resolveSections(snapshot, async () => {
      throw Error("Live revision read the library");
    }),
    snapshot,
  );
});
test("missing, mismatched and stale shared sections never publish silently", async () => {
  await assert.rejects(
    resolveSections(page, async () => []),
    { code: "SECTION_NOT_FOUND" },
  );
  for (const mode of ["save", "publish"] as const)
    await assert.rejects(resolveSections(page, load, mode), {
      code: "SECTION_CHANGED",
    });
  await assert.rejects(
    resolveSections(page, async () => [
      { ...source, draft: { ...source.draft, type: "Text" } },
    ]),
    { status: 400 },
  );
});
