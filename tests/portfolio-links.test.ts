import assert from "node:assert/strict";
import {
  serviceSnapshot,
  resolveServiceLinks,
} from "../src/features/pages/service-links.ts";

test("type tabs follow published membership and ignore path overrides", async () => {
  const content = fixture([]);
  const tabs = [
    {
      serviceTypeId: "design",
      excludedServiceIds: ["a"],
      links: [
        { serviceId: "b", href: "/approved/", label: "OLD" },
        { serviceId: "removed", href: "/old/" },
      ],
    },
    { serviceTypeId: "design", links: [] },
    { serviceTypeId: "development", links: [] },
    { links: "Custom||/custom/" },
  ];
  content.puck = { content: [{ type: "HomeServices", props: { tabs } }] };
  const load = async (ids: string[], types: string[]) => {
    assert.deepEqual(ids, []);
    assert.deepEqual(types, ["design", "development"]);
    return [
      {
        id: "a",
        slug: "ui-ux-design",
        title: "UX",
        serviceTypes: [{ id: "design" }],
      },
      {
        id: "new",
        slug: "unknown",
        title: "Added later",
        serviceTypes: [{ id: "design" }],
      },
      {
        id: "b",
        title: "Renamed",
        serviceTypes: [{ id: "design" }, { id: "development" }],
      },
      { id: "other", title: "Unassigned", serviceTypes: [] },
    ];
  };
  const published = await resolveServiceLinks(serviceSnapshot(content), load);
  const draft = await resolveServiceLinks(content, load, true);
  assert.deepEqual(draft.puck, published.puck);
  const a = { serviceId: "a", label: "UX", href: "/ui-ux-design/" };
  const b = { serviceId: "b", label: "Renamed", href: "" };
  const added = { serviceId: "new", label: "Added later", href: "" };
  assert.deepEqual(published.puck, {
    content: [
      {
        type: "HomeServices",
        props: {
          tabs: [
            { ...tabs[0], links: [b, added] },
            { ...tabs[1], links: [a, added, b] },
            { ...tabs[2], links: [b] },
            { links: "Custom" },
          ],
        },
      },
    ],
  });
});

test("service references use only published destinations and ignore submitted links", async () => {
  const content = fixture([]);
  content.puck = {
    content: [
      {
        type: "HomeServices",
        props: {
          tabs: [
            {
              links: [
                { serviceId: "a", label: "PRIVATE", href: "/wrong-page/" },
                { serviceId: "a", href: "/duplicate/" },
                { serviceId: "b", label: "PRIVATE", href: "//other.example/" },
                { serviceId: "draft", label: "PRIVATE" },
              ],
            },
          ],
        },
      },
    ],
  };
  const snapshot = serviceSnapshot(content);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /PRIVATE|other.example|duplicate|wrong-page/,
  );
  const result = await resolveServiceLinks(snapshot, async (ids) => {
    assert.deepEqual(ids, ["a", "b", "draft"]);
    return [
      { id: "b", title: "Other" },
      { id: "a", title: "Design", slug: "ui-ux-design" },
    ];
  });
  assert.deepEqual(result.puck, {
    content: [
      {
        type: "HomeServices",
        props: {
          tabs: [
            {
              links: [
                { serviceId: "a", label: "Design", href: "/ui-ux-design/" },
                { serviceId: "b", label: "Other", href: "" },
              ],
            },
          ],
        },
      },
    ],
  });
});
import { test } from "node:test";
import {
  portfolioSnapshot,
  resolvePortfolioLinks,
} from "../src/features/pages/portfolio-links.ts";

test("new revisions store only linked IDs and keep independent cards", () => {
  const local = { title: "Independent", ref: "" };
  const draft = fixture([{ ref: "project", title: "PRIVATE" }, local]);
  const snapshot = portfolioSnapshot(draft);
  assert.deepEqual(snapshot.puck, fixture([{ ref: "project" }, local]).puck);
  assert.match(JSON.stringify(draft.puck), /PRIVATE/);
  assert.deepEqual(portfolioSnapshot(snapshot), snapshot);
});
import { pageContent } from "../src/features/blog-posts/blog-validation.ts";

function fixture(items: object[]) {
  return pageContent.parse({
    schemaVersion: 2,
    title: "Home",
    excerpt: "",
    seoTitle: "",
    metaDescription: "",
    featuredImage: null,
    sections: [],
    puck: {
      content: [
        { type: "CaseStudies", props: { id: "cases", heading: "Work", items } },
      ],
    },
  });
}

function row(id: string) {
  return {
    id,
    path: "/our-portfolio/" + id + "/",
    publishedRevision: {
      pageId: id,
      content: {
        title: "Published " + id,
        featuredImage: { src: "/home/cover.png" },
        puck: {
          root: {
            props: { caseStudyTags: "AI, UX", caseStudyDescription: "Summary" },
          },
        },
      },
    },
  };
}

test("published cards use one batch, ordered unique IDs and immutable summaries", async () => {
  const input = fixture(
    ["b", "missing", "a", "b", "draft", "wrong"].map((ref) => ({
      ref,
      title: "PRIVATE",
      href: "/draft/",
    })),
  );
  const result = await resolvePortfolioLinks(input, async (ids) => {
    assert.deepEqual(ids, ["b", "missing", "a", "draft", "wrong"]);
    return [
      row("a"),
      row("b"),
      { ...row("draft"), publishedRevision: null },
      { ...row("wrong"), publishedRevision: row("a").publishedRevision },
    ];
  });
  const json = JSON.stringify(result.puck);
  assert.doesNotMatch(json, /PRIVATE|draft|wrong|missing/);
  assert.match(json, /Published b.*Published a/);
  assert.ok(json.includes("/our-portfolio/b/"));
  assert.ok(json.includes('["AI","UX"]'));
  assert.match(JSON.stringify(input.puck), /PRIVATE/);
});

test("independent cards require no database lookup and only eight display", async () => {
  const result = await resolvePortfolioLinks(
    fixture(Array.from({ length: 9 }, (_, i) => ({ title: "Local " + i }))),
    async () => assert.fail(),
  );
  assert.match(JSON.stringify(result.puck), /Local 7/);
  assert.doesNotMatch(JSON.stringify(result.puck), /Local 8/);
});

test("missing or unsafe covers do not expose copied data", async () => {
  const card = row("unsafe");
  card.publishedRevision.content.featuredImage.src = "/home/../private";
  const result = await resolvePortfolioLinks(
    fixture([{ ref: "unsafe", title: "PRIVATE" }]),
    async () => [card],
  );
  assert.deepEqual(result.puck, fixture([]).puck);
});
