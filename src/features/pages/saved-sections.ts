import { z } from "zod";
import { createHash } from "node:crypto";
import { db } from "../../lib/db.ts";
import {
  requirePermission,
  withAccessChange,
  type Tx,
} from "../../lib/access.ts";
import { AccessError } from "../../lib/errors.ts";
import { enforceRateLimit } from "../../lib/rate-limit.ts";
import { messages as m } from "../../lib/messages.ts";
import type { Prisma } from "../../generated/prisma/client.ts";
import type { PageContent } from "../blog-posts/blog-validation.ts";
import { homeRegistry } from "./home-contract.ts";

const allowed = new Set<string>([
  ...homeRegistry.map(([type]) => type),
  "Hero",
  "ImageText",
  "Process",
  "Testimonials",
  "TwoColumns",
  "FeatureCards",
  "Card",
  "FAQ",
  "FaqItem",
  "Table",
  "Heading",
  "Text",
  "List",
  "Quote",
  "Image",
  "Video",
  "Button",
]);
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,191}$/);
const nodeSchema = z
  .object({
    type: z.string().refine((t) => allowed.has(t)),
    props: z.object({ id: identifier }).catchall(z.json()),
  })
  .strict();
const storedNode = nodeSchema.extend({ variantOf: identifier.optional() });
const input = z
  .object({
    name: z.string().trim().min(1).max(120),
    node: nodeSchema,
    version: z.number().int().nonnegative(),
    variantOf: identifier.optional(),
    usageKey: z.string().length(64).optional(),
  })
  .strict();
const scope = { contentType: "PAGE", kind: "SECTION" };
type RecordValue = Record<string, unknown>;
const object = (v: unknown): v is RecordValue =>
  !!v && typeof v === "object" && !Array.isArray(v);

function checkTree(v: unknown, depth = 0) {
  if (depth > 40) throw new AccessError(m.contentInvalid, 400);
  if (Array.isArray(v))
    return v.forEach((child) => checkTree(child, depth + 1));
  if (!object(v)) return;
  if (
    "sharedSection" in v ||
    Object.hasOwn(v, "__proto__") ||
    Object.hasOwn(v, "constructor") ||
    (typeof v.type === "string" &&
      object(v.props) &&
      !nodeSchema.safeParse(v).success)
  )
    throw new AccessError(m.contentInvalid, 400, "INVALID_SECTION");
  for (const child of Object.values(v)) checkTree(child, depth + 1);
}

const select = {
  id: true,
  name: true,
  version: true,
  updatedAt: true,
} as const;
type Page = { id: string; title: string; path: string };
type Usage = Page & { placements: number };

export function groupUsage(rows: (Page & { links: unknown })[]) {
  const index = new Map<string, Usage[]>();
  for (const { links, ...page } of rows) {
    const values: unknown =
      typeof links === "string" ? JSON.parse(links) : links;
    if (!Array.isArray(values)) continue;
    const counts = new Map<string, number>();
    for (const id of values)
      if (typeof id === "string") counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const [id, placements] of counts) {
      const pages = index.get(id) ?? [];
      pages.push({ ...page, placements });
      index.set(id, pages);
    }
  }
  return index;
}

// Read the authoritative draft links in one projection, without loading page
// bodies or including detached copies and historical publication snapshots.
export async function sectionUsage(client: Pick<Tx, "$queryRaw">) {
  const rows = await client.$queryRaw<(Page & { links: unknown })[]>`
   SELECT id,title,path,JSON_EXTRACT(draft,'$.puck.content[*].props.sharedSection.id') AS links
   FROM CmsPage WHERE kind='PAGE' HAVING links IS NOT NULL ORDER BY path,id`;
  return groupUsage(rows);
}
function impact(pages: Usage[] = []) {
  return {
    pages,
    usageKey: createHash("sha256").update(JSON.stringify(pages)).digest("hex"),
  };
}

export async function savedSections(userId: string, id?: string) {
  await requirePermission(db, userId, "cms.page.read");
  if (id === "versions")
    return {
      items: await db.cmsDesign.findMany({
        where: scope,
        select,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      }),
    };
  if (!id) {
    const items = await db.$queryRaw<
      {
        id: string;
        name: string;
        version: number;
        updatedAt: Date;
        variantOf: string | null;
      }[]
    >`
      SELECT id,name,version,updatedAt,JSON_UNQUOTE(JSON_EXTRACT(draft,'$.variantOf')) AS variantOf
      FROM CmsDesign WHERE contentType='PAGE' AND kind='SECTION' ORDER BY updatedAt DESC,id DESC`;
    const usage = items.length
      ? await sectionUsage(db)
      : new Map<string, Usage[]>();
    return {
      items: items.map((item) => ({ ...item, ...impact(usage.get(item.id)) })),
    };
  }
  const row = await db.cmsDesign.findFirst({
    where: { ...scope, id },
    select: { ...select, draft: true },
  });
  if (!row) throw new AccessError(m.notFound, 404);
  const { draft, ...meta } = row;
  const { variantOf, ...node } = storedNode.parse(draft);
  return {
    ...meta,
    node,
    variantOf,
    ...impact((await sectionUsage(db)).get(row.id)),
  };
}

