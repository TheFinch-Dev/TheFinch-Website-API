import { test } from "node:test";
import assert from "node:assert/strict";
import {
  homeAssetPaths,
  homeCaseStarter,
  matchServiceTabs,
  serviceRows,
  upgradeHomeCases,
} from "../src/features/pages/home-contract.ts";

test("match only unique service names with approved URLs and keep authored order", () => {
  const pages = [
    { id: "d", title: "Design System", slug: "design-system" },
    { id: "f", title: "Front End Development", slug: "front-end-development" },
    { id: "u", title: "UX Research", slug: "ux-research" },
    { id: "a", title: "Audit", slug: "unknown" },
  ];
  const original = [
    { links: "  DESIGN systems\nFront-End\nUX Research & Testing\nAudit" },
  ];
  const result = matchServiceTabs(original, pages);
  assert.equal(result.count, 2);
  assert.deepEqual(
    serviceRows(result.tabs[0].links).map((row) => row.serviceId),
    ["d", "f", undefined, undefined],
  );
  assert.equal(matchServiceTabs(result.tabs, pages).count, 0);
  assert.equal(
    matchServiceTabs(
      [{ links: "Design Systems" }],
      [...pages, { ...pages[0], id: "other" }],
    ).count,
    0,
  );
});

test("automatic tabs, excluded services and existing selections are left intact", () => {
  const pages = [{ id: "d", title: "Design System", slug: "design-system" }];
  const tabs = [
    { links: "Design Systems", serviceTypeId: "group" },
    { links: "Design Systems", excludedServiceIds: ["d"] },
    {
      links: [
        { label: "Design Systems" },
        { label: "Existing", serviceId: "d" },
      ],
    },
  ];
  assert.deepEqual(matchServiceTabs(tabs, pages), { count: 0, tabs });
});

test("only the original Home sample selection upgrades to the four website cards", () => {
  const legacy = {
    id: "home-case-studies",
    mode: "manual",
    heading: "<h2>Related case studies</h2>",
    limit: 3,
    items: ["cs-healthcare", "cs-fintech", "cs-logistics"].map((ref) => ({
      ref,
    })),
  };
  const upgraded = upgradeHomeCases(legacy);
  assert.deepEqual(upgraded.items, homeCaseStarter());
  assert.equal(upgraded.items.length, 4);
  assert.equal(legacy.items.length, 3);
  assert.equal(upgradeHomeCases(upgraded), upgraded);
  for (const items of [
    [],
    [...legacy.items].reverse(),
    legacy.items.map((item) => ({ ...item, title: "Edited" })),
    ["a", "b", "c"].map((ref) => ({ ref })),
  ]) {
    const custom = { ...legacy, items };
    assert.equal(upgradeHomeCases(custom), custom);
  }
});

test("Home media adapts legacy local website paths without rewriting links", () => {
  const image = "http://localhost:7004/blog/blocks/cashew.png";
  assert.deepEqual(
    homeAssetPaths({
      logos: [{ image }],
      href: image,
      src: "https://example.com/home/x.png",
    }),
    {
      logos: [{ image: "/blog/blocks/cashew.png" }],
      href: image,
      src: "https://example.com/home/x.png",
    },
  );
});
import { serviceHref } from "../src/features/pages/home-contract.ts";

test("unconfirmed service paths never fall back to a directory", () => {
  for (const input of [
    "",
    "#",
    undefined,
    "//example.com/",
    "/../",
    "javascript:bad",
    "https://example.com/",
  ]) {
    assert.equal(serviceHref(input, true), undefined);
  }
  assert.equal(serviceHref("/ui-ux-design/", true), "/ui-ux-design/");
  assert.equal(
    serviceHref("https://example.com/legacy/", false),
    "https://example.com/legacy/",
  );
});
import {
  homeMetrics,
  homeNodes,
  homeRegistry,
} from "../src/features/pages/home-contract.ts";

test("Home starter keys are unique and authored sections retain order and repeated types", () => {
  for (const col of [0, 1]) {
    assert.equal(new Set(homeRegistry.map((pair) => pair[col])).size, 15);
  }
  const nodes = [
    { type: "CTA" },
    { type: "Video" },
    { type: "Statistics" },
    { type: "Statistics" },
  ];
  assert.deepEqual(homeNodes(nodes), nodes);
  assert.equal(nodes.length, 4);
});

test("Home counters preserve authored sizes and previously misclassified values", () => {
  assert.equal(homeMetrics(undefined), undefined);
  assert.deepEqual(homeMetrics([]), []);
  for (const count of [1, 4, 6, 7]) {
    const input = Array.from({ length: count }, (_, i) => ({
      index: "#" + i,
      value: ["120+", "98%", "12", "5+"][i % 4],
      label: "Custom " + i,
    }));
    const metrics = homeMetrics(input);
    assert.deepEqual(
      metrics?.map(({ index, value, suffix, label }) => ({
        index,
        value: String(value) + suffix,
        label,
      })),
      input,
    );
  }
});

test("Invalid rows cannot replace neighboring counters with defaults", () => {
  const metrics = homeMetrics([
    null,
    {},
    { value: "$3.5M" },
    { value: 0, suffix: "%" },
  ]);
  assert.deepEqual(
    metrics?.map((m) => [m.prefix, m.value, m.suffix]),
    [
      ["$", 3.5, "M"],
      ["", 0, "%"],
    ],
  );
});
