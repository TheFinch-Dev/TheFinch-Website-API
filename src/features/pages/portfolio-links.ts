import type { PageContent } from "../blog-posts/blog-validation.ts";
import { caseStudyLimit, upgradeHomeCases } from "./home-contract.ts";

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const text = (value: unknown) => (typeof value === "string" ? value : "");

export function portfolioMedia(content: unknown) {
  const page = record(content);
  const root = record(record(record(page.puck).root).props);
  const cover =
    text(record(page.featuredImage).src) || text(root.featuredImage);
  const video = text(root.caseStudyVideo);
  return { cover, video };
}

type PublishedPortfolio = {
  id: string;
  path: string;
  publishedRevision: { pageId: string; content: unknown } | null;
};

function publishedCard(row: PublishedPortfolio) {
  if (row.publishedRevision?.pageId !== row.id) return;
  const page = record(row.publishedRevision.content);
  const root = record(record(record(page.puck).root).props);
  const { cover, video } = portfolioMedia(page);
  // Next Image only supports local sources in this website configuration.
  const local = /^\/(?:blog-media|home|wp-content\/uploads)\/[\w./-]+$/;
  if (!text(page.title).trim() || !local.test(cover) || cover.includes(".."))
    return;
  return {
    ref: row.id,
    href: row.path,
    title: text(page.title),
    cover,
    video: local.test(video) && !video.includes("..") ? video : "",
    description: text(root.caseStudyDescription) || text(page.excerpt),
    tags: text(root.caseStudyTags)
      .split(/[,\n]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  };
}

// Strip private picker summaries before persisting an immutable public revision.
// Keep local cards and the original editor draft intact.
export function portfolioSnapshot(content: PageContent): PageContent {
  const puck = record(content.puck);
  if (!Array.isArray(puck.content)) return content;
  const nodes = puck.content.map((node: unknown) => {
    const current = record(node);
    if (current.type !== "CaseStudies") return node;
    const props = upgradeHomeCases(record(current.props));
    if (!Array.isArray(props.items)) return node;
    const items = props.items.map((item: unknown) => {
      const ref = text(record(item).ref);
      return ref ? { ref } : item;
    });
    return { ...current, props: { ...props, items } };
  });
  return {
    ...content,
    puck: { ...puck, content: nodes } as PageContent["puck"],
  };
}

// Public projection only. Never merge an editor's copied summary into a live card.
export async function resolvePortfolioLinks(
  content: PageContent,
  loadPublished: (ids: string[]) => Promise<PublishedPortfolio[]>,
): Promise<PageContent> {
  const puck = record(content.puck);
  if (!Array.isArray(puck.content)) return content;
  const ids = new Set<string>();
  const groups = new Map<number, Record<string, unknown>[]>();
  puck.content.forEach((node: unknown, index: number) => {
    if (record(node).type !== "CaseStudies") return;
    const items = record(record(node).props).items;
    if (!Array.isArray(items)) return;
    const selected: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const card = record(item);
      const id = text(card.ref);
      if (id) {
        if (seen.has(id) || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) continue;
        seen.add(id);
        if (ids.size >= 80 && !ids.has(id)) continue;
        ids.add(id);
      }
      selected.push(card);
      if (selected.length === caseStudyLimit) break;
    }
    groups.set(index, selected);
  });
  if (!groups.size) return content;
  const rows = ids.size ? await loadPublished([...ids]) : [];
  const cards = new Map(rows.map((row) => [row.id, publishedCard(row)]));
  const nodes = puck.content.map((node: unknown, index: number) => {
    const selected = groups.get(index);
    if (!selected) return node;
    const items = selected.flatMap((item) => {
      const id = text(item.ref);
      if (!id) return [item];
      const card = cards.get(id);
      return card ? [card] : [];
    });
    return { ...record(node), props: { ...record(record(node).props), items } };
  });
  return {
    ...content,
    puck: { ...puck, content: nodes } as PageContent["puck"],
  };
}
