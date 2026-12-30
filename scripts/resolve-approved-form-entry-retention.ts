import assert from "node:assert/strict";
import { db } from "../src/lib/db.ts";

const args = process.argv.slice(2);
const apply = args.length === 1 && args[0] === "--apply";
assert.ok(args.length === 0 || apply, "Run with no arguments for a dry run, or --apply to record the approved local review.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "Review is restricted to local thefinch_dev.");

const reason = "historical_entry_retention_decision";
try {
  const [forms, entryCount] = await Promise.all([
    db.cmsForm.findMany({ select: { id: true, draft: true, publishedRevisionId: true, wordpressSource: { select: { source: true } } } }),
    db.cmsFormEntry.count(),
  ]);
  assert.equal(forms.length, 10, "Expected all ten imported source forms.");
  assert.equal(entryCount, 3652, "Expected all private historical entries before resolving retention review.");
  assert.ok(forms.every((form) => form.publishedRevisionId === null), "Forms must remain unpublished.");
  const plans = forms.map((form) => {
    const draft = typeof form.draft === "string" ? JSON.parse(form.draft) as Record<string, unknown> : form.draft as Record<string, unknown>;
    const sourceRaw = form.wordpressSource?.source;
    const source = sourceRaw && typeof sourceRaw === "object" && !Array.isArray(sourceRaw) ? sourceRaw as Record<string, unknown> : null;
    const draftReasons = Array.isArray(draft.reasons) ? draft.reasons as unknown[] : [];
    const sourceReasons = source && Array.isArray(source.reasons) ? source.reasons as unknown[] : [];
    const draftCount = draftReasons.filter((item) => item === reason).length;
    const sourceCount = sourceReasons.filter((item) => item === reason).length;
    return { form, draft, source, draftReasons, sourceReasons, draftCount, sourceCount, count: draftCount + sourceCount };
  }).filter((plan) => plan.count > 0);
  if (apply) for (const plan of plans) {
    const reviewedAt = new Date().toISOString();
    const draft = { ...plan.draft, reasons: plan.draftReasons.filter((item) => item !== reason), reviewedBehaviors: [...new Set([...(Array.isArray(plan.draft.reviewedBehaviors) ? plan.draft.reviewedBehaviors as string[] : []), reason])], reviewedAt };
    await db.$transaction(async (tx) => {
      await tx.cmsForm.update({ where: { id: plan.form.id }, data: { draft: draft as never, version: { increment: 1 } } });
      if (plan.source) await tx.wordpressFormSource.update({ where: { targetFormId: plan.form.id }, data: { source: { ...plan.source, reasons: plan.sourceReasons.filter((item) => item !== reason), reviewedBehaviors: [...new Set([...(Array.isArray(plan.source.reviewedBehaviors) ? plan.source.reviewedBehaviors as string[] : []), reason])], reviewedAt } } });
      await tx.auditEvent.create({ data: { actor: "FORM_RETENTION_REVIEW", action: "form.entry_retention_reviewed", target: plan.form.id, details: { decision: "private_read_only_no_automatic_purge", entryCount } } });
    });
  }
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", forms: forms.length, formsReviewed: plans.length, reasonOccurrences: plans.reduce((total, plan) => total + plan.count, 0), historicalEntries: entryCount, publishedForms: forms.filter((form) => form.publishedRevisionId !== null).length }));
} finally { await db.$disconnect(); }
