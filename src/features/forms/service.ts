import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.ts";
import { db } from "../../lib/db.ts";
import { requirePermission, withAccessChange } from "../../lib/access.ts";
import { AccessError } from "../../lib/errors.ts";
import { enforceRateLimit } from "../../lib/rate-limit.ts";
import { messages as m } from "../../lib/messages.ts";
import { visibleByCondition } from "./conditions.ts";

const object = z.record(z.string(), z.unknown());
const formDraft = z.object({
  title: z.string().trim().min(1).max(200),
  active: z.boolean(),
  status: z.string().max(40),
  fields: z.array(z.unknown()).max(300),
  settings: object,
  confirmations: z.unknown(),
  notifications: z.unknown(),
  sourceReferences: object,
  reasons: z.array(z.string().max(120)).max(40),
}).passthrough();
const action = z.object({ version: z.number().int().min(0) }).strict();
const entryAction = z.object({ version: z.number().int().min(0), isRead: z.boolean().optional(), isStarred: z.boolean().optional(), status: z.enum(["ACTIVE", "SPAM", "TRASH"]).optional() }).strict().refine((value) => value.isRead !== undefined || value.isStarred !== undefined || value.status !== undefined);
const slug = z.string().trim().min(1).max(160).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export type FormDraft = z.infer<typeof formDraft>;

export async function listForms(userId: string, raw: unknown = {}) {
  await requirePermission(db, userId, "cms.page.read");
  const input = z.object({ q: z.string().trim().max(100).default(""), page: z.coerce.number().int().min(1).max(10000).default(1) }).strict().parse(raw);
  const where: Prisma.CmsFormWhereInput = input.q ? { OR: [{ title: { contains: input.q } }, { slug: { contains: input.q } }] } : {};
  const [total, forms] = await Promise.all([
    db.cmsForm.count({ where }),
    db.cmsForm.findMany({ where, select: { id: true, sourceId: true, sourceHash: true, title: true, slug: true, version: true, publishedRevisionId: true, firstPublishedAt: true, draft: true, updatedAt: true }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], skip: (input.page - 1) * 25, take: 25 }),
  ]);
  return { items: forms.map(({ draft, ...form }) => ({ ...form, reviewRequired: Boolean((draft as FormDraft).reasons?.length) })), total, page: input.page, pageSize: 25 };
}

export async function getForm(userId: string, id: string) {
  await requirePermission(db, userId, "cms.page.read");
  const form = await db.cmsForm.findUnique({ where: { id }, include: { revisions: { select: { id: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 25 } } });
  if (!form) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
  return form;
}

function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (/(?:password|secret|token|api[_-]?key|license)/i.test(key) && typeof item === "string" && item) return [key, "[REDACTED]"];
    return [key, redactSecrets(item)];
  }));
}

