import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { db } from "../src/lib/db.ts";

const ledgerPath = process.argv[2];
if (!ledgerPath) throw new Error("Usage: tsx scripts/verify-imported-wordpress-forms.ts <private-ledger.json>");
const ledger = JSON.parse(await readFile(resolve(ledgerPath), "utf8")) as { forms: Array<Record<string, unknown> & { sourceId: number; fields: unknown[] }> };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
try {
  const records = await db.cmsForm.findMany({ where: { sourceSite: "thefinch.design", sourceId: { in: ledger.forms.map(form => form.sourceId) } }, include: { wordpressSource: true }, orderBy: { sourceId: "asc" } });
  assert.equal(records.length, ledger.forms.length, "All ten form records must exist.");
  let fields = 0;
  for (const original of ledger.forms) {
    const record = records.find(item => item.sourceId === original.sourceId);
    assert.ok(record, `Missing source form ${original.sourceId}`);
    assert.equal(record.publishedRevisionId, null, `Form ${original.sourceId} must remain an unpublished review draft.`);
    assert.ok(record.wordpressSource, `Form ${original.sourceId} must keep private source provenance.`);
    assert.equal(record.sourceHash, digest(original));
    assert.equal(record.wordpressSource.sourceHash, digest(original));
    assert.deepEqual(record.wordpressSource.source, original);
    const draft = record.draft as Record<string, unknown>;
    assert.deepEqual(draft.fields, original.fields);
    assert.deepEqual(draft.settings, original.settings);
    assert.deepEqual(draft.confirmations, original.confirmations);
    assert.deepEqual(draft.notifications, original.notifications);
    fields += (draft.fields as unknown[]).length;
  }
  console.log(JSON.stringify({ verified: true, forms: records.length, fields, unpublished: records.filter(item => !item.publishedRevisionId).length, privateSourcesVerified: records.filter(item => item.wordpressSource).length }));
} finally {
  await db.$disconnect();
}