export async function saveSection(
  userId: string,
  id: string | undefined,
  raw: unknown,
) {
  const data = input.parse(raw);
  checkTree(data.node);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    await enforceRateLimit(tx, "page-section:" + userId, 60);
    const existing = id
      ? await tx.cmsDesign.findFirst({
          where: { ...scope, id },
          select: { version: true, draft: true },
        })
      : null;
    if (id && !existing) throw new AccessError(m.notFound, 404);
    if ((existing?.version ?? 0) !== data.version)
      throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    const previous = existing ? storedNode.parse(existing.draft) : null;
    if (previous && (previous.type !== data.node.type || data.variantOf))
      throw new AccessError(m.contentInvalid, 400);
    const usage = impact(id ? (await sectionUsage(tx)).get(id) : []);
    if (id && data.usageKey !== usage.usageKey)
      throw new AccessError(
        "Linked pages have changed. Review the current list before updating.",
        409,
        "SECTION_USAGE_CHANGED",
      );
    if (data.variantOf) {
      const parent = await tx.cmsDesign.findFirst({
        where: { ...scope, id: data.variantOf },
        select: { draft: true, name: true },
      });
      if (
        !parent ||
        storedNode.parse(parent.draft).type !== data.node.type ||
        parent.name === data.name
      )
        throw new AccessError(
          "Choose a different name for this variant.",
          400,
          "INVALID_VARIANT",
        );
    }
    const variantOf = previous?.variantOf ?? data.variantOf;
    const fields = {
      name: data.name,
      draft: {
        ...data.node,
        ...(variantOf ? { variantOf } : {}),
      } as Prisma.InputJsonValue,
    };
    const saved = id
      ? await tx.cmsDesign.update({
          where: { id },
          data: { ...fields, version: { increment: 1 } },
          select,
        })
      : await tx.cmsDesign.create({
          data: { ...fields, ...scope, createdById: userId, version: 1 },
          select,
        });
    await tx.auditEvent.create({
      data: {
        actor: userId,
        action: id ? "page.section_updated" : "page.section_created",
        target: saved.id,
        details: {
          version: saved.version,
          linkedPages: usage.pages.length,
          ...(variantOf ? { variantOf } : {}),
        },
      },
    });
    return { ...saved, node: data.node, variantOf, ...usage };
  });
}

// Each occurrence keeps its page ID. Namespace slot children so a section can
// appear more than once without sharing Puck selectors across occurrences.
function instance(value: unknown, id: string): unknown {
  let index = 0;
  function visit(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(visit);
    if (!object(v)) return v;
    const copy = Object.fromEntries(
      Object.entries(v).map(([key, child]) => [key, visit(child)]),
    );
    if (
      typeof v.type === "string" &&
      object(copy.props) &&
      typeof copy.props.id === "string"
    )
      copy.props.id = id + "-slot-" + ++index;
    return copy;
  }
  return visit(value);
}

const link = z.object({
  id: identifier,
  version: z.number().int().nonnegative(),
});
export async function resolveSections(
  content: PageContent,
  load: (
    ids: string[],
  ) => Promise<{ id: string; name: string; version: number; draft: unknown }[]>,
  mode: "read" | "save" | "publish" = "read",
): Promise<PageContent> {
  const puck = content.puck;
  if (!object(puck) || !Array.isArray(puck.content)) return content;
  const refs = puck.content.map((item) =>
    object(item) && object(item.props) && item.props.sharedSection != null
      ? link.parse(item.props.sharedSection)
      : null,
  );
  const ids = [...new Set(refs.flatMap((r) => (r ? [r.id] : [])))];
  if (!ids.length) return content;
  const records = new Map((await load(ids)).map((row) => [row.id, row]));
  const nodes = puck.content.map((node, i) => {
    const ref = refs[i];
    if (!ref) return node;
    if (!object(node) || !object(node.props))
      throw new AccessError(m.contentInvalid, 400);
    const row = records.get(ref.id);
    if (!row)
      throw new AccessError(
        "A linked section is unavailable.",
        409,
        "SECTION_NOT_FOUND",
      );
    if (mode !== "read" && ref.version !== row.version)
      throw new AccessError(
        "A shared section changed. Refresh its draft before publishing.",
        409,
        "SECTION_CHANGED",
      );
    const source = storedNode.parse(row.draft);
    if (source.type !== node.type) throw new AccessError(m.contentInvalid, 400);
    const id = identifier.parse(node.props.id);
    return {
      type: source.type,
      props: {
        ...(instance(source.props, id) as RecordValue),
        id,
        ...(mode === "publish"
          ? {}
          : {
              sharedSection: {
                id: row.id,
                name: row.name,
                version: row.version,
              },
            }),
      },
    };
  });
  return {
    ...content,
    puck: { ...puck, content: nodes } as PageContent["puck"],
  };
}

export function linkedDraft(
  client: Pick<Tx, "cmsDesign">,
  content: PageContent,
  mode: "read" | "save" | "publish" = "read",
) {
  return resolveSections(
    content,
    (ids) =>
      client.cmsDesign.findMany({
        where: { ...scope, id: { in: ids } },
        select: { ...select, draft: true },
      }),
    mode,
  );
}