export async function exportFormPackage(userId: string, id: string) {
  await requirePermission(db, userId, "cms.page.read");
  const form = await db.cmsForm.findUnique({ where: { id }, select: { id: true, sourceId: true, title: true, slug: true, draft: true, updatedAt: true } });
  if (!form) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
  const payload = { packageType: "thefinch-form", schemaVersion: 1, exportedAt: new Date().toISOString(), form: { sourceId: form.sourceId, title: form.title, slug: form.slug, draft: redactSecrets(form.draft), updatedAt: form.updatedAt } };
  await db.auditEvent.create({ data: { actor: userId, action: "form.draft_exported", target: form.id, details: { schemaVersion: 1 } } });
  const name = form.title.normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "form";
  return new Response(JSON.stringify(payload, null, 2), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename=\"${name}.thefinch-form.json\"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}

const formPackageInput = z.object({
  packageType: z.literal("thefinch-form"),
  schemaVersion: z.literal(1),
  exportedAt: z.string().datetime().optional(),
  form: z.object({ sourceId: z.number().int().positive().nullable(), title: z.string().trim().min(1).max(200), slug, draft: formDraft }).strict(),
}).strict();

async function formImportPreview(tx: Prisma.TransactionClient | typeof db, raw: unknown) {
  const input = formPackageInput.parse(raw);
  const sourceConflict = input.form.sourceId === null ? null : await tx.cmsForm.findFirst({ where: { sourceId: input.form.sourceId }, select: { id: true, title: true } });
  let suggestedSlug = input.form.slug;
  if (await tx.cmsForm.findUnique({ where: { slug: suggestedSlug }, select: { id: true } })) {
    let suffix = 2;
    while (await tx.cmsForm.findUnique({ where: { slug: `${input.form.slug}-import-${suffix}` }, select: { id: true } })) suffix++;
    suggestedSlug = `${input.form.slug}-import-${suffix}`;
  }
  return { input, sourceConflict, suggestedSlug, slugConflict: suggestedSlug !== input.form.slug };
}

export async function previewFormImport(userId: string, raw: unknown) {
  await requirePermission(db, userId, "cms.page.read");
  const preview = await formImportPreview(db, raw);
  return { valid: true, canImport: !preview.sourceConflict, sourceIdConflict: Boolean(preview.sourceConflict), slugConflict: preview.slugConflict, suggestedSlug: preview.suggestedSlug, title: preview.input.form.title, fieldCount: preview.input.form.draft.fields.length, sourceId: preview.input.form.sourceId };
}

export async function importFormPackage(userId: string, raw: unknown) {
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    const preview = await formImportPreview(tx, raw);
    if (preview.sourceConflict) throw new AccessError(m.conflict, 409, "FORM_SOURCE_ID_CONFLICT");
    const safeDraft = formDraft.parse(redactSecrets(preview.input.form.draft));
    const form = await tx.cmsForm.create({ select: { id: true, title: true, slug: true, version: true }, data: { title: preview.input.form.title, slug: preview.suggestedSlug, draft: safeDraft as Prisma.InputJsonValue, createdById: userId } });
    await tx.auditEvent.create({ data: { actor: userId, action: "form.package_imported", target: form.id, details: { schemaVersion: 1, sourceId: preview.input.form.sourceId, fieldCount: preview.input.form.draft.fields.length } } });
    return { ...form, importedAsNewDraft: true, sourceId: preview.input.form.sourceId };
  });
}

