import { z } from "zod";
import { linkedDraft } from "./saved-sections.ts";
import { publishedServiceMetadata } from "../services/published-metadata.ts";
import { resolveServiceLinks, serviceSnapshot } from "./service-links.ts";
import { portfolioMedia, portfolioSnapshot, resolvePortfolioLinks } from "./portfolio-links.ts";
import type { Prisma } from "../../generated/prisma/client.ts";
import { db } from "../../lib/db.ts";
import {
  requirePermission,
  hasPermission,
  withAccessChange,
} from "../../lib/access.ts";
import { AccessError } from "../../lib/errors.ts";
import { enforceRateLimit } from "../../lib/rate-limit.ts";
import { messages as m } from "../../lib/messages.ts";
import { assertResolvedImages } from "../blog-posts/blog-import.ts";
import { publicBlog } from "../blog-posts/service.ts";
import { cleanSection, renderSection } from "../blog-posts/blog-render.ts";
import {
  pageContent,
  type PageContent,
} from "../blog-posts/blog-validation.ts";

const pagePath = z
  .string()
  .max(191)
  .regex(/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)*$/, m.slugInvalid);
const kind = z.enum([
  "PAGE",
  "SOLUTION",
  "PORTFOLIO",
  "JOB",
  "TESTIMONIAL",
  "HIRE_US",
]);
const saveInput = z
  .object({
    kind,
    path: pagePath,
    content: pageContent,
    version: z.number().int().min(0),
  })
  .strict();
const action = z.object({ version: z.number().int().min(0) }).strict();
const listQuery = z
  .object({
    q: z.string().trim().max(100).default(""),
    kind: kind.optional(),
    status: z.enum(["all", "draft", "published"]).default("all"),
    page: z.coerce.number().int().min(1).max(10000).default(1),
  })
  .strict();

function clean(raw: unknown): PageContent {
  const content = pageContent.parse(raw);
  return { ...content, sections: content.sections.map(cleanSection) };
}
function render(content: PageContent) {
  return `<main class="cms-page">${content.sections.map((section) => renderSection(section, undefined, false)).join("")}</main>`;
}
function uploadedMediaReferences(content: PageContent, portfolio: boolean) {
  const html = render(content);
  const sources = [...html.matchAll(/\b(src|srcset)="([^"]*)"/g)].flatMap((match) =>
    match[1] === "src" ? [match[2]] : match[2].split(",").map((item) => item.trim().split(/\s+/)[0]),
  );
  if (portfolio) {
    const { cover, video } = portfolioMedia(content);
    sources.push(cover, video);
  }
  return [...new Set(sources.filter((src) => /^\/blog-media\/upload-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(src)))];
}
function publishable(content: PageContent) {
  if (!content.title.trim() || !content.sections.length)
    throw new AccessError(m.contentInvalid, 400, "PAGE_CONTENT_INCOMPLETE");
  assertResolvedImages(content.sections);
}

