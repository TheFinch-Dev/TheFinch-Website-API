import { z } from "zod";
import { db } from "../../lib/db.ts";
import { requirePermission, withAccessChange } from "../../lib/access.ts";
import { AccessError } from "../../lib/errors.ts";
import { enforceRateLimit } from "../../lib/rate-limit.ts";
import { messages as m } from "../../lib/messages.ts";

const photo = z.string().trim().max(1000).refine(
  (value) => !value || value.startsWith("/") || /^https:\/\//.test(value),
  m.authorPhotoInvalid,
);
export const authorInput = z.object({
  name: z.string().trim().min(1, m.authorNameRequired).max(120, m.authorNameRequired),
  email: z.string().trim().email(m.authorEmailInvalid).max(191, m.authorEmailInvalid),
  photoUrl: photo.optional().default(""),
  bio: z.string().trim().max(4000, m.authorBioInvalid).default(""),
  version: z.number().int().min(0).optional(),
}).strict();
export const authorQuery = z.object({ q: z.string().trim().max(100).default(""), page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();

const visible = { id: true, name: true, email: true, photoUrl: true, bio: true, version: true, createdAt: true, updatedAt: true } as const;
export async function listAuthors(userId: string, raw: unknown) {
  await requirePermission(db, userId, "cms.blog.read");
  const { q, page } = authorQuery.parse(raw);
  const where = q ? { OR: [{ name: { contains: q } }, { email: { contains: q } }] } : {};
  const [items, total] = await db.$transaction([
    db.blogAuthor.findMany({ where, select: visible, orderBy: [{ name: "asc" }, { id: "asc" }], take: 25, skip: (page - 1) * 25 }),
    db.blogAuthor.count({ where }),
  ]);
  return { items, total, page };
}
export async function getAuthor(userId: string, id: string) {
  await requirePermission(db, userId, "cms.blog.read");
  const author = await db.blogAuthor.findUnique({ where: { id }, select: visible });
  if (!author) throw new AccessError(m.notFound, 404, "BLOG_AUTHOR_NOT_FOUND");
  return author;
}
export async function saveAuthor(userId: string, id: string | undefined, raw: unknown) {
  const input = authorInput.parse(raw);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.blog.edit");
    await enforceRateLimit(tx, `blog-author:${userId}`, 30);
    const data = { name: input.name, email: input.email.toLowerCase(), photoUrl: input.photoUrl || null, bio: input.bio };
    try {
      if (!id) {
        const author = await tx.blogAuthor.create({ data, select: visible });
        await tx.auditEvent.create({ data: { actor: userId, action: "blog.author_created", target: author.id, details: {} } });
        return author;
      }
      const current = await tx.blogAuthor.findUnique({ where: { id }, select: { version: true } });
      if (!current) throw new AccessError(m.notFound, 404, "BLOG_AUTHOR_NOT_FOUND");
      if (input.version !== current.version) throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
      const author = await tx.blogAuthor.update({ where: { id }, data: { ...data, version: { increment: 1 } }, select: visible });
      await tx.auditEvent.create({ data: { actor: userId, action: "blog.author_updated", target: author.id, details: {} } });
      return author;
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw new AccessError(m.authorEmailTaken, 409, "BLOG_AUTHOR_EMAIL_TAKEN", { email: [m.authorEmailTaken] });
      throw error;
    }
  });
}