export async function listEntries(userId: string, formId: string, raw: unknown = {}) {
  await requirePermission(db, userId, "cms.page.read");
  const input = z.object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    view: z.enum(["all", "unread", "starred", "spam", "trash"]).default("all"),
    field: z.string().trim().max(80).optional(),
    operator: z.enum(["contains", "equals", "startsWith", "endsWith"]).default("contains"),
    value: z.string().trim().max(200).optional(),
  }).strict().parse(raw);
  const where: Prisma.CmsFormEntryWhereInput = { formId };
  if (input.view === "spam") where.status = "SPAM";
  else if (input.view === "trash") where.status = "TRASH";
  else {
    where.status = "ACTIVE";
    if (input.view === "unread") where.isRead = false;
    if (input.view === "starred") where.isStarred = true;
  }
  if (input.field && input.value) {
    const condition = input.operator === "equals" ? { equals: input.value }
      : input.operator === "startsWith" ? { string_starts_with: input.value }
      : input.operator === "endsWith" ? { string_ends_with: input.value }
      : { string_contains: input.value };
    const safePath = input.field.replaceAll('"', '\\"');
    where.values = { path: `$."${safePath}"`, ...condition };
  }
  const [total, items, counts] = await Promise.all([
    db.cmsFormEntry.count({ where }),
    db.cmsFormEntry.findMany({ where, select: { id: true, values: true, sourceMetadata: true, analyticsConsent: true, source: true, sourceSite: true, sourceEntryId: true, status: true, isRead: true, isStarred: true, version: true, createdAt: true, _count: { select: { notes: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (input.page - 1) * 25, take: 25 }),
    db.cmsFormEntry.groupBy({ by: ["status", "isRead", "isStarred"], where: { formId }, _count: { _all: true } }),
  ]);
  return {
    items, total, page: input.page, pageSize: 25,
    counts: counts.reduce((result, row) => {
      const count = row._count._all;
      result.all += row.status === "ACTIVE" ? count : 0;
      result.unread += row.status === "ACTIVE" && !row.isRead ? count : 0;
      result.starred += row.status === "ACTIVE" && row.isStarred ? count : 0;
      result.spam += row.status === "SPAM" ? count : 0;
      result.trash += row.status === "TRASH" ? count : 0;
      return result;
    }, { all: 0, unread: 0, starred: 0, spam: 0, trash: 0 }),
  };
}

function csvCell(raw: unknown) {
  let value = Array.isArray(raw) ? raw.map((item) => String(item ?? "")).join(", ") : typeof raw === "string" ? raw : raw == null ? "" : JSON.stringify(raw);
  if (/^[\t\r\n ]*[=+@-]/.test(value)) value = "'" + value;
  return `"${value.replaceAll('"', '""')}"`;
}

export async function exportEntriesCsv(userId: string, formId: string) {
  await requirePermission(db, userId, "cms.page.read");
  const form = await db.cmsForm.findUnique({ where: { id: formId }, select: { title: true, draft: true } });
  if (!form) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
  const total = await db.cmsFormEntry.count({ where: { formId } });
  if (total > 20_000) throw new AccessError(m.contentInvalid, 413, "FORM_EXPORT_LIMIT");
  const items = await db.cmsFormEntry.findMany({
    where: { formId },
    select: { id: true, values: true, analyticsConsent: true, source: true, sourceSite: true, sourceEntryId: true, status: true, isRead: true, isStarred: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 20_000,
  });
  const draft = typeof form.draft === "string" ? JSON.parse(form.draft) : form.draft;
  const fields = Array.isArray((draft as { fields?: unknown[] } | null)?.fields) ? (draft as { fields: Record<string, unknown>[] }).fields : [];
  const columns = fields.flatMap((field) => {
    const id = String(field.id ?? "");
    return id ? [{ id, label: String(field.label ?? `Field ${id}`).slice(0, 160) }] : [];
  });
  const fixed = ["entry_id", "received_at", "status", "read", "starred", "analytics_consent", "source", "source_site", "wordpress_entry_id"];
  const header = [...fixed, ...columns.map((field) => `${field.label} [${field.id}]`)];
  const csv = [header.map(csvCell).join(","), ...items.map((entry) => {
    const values = (entry.values && typeof entry.values === "object" && !Array.isArray(entry.values) ? entry.values : {}) as Record<string, unknown>;
    return [entry.id, entry.createdAt, entry.status, entry.isRead ? "read" : "unread", entry.isStarred ? "yes" : "no", entry.analyticsConsent ? "yes" : "no", entry.source, entry.sourceSite ?? "", entry.sourceEntryId ?? "", ...columns.map((field) => values[field.id] ?? "")].map(csvCell).join(",");
  })].join("\r\n");
  await db.auditEvent.create({ data: { actor: userId, action: "form.entries_exported", target: formId, details: { rowCount: items.length, fieldCount: columns.length } } });
  const safeName = String(form.title || "form").normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "form";
  return new Response("\uFEFF" + csv, { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename=\"${safeName}-entries.csv\"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function listEntryNotes(userId: string, formId: string, entryId: string, raw: unknown = {}) {
  await requirePermission(db, userId, "cms.page.read");
  const input = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict().parse(raw);
  const entry = await db.cmsFormEntry.findFirst({ where: { id: entryId, formId }, select: { id: true } });
  if (!entry) throw new AccessError(m.notFound, 404, "FORM_ENTRY_NOT_FOUND");
  const where = { entryId };
  const [total, items] = await Promise.all([
    db.cmsFormEntryNote.count({ where }),
    db.cmsFormEntryNote.findMany({ where, select: { id: true, body: true, author: true, noteType: true, subType: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], skip: (input.page - 1) * 25, take: 25 }),
  ]);
  return { items, total, page: input.page, pageSize: 25 };
}

export async function updateEntry(userId: string, formId: string, entryId: string, raw: unknown) {
  const input = entryAction.parse(raw);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    const current = await tx.cmsFormEntry.findFirst({ where: { id: entryId, formId }, select: { version: true } });
    if (!current) throw new AccessError(m.notFound, 404, "FORM_ENTRY_NOT_FOUND");
    if (current.version !== input.version) throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    const updated = await tx.cmsFormEntry.update({ where: { id: entryId }, data: { ...(input.isRead === undefined ? {} : { isRead: input.isRead }), ...(input.isStarred === undefined ? {} : { isStarred: input.isStarred }), ...(input.status === undefined ? {} : { status: input.status }), version: { increment: 1 } }, select: { id: true, status: true, isRead: true, isStarred: true, version: true } });
    await tx.auditEvent.create({ data: { actor: userId, action: "form.entry_updated", target: entryId, details: { formId, fields: Object.keys(input).filter((key) => key !== "version") } } });
    return updated;
  });
}

export async function bulkUpdateEntries(userId: string, formId: string, raw: unknown) {
  const input = z.object({ entries: z.array(z.object({ id: z.string().min(1).max(191), version: z.number().int().min(0) }).strict()).min(1).max(200), isRead: z.boolean().optional(), isStarred: z.boolean().optional(), status: z.enum(["ACTIVE", "SPAM", "TRASH"]).optional() }).strict().refine((value) => value.isRead !== undefined || value.isStarred !== undefined || value.status !== undefined).refine((value) => new Set(value.entries.map((entry) => entry.id)).size === value.entries.length);
  const change = input.parse(raw);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    for (const entry of change.entries) {
      const result = await tx.cmsFormEntry.updateMany({ where: { id: entry.id, formId, version: entry.version }, data: { ...(change.isRead === undefined ? {} : { isRead: change.isRead }), ...(change.isStarred === undefined ? {} : { isStarred: change.isStarred }), ...(change.status === undefined ? {} : { status: change.status }), version: { increment: 1 } } });
      if (result.count !== 1) throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    }
    await tx.auditEvent.create({ data: { actor: userId, action: "form.entries_bulk_updated", target: formId, details: { count: change.entries.length, fields: ["isRead", "isStarred", "status"].filter((key) => key in change) } } });
    return { updated: change.entries.length };
  });
}

export async function saveForm(userId: string, id: string | undefined, raw: unknown) {
  const input = z.object({ slug, draft: formDraft, version: z.number().int().min(0) }).strict().parse(raw);
  if (Buffer.byteLength(JSON.stringify(input.draft), "utf8") > 1_000_000) throw new AccessError(m.contentInvalid, 413, "FORM_TOO_LARGE");
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.edit");
    await enforceRateLimit(tx, `form-save:${userId}`, 60);
    const current = id ? await tx.cmsForm.findUnique({ where: { id }, select: { id: true, version: true, firstPublishedAt: true, slug: true } }) : null;
    if (id && !current) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
    if (current && current.version !== input.version) throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    if (current?.firstPublishedAt && current.slug !== input.slug) throw new AccessError(m.conflict, 409, "FORM_SLUG_LOCKED");
    const form = current
      ? await tx.cmsForm.update({ where: { id: current.id }, select: { id: true, version: true }, data: { title: input.draft.title, slug: input.slug, draft: input.draft as Prisma.InputJsonValue, version: { increment: 1 } } })
      : await tx.cmsForm.create({ select: { id: true, version: true }, data: { title: input.draft.title, slug: input.slug, draft: input.draft as Prisma.InputJsonValue, createdById: userId } });
    await tx.auditEvent.create({ data: { actor: userId, action: "form.draft_saved", target: form.id, details: { version: form.version } } });
    return form;
  });
}

