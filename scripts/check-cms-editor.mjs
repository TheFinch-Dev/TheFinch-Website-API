// Run with local E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD. Only authentication is live.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const adminRequire = createRequire(
  new URL(
    "../../TheFinch-Website-Super-Admin-2026/package.json",
    import.meta.url,
  ),
);
if (!process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD)
  throw Error("Local E2E account required");
const { chromium } = adminRequire("playwright");
(async () => {
  const b = await chromium.launch({ channel: "msedge" });
  try {
    const p = await b.newPage({ viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(10000);
    const base = "http://localhost:3000";
    await p.goto(base + "/sign-in", {
      waitUntil: "networkidle",
      timeout: 30000,
    });
    await p
      .getByLabel("Email address", { exact: true })
      .fill(process.env.E2E_ADMIN_EMAIL);
    await p
      .getByLabel("Password", { exact: true })
      .fill(process.env.E2E_ADMIN_PASSWORD);
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
    await p.waitForURL((url) => url.pathname != "/sign-in", { timeout: 15000 });
    console.log("signed in");
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error" && !m.text().includes("503"))
        errors.push(m.text());
    });
    let failed = false;
    let writes = 0;
    let fixture = {
      id: "qa-fixture",
      kind: "PAGE",
      version: 1,
      path: "/",
      canEdit: true,
      canPublish: false,
      draft: {
        schemaVersion: 2,
        title: "QA Home",
        excerpt: "",
        seoTitle: "",
        metaDescription: "",
        featuredImage: null,
        sections: [],
        puck: {
          root: { props: { title: "QA Home", slug: "/" } },
          content: [
            {
              type: "Statistics",
              props: {
                id: "home-metrics",
                stats: [
                  { index: "[X]", value: "98%", label: "Retention" },
                  { index: "[Y]", value: "120+", label: "Projects" },
                ],
                presentation: "counter",
              },
            },
            {
              type: "HomeServices",
              props: {
                id: "home-services",
                serviceSource: "catalog",
                tabs: [
                  {
                    label: "First",
                    title: "First title",
                    icon: "/home/star.svg",
                    links: "",
                  },
                  {
                    label: "Second",
                    title: "Second title",
                    icon: "/home/star.svg",
                    links: "",
                  },
                ],
              },
            },
            {
              type: "CaseStudies",
              props: { id: "cases", mode: "manual", items: [] },
            },
            {
              type: "HomeHero",
              props: {
                id: "home-hero",
                eyebrow: "Digital agency",
                headline: "Test headline",
                rotatingWords: [{ text: "Growth" }],
              },
            },
            {
              type: "HomeBlog",
              props: {
                id: "home-blog",
                title: "From the studio",
                items: [
                  { title: "First article", href: "/first/" },
                  { title: "Second article", href: "/second/" },
                ],
              },
            },
          ],
        },
      },
    };
    let original, variant;
    const pages = [
      { id: "qa-fixture", title: "Demo", path: "/demo/", placements: 2 },
      { id: "qa-other", title: "Our team", path: "/team/", placements: 1 },
    ];
    await p.context().route("**/api/**", async (r) => {
      const req = r.request(),
        path = new URL(req.url()).pathname;
      if (
        path === "/api/pages/sections" ||
        path === "/api/pages/sections/qa-original" ||
        path === "/api/pages/sections/versions" ||
        path === "/api/pages/sections/qa-variant"
      ) {
        if (req.method() === "GET")
          return r.fulfill({
            json: path.endsWith("qa-original")
              ? original
              : path.endsWith("qa-variant")
                ? variant
                : { items: [original, variant].filter(Boolean) },
          });
        const input = req.postDataJSON();
        if (input.variantOf) {
          assert.equal(input.variantOf, original.id);
          assert.equal(input.version, 0);
          variant = {
            ...input,
            id: "qa-variant",
            version: 1,
            pages: [],
            usageKey: "variant",
          };
          return r.fulfill({ json: variant });
        }
        assert.equal(input.version, original?.version ?? 0);
        if (original) assert.equal(input.usageKey, original.usageKey);
        original = {
          ...input,
          id: "qa-original",
          version: input.version + 1,
          pages,
          usageKey: "review",
        };
        return r.fulfill({ json: original });
      }
      if (path === "/api/pages/qa-fixture") {
        if (req.method() === "PUT") {
          writes++;
          if (!failed) {
            failed = true;
            return r.fulfill({
              status: 503,
              json: { message: "Fixture offline" },
            });
          }
          if (req.postDataJSON().version !== fixture.version)
            throw Error("stale version");
          fixture.draft = req.postDataJSON().content;
          fixture.version++;
          console.log("fixture save", fixture.version);
          return r.fulfill({
            json: { id: fixture.id, version: fixture.version },
          });
        }
        return r.fulfill({ json: fixture });
      }
      if (req.method() !== "GET") {
        errors.push("Unexpected mutation");
        return r.abort();
      }
      if (path === "/api/services/types") {
        return r.fulfill({
          json: { items: [{ id: "sample", name: "Sample type" }] },
        });
      }
      if (path === "/api/services") {
        const page = Number(new URL(req.url()).searchParams.get("page"));
        const items = Array.from({ length: page === 1 ? 25 : 1 }, (_, i) => {
          const n = (page - 1) * 25 + i;
          return {
            id: "service-" + n,
            title: "Test service " + n,
            slug: n === 0 ? "ui-ux-design" : "unconfirmed-" + n,
            serviceTypes: n === 0 || n === 25 ? [{ id: "sample" }] : [],
          };
        });
        return r.fulfill({ json: { items, total: 26, pageSize: 25, page } });
      }
      return r.continue();
    });
    await p.goto(base + "/cms/pages/qa-fixture", {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    const checkEditor = async () => {
      const modes = p.getByRole("group", { name: "Editor mode" });
      await modes.waitFor();
      const editor = modes.getByRole("button", { name: "Editor", exact: true });
      assert.equal(await editor.getAttribute("aria-pressed"), "true");
    };
    await checkEditor();
    const frame = p.frameLocator("#preview-frame");
    const field = frame.getByRole("textbox", { name: "Counter 2 value" });
    await field.waitFor();
    assert.equal(await field.innerText(), "120+");
    await field.fill("321+");
    await field.blur();
    const second = frame.getByRole("button", { name: "Second", exact: true });
    await second.click();
    const title = p.getByLabel("Service Type 2 title", { exact: true });
    assert.equal(await title.inputValue(), "Second title");
    await title.fill("Updated title");
    await p.getByText("Fixture offline", { exact: true }).waitFor();
    assert.equal(await title.inputValue(), "Updated title");
    assert.equal(await second.getAttribute("aria-pressed"), "true");
    await p.getByTitle("Save this draft").click();
    await p
      .locator(".state")
      .filter({ hasText: "Saved draft" })
      .first()
      .waitFor();
    assert.equal(fixture.version, 2);
    await p.reload({ waitUntil: "domcontentloaded" });
    await checkEditor();
    assert.equal(await field.innerText(), "321+");
    await second.click();
    assert.equal(await title.inputValue(), "Updated title");
    await title.fill("Autosaved title");
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    assert.equal(writes, 3);
    assert.deepEqual(
      fixture.draft.puck.content
        .find((n) => n.type === "HomeServices")
        .props.tabs.map((tab) => tab.title),
      ["First title", "Autosaved title"],
    );
    await p
      .getByRole("button", { name: "Section controls", exact: true })
      .click();
    await p
      .locator(".home-controls")
      .getByText("Service types and pages")
      .click();
    const picker = p.getByLabel("Add service type", { exact: true });
    await picker.selectOption("sample");
    await p.locator("summary").filter({ hasText: "Sample type" }).click();
    assert.equal(await p.getByLabel("Confirmed path").count(), 0);
    assert.equal(await p.getByText("Add custom link").count(), 0);
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    const links = fixture.draft.puck.content.find(
      (n) => n.type === "HomeServices",
    ).props.tabs[2].links;
    assert.deepEqual(
      links.map((link) => link.serviceId),
      ["service-0", "service-25"],
    );
    assert.equal(links[0].href, "/ui-ux-design/");
    assert.equal(links[1].href, "");
    const catalog = fixture.draft.puck.content.find(
      (n) => n.type === "HomeServices",
    ).props.tabs;
    assert.equal(catalog[2].serviceTypeId, "sample");
    await p.getByRole("button", { name: /^Edit Test service 0,/ }).click();
    await p
      .getByRole("button", { name: "Remove Test service 0 from this tab" })
      .click();
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    const serviceTabs = () =>
      fixture.draft.puck.content.find((n) => n.type === "HomeServices").props
        .tabs;
    assert.deepEqual(serviceTabs()[2].excludedServiceIds, ["service-0"]);
    assert.equal(serviceTabs()[2].links.length, 1);
    await p.getByRole("button", { name: "Restore Test service 0" }).click();
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    assert.deepEqual(serviceTabs()[2].excludedServiceIds, []);
    assert.equal(serviceTabs()[2].links.length, 2);
    await p
      .locator("summary")
      .filter({ hasText: /^First$/ })
      .first()
      .click();
    await p.getByRole("button", { name: "Add page", exact: true }).click();
    const search = p.getByRole("combobox", { name: "Add service page" });
    await search.fill("https://example.org/");
    await search.press("Enter");
    assert.equal(
      await p.getByRole("option", { name: /example.org/ }).count(),
      0,
    );
    await search.fill("Test service 25");
    await p.getByRole("option", { name: /Test service 25/ }).click();
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    assert.deepEqual(
      serviceTabs()[0].links.map((link) => link.serviceId),
      ["service-25"],
    );
    const list = p
      .locator(".service-list")
      .filter({ hasText: "Test service 25" })
      .first();
    await list.getByRole("button", { name: /Unlinked 1/ }).click();
    assert.equal(await list.locator(".service-row").count(), 1);
    await list.getByLabel("Service type for this tab").selectOption("sample");
    await list.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(
      await list.getByLabel("Service type for this tab").inputValue(),
      "",
    );
    const hero = frame.locator(".home-hero-editor");
    const inspector = p.locator(".inline-selection-field");
    await hero.locator('[data-edit-field="eyebrow"]').click();
    await inspector.getByLabel("Home hero eyebrow").waitFor();
    assert.equal(await p.getByText(/Content · Rating Text/i).count(), 0);
    await hero.locator('[data-edit-field="headline"]').click();
    const headline = inspector.getByLabel("Home hero headline");
    assert.equal(await headline.inputValue(), "Test headline");
    assert.equal(
      await inspector.locator('input[type="number"]').inputValue(),
      "72",
    );
    await headline.fill("Edited headline");
    assert.equal(
      await hero.locator(".home-hero-headline").innerText(),
      "Edited headline",
    );
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    const savedHero = fixture.draft.puck.content.find(
      (n) => n.type === "HomeHero",
    );
    assert.equal(savedHero.props.headline, "Edited headline");
    assert.equal(savedHero.props.eyebrow, "Digital agency");
    await hero.evaluate((el) =>
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    await inspector.waitFor({ state: "detached" });
    const controls = p.locator(".home-controls");
    await controls.getByText("Rating text", { exact: true }).waitFor();
    const words = controls.getByRole("button", {
      name: /^Rotating words 1 item/,
    });
    await words.click();
    await controls.getByRole("button", { name: /01\s+Growth/ }).click();
    await controls.getByRole("button", { name: "Add item" }).click();
    await controls.getByRole("button", { name: "Move up New word" }).click();
    await controls.getByRole("button", { name: "Remove", exact: true }).click();
    assert.equal(await hero.locator(".home-hero-words").innerText(), "Growth");
    await frame
      .locator('.home-blog-editor [data-edit-field="items.1.title"]')
      .click();
    assert.equal(
      await inspector.getByLabel("Card 2 title").inputValue(),
      "Second article",
    );
    assert.equal(await inspector.locator("input").inputValue(), "/second/");
    assert.equal(await controls.count(), 0);
    await inspector.getByLabel("Card 2 title").fill("Updated article");
    await p.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
    const articles = fixture.draft.puck.content.find(
      (n) => n.type === "HomeBlog",
    ).props.items;
    assert.deepEqual(
      articles.map((item) => item.title),
      ["First article", "Updated article"],
    );
    // Reuse the intercepted API for a non-Home page. No frontend page file
    // exists for this path, and the section order must survive a reload.
    fixture.path = "/demo/";
    fixture.draft.puck = {
      root: { props: { title: "Demo", slug: "demo" } },
      content: [],
    };
    await p.reload({ waitUntil: "domcontentloaded" });
    const library = p.locator(".page-library");
    const addSection = async (name) =>
      library.getByRole("button", { name: "Add " + name, exact: true }).click();
    const sections = frame.locator("[data-node]");
    await addSection("Hero banner");
    await sections.first().waitFor();
    await addSection("FAQ with intro");
    await sections.nth(1).waitFor();
    await sections
      .nth(1)
      .evaluate((el) =>
        el.scrollIntoView({ block: "center", behavior: "instant" }),
      );
    await p
      .getByRole("button", { name: "Add section between 1 and 2" })
      .click();
    assert.equal(await p.getByLabel("Insertion position").inputValue(), "1");
    await p.getByLabel("Search content", { exact: true }).fill("statistics");
    await addSection("Statistics");
    await sections.nth(2).waitFor();
    await p
      .locator(".state")
      .filter({ hasText: "Saved draft" })
      .first()
      .waitFor();
    const order = fixture.draft.puck.content.map((node) => node.type);
    assert.deepEqual(order, ["HomeHero", "Statistics", "HomeFaq"]);
    await p.reload({ waitUntil: "domcontentloaded" });
    await sections.nth(2).waitFor();
    assert.deepEqual(
      await sections.evaluateAll((els) => els.map((el) => el.dataset.node)),
      fixture.draft.puck.content.map((node) => node.props.id),
    );
    await frame.locator('.home-faq-editor [data-edit-field="title"]').click();
    await p.getByRole("tab", { name: /^saved$/i }).click();
    const shared = p.locator("aside.left .shared-library");
    await shared.getByLabel("Section name").fill("Demo FAQ");
    await shared.getByText("Save to library").click();
    const linkedCards = frame.locator(".linked-section");
    await linkedCards.first().waitFor();
    await shared.getByText("Insert independent copy").click();
    await frame.locator(".home-faq-editor").nth(1).waitFor();
    await shared.getByText("Insert linked").click();
    await linkedCards.nth(1).waitFor();
    await p.locator(".state").filter({ hasText: "Saved draft" }).first().waitFor();
    const before = fixture.draft.puck.content.map(n => n.props.id);
    const popup = p.context().waitForEvent("page");
    await shared.getByText("2 linked pages").click();
    await shared.getByText("2 placements").waitFor();
    await shared.getByText("/team/").waitFor();
    await shared.locator("article .edit-original").click();
    const originalPage = await popup;
    originalPage.on("pageerror", (e) => errors.push(e.message));
    await originalPage
      .frameLocator("#preview-frame")
      .locator('.home-faq-editor [data-edit-field="title"]')
      .click();
    await originalPage
      .locator(".inline-selection-field textarea")
      .fill("Updated FAQ");
    await originalPage.getByText("Update original", { exact: true }).click();
    const review = originalPage.getByRole("dialog");
    await review.getByText("2 linked pages").waitFor();
    await review.getByText("/demo/").waitFor();
    await review.getByText("Confirm update").click();
    await originalPage.getByText(/Saved version 2/).waitFor();
    await originalPage
      .locator(".inline-selection-field textarea")
      .fill("Variant FAQ");
    await originalPage
      .getByText("Save as new variant", { exact: true })
      .click();
    await review.getByText("Create variant").click();
    await originalPage.getByText("0 linked pages").waitFor();
    assert.equal(variant.node.props.title, "Variant FAQ");
    assert.equal(original.node.props.title, "Updated FAQ");
    await originalPage.close();
    await p.bringToFront();
    await linkedCards.nth(1).getByText("Updated FAQ").waitFor();
    assert.equal(await linkedCards.getByText("Updated FAQ").count(), 2);
    assert.equal(await frame.getByText("Updated FAQ").count(), 2);
    const family = shared.locator(".design-family");
    const option = family.locator(".design-option").nth(1);
    await option.locator(".design-thumb").click();
    const preview = option.getByRole("dialog");
    await preview.frameLocator("iframe").getByText("Variant FAQ").waitFor();
    await preview.getByText("Close preview").click();
    await option.getByText("Switch to this variant").click();
    await linkedCards.getByText("Variant FAQ").waitFor();
    await p.locator(".state").filter({hasText:"Saved draft"}).first().waitFor();
    assert.deepEqual(fixture.draft.puck.content.map(n => n.props.id), before);
    assert.deepEqual(fixture.draft.puck.content.map(n => n.props.sharedSection?.id).filter(Boolean).sort(), [original.id, variant.id]);
    assert.equal(await linkedCards.getByText("Updated FAQ").count(), 1);
    assert.equal(original.version, 2);
    assert.equal(variant.version, 1);
    await family.getByText("Switch to original").click();
    await linkedCards.nth(1).getByText("Updated FAQ").waitFor();
    await linkedCards.first().getByText("Updated FAQ").waitFor();
    await p.getByText("Detach and edit this copy").click();
    await p
      .locator(".state")
      .filter({ hasText: "Saved draft" })
      .first()
      .waitFor();
    assert.equal(
      fixture.draft.puck.content.filter((node) => node.props.sharedSection)
        .length,
      1,
    );
    assert.deepEqual(errors, []);
    console.log(
      "Page insertion, autosave, reload, shared originals, linked updates, independent copies and detach passed.",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
