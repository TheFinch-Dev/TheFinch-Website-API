import { z } from "zod";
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
function uploadedMediaReferences(content: PageContent) {
  const html = render(content);
  const sources = [...html.matchAll(/\b(src|srcset)="([^"]*)"/g)].flatMap((match) =>
    match[1] === "src" ? [match[2]] : match[2].split(",").map((item) => item.trim().split(/\s+/)[0]),
  );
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
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (input.page - 1) * 25,
      take: 25,
    }),
  ]);
  return { items, total, page: input.page, pageSize: 25 };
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
  const draft = clean(page.draft);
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
  return { content, html: render(content) };
}

export async function savePage(
  userId: string,
  id: string | undefined,
  raw: unknown,
) {
  const input = saveInput.parse(raw),
    content = clean(input.content);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    await enforceRateLimit(tx, `page-save:${userId}`, 60);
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
        firstPublishedAt: true,
        publishedRevisionId: true,
      },
    });
    if (!page) throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
    if (page.version !== input.version)
      throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    const content = clean(page.draft);
    publishable(content);
    const revision = await tx.cmsPageRevision.create({
      data: {
        pageId: id,
        actorId: userId,
        content: content as Prisma.InputJsonValue,
      },
    });
    const mediaIds = uploadedMediaReferences(content).map((src) => src.slice("/blog-media/".length));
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
    select: { kind: true, path: true, publishedRevisionId: true },
  });
  if (!page?.publishedRevisionId)
    throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
  const revision = await db.cmsPageRevision.findFirst({
    where: { id: page.publishedRevisionId, page: { path: pathname } },
    select: { content: true, createdAt: true },
  });
  if (!revision) throw new AccessError(m.notFound, 404, "PAGE_NOT_FOUND");
  const content = clean(revision.content);
  return {
    kind: page.kind,
    path: page.path,
    content,
    html: render(content),
    publishedAt: revision.createdAt,
  };
}