export async function publishForm(userId: string, id: string, raw: unknown) {
  const input = action.parse(raw);
  return withAccessChange(async (tx) => {
    await requirePermission(tx, userId, "cms.page.publish");
    await enforceRateLimit(tx, `form-publish:${userId}`, 30);
    const form = await tx.cmsForm.findUnique({ where: { id }, select: { title: true, slug: true, version: true, draft: true, firstPublishedAt: true, publishedRevisionId: true, wordpressSource: { select: { source: true } } } });
    if (!form) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
    if (form.version !== input.version) throw new AccessError(m.conflict, 409, "VERSION_CONFLICT");
    const draft = formDraft.parse(form.draft);
    const source = form.wordpressSource?.source;
    const sourceReasons = source && typeof source === "object" && !Array.isArray(source) && Array.isArray((source as Record<string, unknown>).reasons)
      ? (source as Record<string, unknown>).reasons as unknown[]
      : [];
    if (draft.reasons.length || sourceReasons.length) throw new AccessError(m.formReviewRequired, 409, "FORM_REVIEW_REQUIRED");
    const revision = await tx.cmsFormRevision.create({ data: { formId: id, actorId: userId, content: draft as Prisma.InputJsonValue } });
    await tx.cmsForm.update({ where: { id }, data: { publishedRevisionId: revision.id, firstPublishedAt: form.firstPublishedAt ?? new Date(), version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { actor: userId, action: "form.publish", target: id, details: { previousRevisionId: form.publishedRevisionId } } });
    return { id, slug: form.slug };
  });
}

export async function publicForm(formSlug: string) {
  const record = await db.cmsForm.findUnique({ where: { slug: slug.parse(formSlug) }, select: { title: true, publishedRevision: { select: { content: true } } } });
  if (!record?.publishedRevision) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
  const content = formDraft.parse(record.publishedRevision.content);
  const fields = content.fields.flatMap((rawField) => {
    if (!rawField || typeof rawField !== "object" || Array.isArray(rawField)) return [];
    const field = rawField as Record<string, unknown>;
    const allowed = ["id", "type", "label", "description", "placeholder", "isRequired", "choices", "inputs", "conditionalLogic", "visibility", "allowedExtensions", "maxFileSize", "maxFiles", "multipleFiles", "inputType", "size", "pageNumber", "rangeMin", "rangeMax", "maxLength"];
    return [{ ...Object.fromEntries(allowed.filter((key) => Object.hasOwn(field, key)).map((key) => [key, field[key]])) }];
  });
  const settings = Object.fromEntries(["button", "pagination", "labelPlacement", "descriptionPlacement", "requiredIndicator", "validationSummary"].filter((key) => Object.hasOwn(content.settings, key)).map((key) => [key, content.settings[key]]));
  return { title: record.title, fields, settings };
}

export const publicSubmission = z.object({
  submissionId: z.uuid().toLowerCase(),
  values: z.record(z.string(), z.union([z.string().max(5000), z.array(z.string().max(5000)).max(30)])),
  analyticsConsent: z.boolean().default(false),
  analyticsSessionId: z.uuid().toLowerCase().optional(),
}).strict().superRefine((input, context) => {
  if (input.analyticsConsent !== Boolean(input.analyticsSessionId)) {
    context.addIssue({
      code: "custom",
      path: ["analyticsSessionId"],
      message: m.analyticsSessionConsentRequired,
    });
  }
});

function valueForField(values: Record<string, string | string[]>, field: Record<string, unknown>) {
  const id = String(field.id ?? "");
  const direct = values[id];
  if (direct !== undefined) return direct;
  const nested = Object.entries(values).filter(([key]) => key.startsWith(`${id}.`)).flatMap(([, value]) => Array.isArray(value) ? value : [value]);
  return nested;
}

function fieldText(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value : value === undefined ? [] : [value]).map((part) => part.trim()).filter(Boolean).join(", ").slice(0, 4000);
}

