import { DomUtils, parseDocument } from "htmlparser2";

// Parse as text, not markup: imported WordPress metadata can contain entities.
export function publicText(value: string) {
  return DomUtils.textContent(parseDocument(value.replace(/</g, "&lt;")));
}

export function publicSeo(value: string, title: string) {
  const resolved = publicText(value)
    .replace(/%%title%%/gi, () => publicText(title))
    .replace(/%%sitename%%/gi, "The Finch Design")
    .replace(/%%sep%%/gi, "|");
  // Unknown WordPress variables have no reliable public equivalent.
  return /%%[^%]+%%/.test(resolved) ? publicText(title) : resolved.trim();
}

export function publicArticle(html: string) {
  const document = parseDocument(html);
  const used = new Set(DomUtils.findAll(node => !!node.attribs?.id, document.children).map(node => node.attribs.id));
  const headings: { id: string; label: string }[] = [];
  for (const node of DomUtils.findAll(node => node.name === "h2", document.children)) {
    const label = DomUtils.textContent(node).replace(/\s+/g, " ").trim();
    if (!label) continue;
    let id = node.attribs.id;
    if (!id) {
      const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
      id = base;
      let suffix = 2;
      while (used.has(id)) id = `${base}-${suffix++}`;
      node.attribs.id = id;
      used.add(id);
    }
    headings.push({ id, label });
  }
  for (const node of DomUtils.findAll(node => !!node.attribs?.["data-blog-binding"], document.children)) DomUtils.removeElement(node);
  const text = DomUtils.textContent(document).replace(/\s+/g, " ").trim();
  return { html: DomUtils.getOuterHTML(document), headings, text };
}
