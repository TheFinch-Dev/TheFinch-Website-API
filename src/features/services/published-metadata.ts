import { db } from "../../lib/db.ts";

// The page picker and public page renderer must use the same revision.
export async function publishedServiceMetadata(
  pages: { id: string; publishedRevisionId: string | null }[],
) {
  const revisions = await db.serviceRevision.findMany({
    where: {
      id: {
        in: pages.flatMap((page) =>
          page.publishedRevisionId ? [page.publishedRevisionId] : [],
        ),
      },
    },
    select: { id: true, serviceId: true, content: true },
  });
  const current = new Map(revisions.map((row) => [row.id, row]));
  const result = new Map<string, { title: string; slug: string }>();
  for (const page of pages) {
    const row = current.get(page.publishedRevisionId ?? "");
    if (!row || row.serviceId !== page.id) continue;
    const data = row.content;
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      typeof data.title !== "string"
    )
      continue;
    result.set(page.id, {
      title: data.title,
      slug: typeof data.slug === "string" ? data.slug : "",
    });
  }
  return result;
}