export async function submitPublicInquiry(formSlug: string, raw: unknown, remoteAddress: string) {
  const input = publicSubmission.parse(raw);
  const form = await db.cmsForm.findUnique({ where: { slug: slug.parse(formSlug) }, select: { id: true, sourceId: true, sourceSite: true, title: true, publishedRevision: { select: { content: true } } } });
  if (!form?.publishedRevision || ![1, 3, 4, 5, 17].includes(form.sourceId ?? -1)) throw new AccessError(m.notFound, 404, "FORM_NOT_FOUND");
  const draft = formDraft.parse(form.publishedRevision.content);
  if (draft.reasons.length) throw new AccessError(m.formReviewRequired, 409, "FORM_REVIEW_REQUIRED");
  const fields = draft.fields.filter((rawField): rawField is Record<string, unknown> => Boolean(rawField) && typeof rawField === "object" && !Array.isArray(rawField));
  const values: Record<string, string | string[]> = { ...input.values };
  for (const field of fields) {
    const id = String(field.id ?? "");
    if (id && !Object.hasOwn(values, id)) values[id] = "";
  }
  for (const field of fields) {
    const type = String(field.type ?? "");
    if (!["text", "email", "phone", "textarea", "radio", "checkbox", "multi_choice", "number", "website", "name", "hidden", "html", "column_start", "column_end"].includes(type)) throw new AccessError(m.formReviewRequired, 409, "FORM_FIELD_UNSUPPORTED");
    if (type === "hidden" || type === "html" || type === "column_start" || type === "column_end") continue;
    const condition = visibleByCondition(field.conditionalLogic, values);
    if (condition === null) throw new AccessError(m.formReviewRequired, 409, "FORM_CONDITION_UNSUPPORTED");
    if (field.isRequired === true && condition && !fieldText(valueForField(values, field)).trim()) throw new AccessError(m.validation, 400, "FORM_REQUIRED_FIELD");
  }
  const labelMatch = (pattern: RegExp) => fields.find((field) => pattern.test(String(field.label ?? "")));
  const byType = (type: string) => fields.find((field) => field.type === type);
  const findText = (field: Record<string, unknown> | undefined) => field ? fieldText(valueForField(values, field)) : "";
  const nameField = byType("name") ?? labelMatch(/\bname\b/i);
  const email = findText(byType("email"));
  const phone = findText(byType("phone"));
  const name = findText(nameField);
  const company = findText(labelMatch(/company/i));
  const serviceFields = fields.filter((field) => ["multi_choice", "checkbox", "radio"].includes(String(field.type)) && /service|path/i.test(String(field.label ?? "")));
  const service = serviceFields.map(findText).filter(Boolean).join(", ").slice(0, 120);
  const budget = findText(labelMatch(/budget/i)).slice(0, 160);
  const timeline = findText(labelMatch(/timeline/i)).slice(0, 160);
  const description = fields.filter((field) => field.type === "textarea").map(findText).filter(Boolean).join("\n\n").slice(0, 4000);
  const lead = {
    submissionId: input.submissionId,
    name: name || "Website inquiry",
    email,
    phone,
    company,
    service,
    budget,
    timeline,
    description,
    status: "NEW_INQUIRY" as const,
    reportedSource: null,
  };
  const normalized = z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().email().max(191), phone: z.string().max(40), company: z.string().max(160), service: z.string().max(120), budget: z.string().max(160), timeline: z.string().max(160), description: z.string().max(4000), status: z.literal("NEW_INQUIRY"), reportedSource: z.null() }).strict().parse(lead);
  const fingerprint = createHash("sha256").update(JSON.stringify({ sourceFormId: form.sourceId, submissionId: input.submissionId, ...normalized, analyticsConsent: input.analyticsConsent, analyticsSessionId: input.analyticsSessionId ?? null })).digest("hex");
  const rateKey = `public-form:${createHash("sha256").update(`${form.id}:${remoteAddress || "unknown"}`).digest("hex")}`;
  try {
    await db.$transaction(async (tx) => {
      const existing = await tx.lead.findUnique({ where: { submissionId: input.submissionId }, select: { id: true, fingerprint: true, createdById: true, sourceFormId: true } });
      if (existing) {
        if (existing.createdById !== null || existing.sourceFormId !== form.sourceId || existing.fingerprint !== fingerprint) throw new AccessError(m.submissionConflict, 409, "SUBMISSION_CONFLICT");
        await tx.cmsFormEntry.upsert({ where: { formId_submissionId: { formId: form.id, submissionId: input.submissionId } }, create: { formId: form.id, submissionId: input.submissionId, fingerprint, values: input.values as Prisma.InputJsonValue, analyticsConsent: input.analyticsConsent, source: "PUBLIC", sourceSite: form.sourceSite }, update: {} });
        return;
      }
      await enforceRateLimit(tx, rateKey, 20);
      const created = await tx.lead.create({ data: { ...normalized, submissionId: input.submissionId, ownerId: null, createdById: null, sourceFormId: form.sourceId, source: "PUBLIC_FORM", analyticsConsent: input.analyticsConsent, analyticsSessionId: input.analyticsSessionId ?? null, fingerprint }, select: { id: true } });
      await tx.cmsFormEntry.create({ data: { formId: form.id, submissionId: input.submissionId, fingerprint, values: input.values as Prisma.InputJsonValue, analyticsConsent: input.analyticsConsent, source: "PUBLIC", sourceSite: form.sourceSite } });
      await tx.auditEvent.create({ data: { actor: "PUBLIC_FORM", action: "lead.created", target: created.id, details: { source: "PUBLIC_FORM", sourceFormId: form.sourceId } } });
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const existing = await db.lead.findUnique({ where: { submissionId: input.submissionId }, select: { fingerprint: true, createdById: true, sourceFormId: true } });
      if (existing?.createdById === null && existing.sourceFormId === form.sourceId && existing.fingerprint === fingerprint) return { accepted: true };
      throw new AccessError(m.submissionConflict, 409, "SUBMISSION_CONFLICT");
    }
    throw error;
  }
  return { accepted: true };
}
