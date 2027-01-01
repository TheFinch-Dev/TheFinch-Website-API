// Local integration check. Uses the Admin checkout's Playwright and no login.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const adminRequire = createRequire(
  new URL(
    "../../TheFinch-Website-Super-Admin-2026/package.json",
    import.meta.url,
  ),
);
const { chromium } = adminRequire("playwright");
const browser = await chromium.launch({ channel: "msedge" });
try {
  const p = await browser.newPage({ reducedMotion: "reduce" });

  await p.goto("http://localhost:3000/sign-in", { waitUntil: "load" });
  // Use a real local origin, then replace only this isolated tab's document.
  await p.waitForLoadState("networkidle");
  const errors = [];
  p.on("pageerror", (error) => errors.push(error.message));
  p.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await p.setContent(
    '<style>body{margin:0}iframe{border:0;width:100%;height:100vh}</style><script>window.addEventListener("message", e=>{if(e.data?.type==="thefinch-home-preview-ready-v1")window.ready=true})</script><iframe src="http://localhost:7004/?homePreview=1"></iframe>',
    { waitUntil: "domcontentloaded" },
  );
  await p.waitForFunction(() => window.ready, null, { timeout: 12000 });
  const frame = p.frames().find((x) => x.url().includes("homePreview"));
  assert.ok(frame);
  const send = async (n, editing = false) => {
    const stats = [
      { index: "[X]", value: "98%", label: "Retention" },
      { value: "$3.5M", label: "Custom" },
    ];
    const items = Array.from({ length: n }, (_, i) => ({
      title: "Fixture " + i,
      cover: "/home/case-studies/cadnz-cover.jpg",
      href: "/our-portfolio/project-" + i + "/",
    }));
    const puck = {
      root: { props: {} },
      content: [
        {
          type: "Statistics",
          props: { id: "home-metrics", stats: n ? stats : [] },
        },
        {
          type: "HomeHero",
          props: {
            id: "hero",
            headline: "QA",
            eyebrow: "Fixture",
            description: "Test",
            ctaLabel: "Details",
            rotatingWords: ["Test"],
            clutchLogo: "/home/client-img.png",
          },
        },
        {
          type: "HomeServices",
          props: {
            id: "services",
            tabs: [
              {
                id: "sample",
                label: "Sample type",
                title: "Services",
                links: [
                  {
                    serviceId: "known",
                    label: "Design",
                    href: "/ui-ux-design/",
                  },
                  { serviceId: "missing", label: "Unconfirmed", href: "/wrong-page/" },
                  ...Array.from({ length: 13 }, (_, i) => ({
                    serviceId: "extra-" + i,
                    label: "Service " + i,
                    href: "https://example.org/",
                  })),
                ],
              },
            ],
          },
        },
        {
          type: "Heading",
          props: { id: "custom-title", text: "Custom title", level: "h3" },
        },
        {
          type: "HomeTestimonials",
          props: { id: "reviews", heading: "Client reviews" },
        },
        {
          type: "CaseStudies",
          props: {
            id: "cases",
            items,
            viewAll: "See projects",
            viewAllHref: "/our-portfolio/",
            heading: "Projects",
          },
        },
        {
          type: "Heading",
          props: { id: "second-title", text: "Final heading" },
        },
      ],
    };
    await p.evaluate(
      ({ puck, editing }) =>
        document
          .querySelector("iframe")
          .contentWindow.postMessage(
            {
              type: "thefinch-home-preview-data-v1",
              puck,
              editing,
              selected: editing ? "reviews" : undefined,
            },
            "http://localhost:7004",
          ),
      { puck, editing },
    );
  };
  for (const [width, n] of [
    [390, 7],
    [834, 8],
    [1280, 9],
    [1440, 8],
    [1728, 0],
  ]) {
    await p.setViewportSize({ width, height: 900 });
    await send(n);
    await frame.waitForFunction(
      (n) =>
        document.querySelectorAll("[data-cms-home-node=cases] article")
          .length === Math.min(n, 8) &&
        document.querySelectorAll("[data-count-to]").length === (n ? 2 : 0),
      n,
      { timeout: 7000 },
    );
    const c = frame.locator("[data-cms-home-node=cases] article");
    const serviceRows = frame.locator("[data-cms-home-node=services] li");
    assert.equal(await serviceRows.count(), 15);
    assert.equal(await serviceRows.locator("a[href]").count(), 1);
    assert.ok(await serviceRows.last().isVisible());
    const link = frame
      .locator('[data-cms-home-node=cases] a[href="/our-portfolio/"]')
      .filter({ hasText: "See projects" });
    if (n)
      assert.match(
        await frame.locator("[data-cms-home-node=home-metrics]").innerText(),
        /98%[\s\S]*\$3\.5M/,
      );
    assert.equal(await link.count(), n >= 8 ? 1 : 0);
    if (n >= 8)
      assert.equal(await link.getAttribute("href"), "/our-portfolio/");
    assert.equal(
      await frame.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
      0,
    );
    console.log(
      width,
      n,
      await c.count(),
      await link.count(),
      await frame.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    );
  }
  assert.equal(
    await frame
      .locator("[data-cms-home-node=services] li a")
      .first()
      .getAttribute("href"),
    "/ui-ux-design/",
  );
  assert.equal(
    await frame
      .locator("[data-cms-home-node=services] li a")
      .nth(1)
      .getAttribute("href"),
    null,
  );
  await p.evaluate(() => {
    window.addEventListener("message", (event) => {
      if (
        event.origin === "http://localhost:7004" &&
        event.data?.type === "thefinch-home-select-v1"
      )
        window.sectionId = event.data.id;
    });
  });
  await send(4, true);
  await frame.locator("#testimonials[data-home-selected]").waitFor();
  assert.deepEqual(
    await frame
      .locator("main > [data-cms-home-node]")
      .evaluateAll((nodes) =>
        nodes.slice(-4).map((node) => node.dataset.cmsHomeNode),
      ),
    ["custom-title", "reviews", "cases", "second-title"],
  );
  await frame.getByLabel("Next testimonials").click();
  await p.waitForFunction(() => window.sectionId === "reviews");
  await frame.locator("#case-studies h2").click();
  await p.waitForFunction(() => window.sectionId === "cases");
  assert.equal(
    await frame.locator("[data-nextjs-dialog], [data-issues-open]").count(),
    0,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