export async function listPages(userId: string, raw: unknown = {}) {
  await requirePermission(db, userId, "cms.page.read");
  const input = listQuery.parse(raw),
    where: Prisma.CmsPageWhereInput = {};
  if (input.q)
    where.OR = [
      { title: { contains: input.q } },
      { path: { contains: input.q } },
    ];
  if (input.kind) where.kind = input.kind;
  if (input.status === "published") where.publishedRevisionId = { not: null };
  if (input.status === "draft") where.publishedRevisionId = null;
  const [total, items] = await Promise.all([
    db.cmsPage.count({ where }),
    db.cmsPage.findMany({
      where,
      select: {
        id: true,
        kind: true,
        title: true,
        path: true,
        version: true,
        publishedRevisionId: true,
        updatedAt: true,
        draft: true,
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (input.page - 1) * 25,
      take: 25,
    }),
  ]);
  return {
    items: items.map(({ draft, ...item }) => {
      const value = draft && typeof draft === "object" ? draft as Record<string, unknown> : {};
      const featured = value.featuredImage && typeof value.featuredImage === "object" ? value.featuredImage as Record<string, unknown> : {};
      const puck = value.puck && typeof value.puck === "object" ? value.puck as Record<string, unknown> : {};
      const root = puck.root && typeof puck.root === "object" ? puck.root as Record<string, unknown> : {};
      const rootProps = root.props && typeof root.props === "object" ? root.props as Record<string, unknown> : {};
      return {
        ...item,
        featuredImage: typeof featured.src === "string" ? featured.src : typeof rootProps.featuredImage === "string" ? rootProps.featuredImage : "",
        caseStudyVideo: typeof rootProps.caseStudyVideo === "string" ? rootProps.caseStudyVideo : "",
        caseStudyTags: typeof rootProps.caseStudyTags === "string" ? rootProps.caseStudyTags : "",
        caseStudyDescription: typeof rootProps.caseStudyDescription === "string" ? rootProps.caseStudyDescription : "",
      };
    }),
    total,
    page: input.page,
    pageSize: 25,
  };
}

async function resolveHomeBlog(content: PageContent): Promise<PageContent> {
  const puck = content.puck;
  if (!puck || typeof puck !== "object" || Array.isArray(puck) || !Array.isArray(puck.content)) return content;
  const blogs = puck.content.flatMap((node, index) => {
    if (!node || typeof node !== "object" || Array.isArray(node) || node.type !== "HomeBlog") return [];
    const props = node.props;
    return props && typeof props === "object" && !Array.isArray(props) && props.source === "latest"
      ? [{ index, node, props }] : [];
  });
  if (!blogs.length) return content;
  const listing = await publicBlog(undefined, 1, "", "", 6);
  if (!listing?.posts) return content;
  const items = listing.posts.filter(post => post.featuredImage?.src).slice(0, 3).map(post => ({
    title: post.title, slug: post.slug, author: post.author, image: post.featuredImage!.src,
    category: post.categories.map(category => category.name).join(", "), publishedOn: post.publishedAt.toISOString(),
  }));
  const nodes = [...puck.content];
  for (const {index, node, props} of blogs) nodes[index] = {...node, props: {...props, items}};
  return {...content, puck: {...puck, content: nodes}};
}

export async function getPage(userId: string, id: string) {
  const user = await requirePermission(db, userId, "cms.page.read");
  const page = await db.cmsPage.findUnique({
    where: { id },
    include: {
      revisions: {
        select: { id: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 25,
      },
      wordpressSource: {
        select: {
          sourceSite: true,
          sourceId: true,
          sourceType: true,
          sourceStatus: true,
          sourceHash: true,
          source: true,
        },
      },
    },
  });
  if (!page) throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
  const draft = await resolveHomeBlog(await resolveServiceLinks(await linkedDraft(db, clean(page.draft)), publishedServiceCards, true));
  return {
    ...page,
    draft,
    html: render(draft),
    canEdit: hasPermission(user, "cms.page.edit"),
    canPublish: hasPermission(user, "cms.page.publish"),
  };
}

export async function previewPage(userId: string, raw: unknown) {
  await requirePermission(db, userId, "cms.page.read");
  await enforceRateLimit(db, `page-preview:${userId}`, 120);
  const content = clean(
    z.object({ content: pageContent }).strict().parse(raw).content,
  );
  const preview = await resolveHomeBlog(await resolveServiceLinks(await linkedDraft(db, content), publishedServiceCards, true));
  return { content: preview, html: render(preview) };
}

export async function savePage(
  userId: string,
  id: string | undefined,
  raw: unknown,
) {
  const input = saveInput.parse(raw);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    await enforceRateLimit(tx, `page-save:${userId}`, 60);
    const content = serviceSnapshot(await linkedDraft(tx, clean(input.content), "save"));
    const current = id
      ? await tx.cmsPage.findUnique({
          where: { id },
          select: {
            id: true,
            version: true,
            firstPublishedAt: true,
            path: true,
          },
        })
      : null;
    if (id && !current)
      throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
    if (current && current.version !== input.version)
      throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    if (current?.firstPublishedAt && current.path !== input.path)
      throw new AccessError(m.slugLocked, 409, "PAGE_PATH_LOCKED");
    const page = current
      ? await tx.cmsPage.update({
          where: { id: current.id },
          select: { id: true, version: true },
          data: {
            kind: input.kind,
            title: content.title,
            path: input.path,
            draft: content as Prisma.InputJsonValue,
            version: { increment: 1 },
          },
        })
      : await tx.cmsPage.create({
          select: { id: true, version: true },
          data: {
            kind: input.kind,
            title: content.title,
            path: input.path,
            draft: content as Prisma.InputJsonValue,
            createdById: userId,
          },
        });
    await tx.auditEvent.create({
      data: {
        actor: userId,
        action: "page.draft_saved",
        target: page.id,
        details: { version: page.version },
      },
    });
    return page;
  });
}

