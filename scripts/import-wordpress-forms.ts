import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { db } from "../src/lib/db.ts";

type SourceForm = {
  sourceId: number;
  title: string;
  active: boolean;
  status: string;
  fields: unknown[];
  settings: Record<string, unknown>;
  confirmations: unknown;
  notifications: unknown;
  sourceReferences: Record<string, unknown>;
  reasons: string[];
  [key: string]: unknown;
};

const ledgerPath = process.argv[2];
const apply = process.argv.includes("--apply");
if (!ledgerPath) throw new Error("Usage: tsx scripts/import-wordpress-forms.ts <private-ledger.json> [--apply]");
const ledger = JSON.parse(await readFile(resolve(ledgerPath), "utf8")) as { sourceSha256: string; forms: SourceForm[] };
if (ledger.forms.length !== 10 || ledger.forms.some(form => !Number.isInteger(form.sourceId) || !Array.isArray(form.fields))) throw new Error("The source ledger must contain all ten forms with stable source IDs and fields.");

const sourceSite = "thefinch.design";
const toSlug = (form: SourceForm) => `${form.title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 140)}-${form.sourceId}`;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const summary = { mode: apply ? "apply" : "dry-run", total: ledger.forms.length, fields: ledger.forms.reduce((count, form) => count + form.fields.length, 0), created: 0, existing: 0, sourcesUpdated: 0 };

try {
  const existing = await db.cmsForm.findMany({ where: { sourceSite, sourceId: { in: ledger.forms.map(form => form.sourceId) } }, select: { id: true, sourceId: true, sourceHash: true, draft: true } });
  const bySource = new Map(existing.map(form => [form.sourceId, form]));
  for (const form of ledger.forms) {
    const sourceHash = digest(form);
    const current = bySource.get(form.sourceId);
    if (current) {
      summary.existing++;
      if (apply && current.sourceHash !== sourceHash) {
        await db.wordpressFormSource.upsert({
          where: { sourceSite_sourceId: { sourceSite, sourceId: form.sourceId } },
          create: { sourceSite, sourceId: form.sourceId, sourceStatus: form.status, sourceHash, source: form as object, targetFormId: current.id },
          update: { sourceStatus: form.status, sourceHash, source: form as object, targetFormId: current.id },
        });
        summary.sourcesUpdated++;
      }
      continue;
    }
    summary.created++;
    if (!apply) continue;
    const slug = toSlug(form);
    const content = { ...form, sourceReferences: { ...form.sourceReferences, sourceId: form.sourceId, sourceSite } };
    await db.$transaction(async tx => {
      const created = await tx.cmsForm.create({ data: { sourceSite, sourceId: form.sourceId, sourceHash, title: form.title, slug, draft: content as never } });
      await tx.wordpressFormSource.create({ data: { sourceSite, sourceId: form.sourceId, sourceStatus: form.status, sourceHash, source: form as object, targetFormId: created.id } });
    });
  }
  console.log(JSON.stringify(summary));
} finally {
  await db.$disconnect();
}