export async function publishPage(userId: string, id: string, raw: unknown) {
  const input = action.parse(raw);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.publish");
    await enforceRateLimit(tx, `page-publish:${userId}`, 30);
    const page = await tx.cmsPage.findUnique({
      where: { id },
      select: {
        version: true,
        draft: true,
        kind: true,
        firstPublishedAt: true,
        publishedRevisionId: true,
      },
    });
    if (!page) throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
    if (page.version !== input.version)
      throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    const content = serviceSnapshot(portfolioSnapshot(await linkedDraft(tx, clean(page.draft), "publish")));
    publishable(content);
    const revision = await tx.cmsPageRevision.create({
      data: {
        pageId: id,
        actorId: userId,
        content: content as Prisma.InputJsonValue,
      },
    });
    const mediaIds = uploadedMediaReferences(content, page.kind === "PORTFOLIO").map((src) => src.slice("/blog-media/".length));
    if (mediaIds.length) await tx.cmsPageMediaReference.createMany({ data: mediaIds.map((mediaId) => ({ revisionId: revision.id, mediaId })), skipDuplicates: true });
    await tx.cmsPage.update({
      where: { id },
      data: {
        publishedRevisionId: revision.id,
        firstPublishedAt: page.firstPublishedAt ?? new Date(),
        version: { increment: 1 },
      },
    });
    await tx.auditEvent.create({
      data: {
        actor: userId,
        action: "page.publish",
        target: id,
        details: { previousRevisionId: page.publishedRevisionId },
      },
    });
    return { id };
  });
}

export async function publicPage(pathname: string) {
  const page = await db.cmsPage.findUnique({
    where: { path: pagePath.parse(pathname) },
    select: { id: true, kind: true, path: true, publishedRevisionId: true },
  });
  if (!page?.publishedRevisionId)
    throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
  const revision = await db.cmsPageRevision.findFirst({
    where: { id: page.publishedRevisionId, page: { path: pathname } },
    select: { content: true, createdAt: true },
  });
  if (!revision) throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
  const withCases = await resolvePortfolioLinks(portfolioSnapshot(clean(revision.content)), (ids) =>
    db.cmsPage.findMany({
      where: {
        kind: "PORTFOLIO",
        id: { in: ids, not: page.id },
        publishedRevisionId: { not: null },
      },
      select: {
        id: true,
        path: true,
        publishedRevision: { select: { pageId: true, content: true } },
      },
    }),
  );
  const content = await resolveHomeBlog(await resolveServiceLinks(withCases, publishedServiceCards));
  return {
    kind: page.kind,
    path: page.path,
    content,
    html: render(content),
    publishedAt: revision.createdAt,
  };
}

async function publishedServiceCards(ids: string[], types: string[]) {
    const services = await db.servicePage.findMany({
      where: { publishedRevisionId: { not: null }, OR: [
        { id: { in: ids } }, { serviceTypes: { some: { serviceTypeId: { in: types } } } },
      ] },
      orderBy: [{ listingPosition: "asc" }, { id: "asc" }],
      select: { id: true, publishedRevisionId: true, serviceTypes: { select: { serviceTypeId: true } } },
    });

    const current = await publishedServiceMetadata(services);
    return services.flatMap(service => {
      const metadata = current.get(service.id);
      if (!metadata) return [];
      return [{ id: service.id, ...metadata,
        serviceTypes: service.serviceTypes.map(t => ({ id: t.serviceTypeId })) }];
    });
}
