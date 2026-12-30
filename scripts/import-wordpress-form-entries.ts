import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { db } from "../src/lib/db.ts";
import type { Prisma } from "../src/generated/prisma/client.ts";

type SqlValue = string | number | null;
type SourceField = { id?: string | number; type?: string };
type SourceEntry = {
  id: number;
  form_id: number;
  date_created: string;
  is_read: number | string;
  is_starred: number | string;
  status: string;
};
type SourceMeta = { entry_id: number; form_id: number; meta_key: string; meta_value: string | null };
type SourceNote = { id: number; entry_id: number; user_name: string | null; date_created: string; value: string; note_type: string | null; sub_type: string | null };
type EntryDraft = {
  id: string;
  formId: string;
  sourceSite: string;
  sourceEntryId: number;
  values: Prisma.InputJsonObject;
  sourceMetadata: Prisma.InputJsonObject;
  analyticsConsent: false;
  source: "WORDPRESS";
  status: "ACTIVE" | "SPAM" | "TRASH";
  isRead: boolean;
  isStarred: boolean;
  createdAt: Date;
  updatedAt: Date;
};

const tableNames = new Set(["wp_gf_entry", "wp_gf_entry_meta", "wp_gf_entry_notes"]);
const excludedFieldTypes = new Set(["fileupload", "post_image", "password", "creditcard", "captcha", "otp", "signature"]);

function* sqlStatements(sql: string): Generator<string> {
  let start = 0;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const next = sql[i + 1];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote && next === quote) i++;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === ";") {
      yield sql.slice(start, i + 1);
      start = i + 1;
    }
  }
}

function sqlScalar(token: string): SqlValue {
  const value = token.trim();
  if (/^NULL$/i.test(value)) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  const quote = value[0];
  if ((quote !== "'" && quote !== '"') || value.at(-1) !== quote) return value;
  let output = "";
  for (let i = 1; i < value.length - 1; i++) {
    const char = value[i];
    const next = value[i + 1];
    if (char === quote && next === quote) {
      output += quote;
      i++;
    } else if (char === "\\" && i + 1 < value.length - 1) {
      const escaped = value[++i];
      output += ({ "0": "\0", b: "\b", n: "\n", r: "\r", t: "\t", Z: "\x1a" } as Record<string, string>)[escaped] ?? escaped;
    } else output += char;
  }
  return output;
}

function valueTuples(statement: string): SqlValue[][] {
  const marker = /\bVALUES\b/i.exec(statement);
  if (!marker) return [];
  const rows: SqlValue[][] = [];
  let row: string[] | null = null;
  let token = "";
  let quote = "";
  let escaped = false;
  let depth = 0;
  for (let i = marker.index + marker[0].length; i < statement.length; i++) {
    const char = statement[i];
    const next = statement[i + 1];
    if (quote) {
      token += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote && next === quote) token += statement[++i];
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      token += char;
    } else if (char === "(") {
      if (depth++ === 0) {
        row = [];
        token = "";
      } else token += char;
    } else if (char === ")" && depth > 0) {
      if (--depth === 0) {
        row?.push(token.trim());
        rows.push((row ?? []).map(sqlScalar));
        row = null;
        token = "";
      } else token += char;
    } else if (char === "," && depth === 1) {
      row?.push(token.trim());
      token = "";
    } else if (depth > 0) token += char;
  }
  return rows;
}

function insertRows(statement: string) {
  const match = /\bINSERT(?:\s+IGNORE)?\s+INTO\s+`([^`]+)`\s*\(([^)]+)\)\s*VALUES\b/i.exec(statement);
  if (!match || !tableNames.has(match[1])) return null;
  const columns = [...match[2].matchAll(/`([^`]+)`/g)].map((item) => item[1]);
  return { table: match[1], rows: valueTuples(statement).map((values) => Object.fromEntries(columns.map((column, index) => [column, values[index] ?? null]))) };
}

function sourceDate(value: string) {
  const date = new Date(`${value.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid source timestamp; import stopped before writing entries.");
  return date;
}

function sourceStatus(value: string) {
  if (value === "active") return "ACTIVE" as const;
  if (value === "spam") return "SPAM" as const;
  if (value === "trash") return "TRASH" as const;
  throw new Error("Unsupported source entry status; import stopped before writing entries.");
}

function fieldMap(raw: unknown) {
  const fields = raw && typeof raw === "object" && !Array.isArray(raw) && Array.isArray((raw as Record<string, unknown>).fields)
    ? (raw as Record<string, unknown>).fields as unknown[]
    : [];
  const result = new Map<string, string>();
  for (const item of fields) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const field = item as SourceField;
    if (field.id === undefined) continue;
    result.set(String(field.id), String(field.type ?? "").toLowerCase());
  }
  return result;
}

function assertLocalTarget() {
  const connection = process.env.DATABASE_URL;
  if (!connection) throw new Error("Local API database configuration is unavailable.");
  const url = new URL(connection);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || database !== "thefinch_dev")
    throw new Error("Import is restricted to the local thefinch_dev database.");
}

async function main() {
  assertLocalTarget();
  const inputPath = process.argv[2];
  const dryRun = process.argv.includes("--dry-run");
  const apply = process.argv.includes("--apply");
  if (!inputPath || dryRun === apply) throw new Error("Provide a SQL dump path and exactly one of --dry-run or --apply.");

  const source = await readFile(inputPath, "utf8");
  const sourceEntries: SourceEntry[] = [];
  const metadata: SourceMeta[] = [];
  const sourceNotes: SourceNote[] = [];
  for (const statement of sqlStatements(source)) {
    const parsed = insertRows(statement);
    if (!parsed) continue;
    if (parsed.table === "wp_gf_entry") sourceEntries.push(...parsed.rows as SourceEntry[]);
    else if (parsed.table === "wp_gf_entry_meta") metadata.push(...parsed.rows as SourceMeta[]);
    else if (parsed.table === "wp_gf_entry_notes") sourceNotes.push(...parsed.rows as SourceNote[]);
  }
  if (!sourceEntries.length) throw new Error("No Gravity Forms entry rows were found; no local records were written.");
  if (sourceEntries.length > 100_000 || metadata.length > 1_000_000) throw new Error("Source entry count exceeds the safe import limit.");

  const forms = await db.cmsForm.findMany({ select: { id: true, sourceId: true, sourceSite: true, draft: true } });
  const formBySourceId = new Map(forms.filter((form) => form.sourceId !== null).map((form) => [form.sourceId as number, form]));
  const entryIds = new Set(sourceEntries.map((entry) => entry.id));
  const valuesByEntry = new Map<number, Map<string, string | string[]>>();
  for (const item of metadata) {
    if (!entryIds.has(item.entry_id) || item.meta_value === null) continue;
    const values = valuesByEntry.get(item.entry_id) ?? new Map<string, string | string[]>();
    const current = values.get(item.meta_key);
    values.set(item.meta_key, current === undefined ? item.meta_value : Array.isArray(current) ? [...current, item.meta_value] : [current, item.meta_value]);
    valuesByEntry.set(item.entry_id, values);
  }

  const prepared: EntryDraft[] = [];
  const heldWorkflowEntries = 0;
  let omittedProtectedFields = 0;
  let omittedUnmappedFields = 0;
  const unmappedKinds = { fieldLikeKeys: 0, auxiliaryKeys: 0 };
  const omittedByType = Object.fromEntries([...excludedFieldTypes].map((type) => [type, 0])) as Record<string, number>;
  const statuses = { ACTIVE: 0, SPAM: 0, TRASH: 0 };
  for (const entry of sourceEntries) {
    const form = formBySourceId.get(entry.form_id);
    if (!form) throw new Error("A source entry has no matching local form; import stopped before writing entries.");
    const fields = fieldMap(form.draft);
    const values: Record<string, string | string[]> = {};
    let protectedCount = 0;
    let unmappedCount = 0;
    const withheldFieldIds = new Set<string>();
    for (const [key, value] of valuesByEntry.get(entry.id) ?? []) {
      const parentId = key.split(".")[0];
      const type = fields.get(parentId);
      if (type === undefined) {
        unmappedCount++;
        if (/^\d+(?:\.\d+)?$/.test(key)) unmappedKinds.fieldLikeKeys++;
        else unmappedKinds.auxiliaryKeys++;
        continue;
      }
      if (excludedFieldTypes.has(type)) {
        protectedCount++;
        omittedByType[type]++;
        withheldFieldIds.add(parentId);
        continue;
      }
      values[key] = value;
    }
    omittedProtectedFields += protectedCount;
    omittedUnmappedFields += unmappedCount;
    const status = sourceStatus(entry.status);
    statuses[status]++;
    const createdAt = sourceDate(entry.date_created);
    prepared.push({
      id: randomUUID(),
      formId: form.id,
      sourceSite: form.sourceSite,
      sourceEntryId: entry.id,
      values: values as Prisma.InputJsonObject,
      sourceMetadata: { omittedProtectedFields: protectedCount, omittedUnmappedFields: unmappedCount, withheldFieldIds: [...withheldFieldIds] },
      analyticsConsent: false,
      source: "WORDPRESS",
      status,
      isRead: Number(entry.is_read) === 1,
      isStarred: Number(entry.is_starred) === 1,
      createdAt,
      updatedAt: createdAt,
    });
  }

  const existing = await db.cmsFormEntry.count({ where: { source: "WORDPRESS", sourceSite: { in: [...new Set(prepared.map((entry) => entry.sourceSite))] }, sourceEntryId: { in: prepared.map((entry) => entry.sourceEntryId) } } });
  const entryBySourceId = new Map<number, { id: string; sourceSite: string }>();
  if (prepared.length) {
    const existingEntries = await db.cmsFormEntry.findMany({
      where: { source: "WORDPRESS", sourceEntryId: { in: prepared.map((entry) => entry.sourceEntryId) } },
      select: { id: true, sourceSite: true, sourceEntryId: true },
    });
    for (const entry of existingEntries) if (entry.sourceEntryId !== null && entry.sourceSite) entryBySourceId.set(entry.sourceEntryId, { id: entry.id, sourceSite: entry.sourceSite });
  }
  const preparedNotes = sourceNotes.flatMap((note) => {
    const entry = entryBySourceId.get(note.entry_id);
    if (!entry) return [];
    if (Buffer.byteLength(note.value, "utf8") > 65_000 || Buffer.byteLength(note.user_name ?? "", "utf8") > 191 || (note.note_type && note.note_type.length > 80) || (note.sub_type && note.sub_type.length > 80))
      throw new Error("A source note exceeds the reviewed local storage limits; import stopped before writing notes.");
    return [{ id: randomUUID(), entryId: entry.id, sourceSite: entry.sourceSite, sourceNoteId: note.id, body: note.value, author: note.user_name || null, noteType: note.note_type, subType: note.sub_type, createdAt: sourceDate(note.date_created) }];
  });
  const heldWorkflowNotes = sourceNotes.length - preparedNotes.length - sourceNotes.filter((note) => !entryIds.has(note.entry_id)).length;
  const existingNotes = preparedNotes.length ? await db.cmsFormEntryNote.count({ where: { sourceSite: { in: [...new Set(preparedNotes.map((note) => note.sourceSite))] }, sourceNoteId: { in: preparedNotes.map((note) => note.sourceNoteId) } } }) : 0;
  const report = { mode: dryRun ? "dry-run" : "apply", sourceEntries: sourceEntries.length, ready: prepared.length, heldWorkflowEntries, existing, statuses, omittedProtectedFields, omittedByType, omittedUnmappedFields, unmappedKinds };
  Object.assign(report, { sourceNotes: sourceNotes.length, readyNotes: preparedNotes.length, existingNotes, heldWorkflowNotes });
  if (dryRun) {
    console.log(JSON.stringify(report));
    return;
  }
  let inserted = 0;
  for (let index = 0; index < prepared.length; index += 250) {
    const result = await db.cmsFormEntry.createMany({ data: prepared.slice(index, index + 250), skipDuplicates: true });
    inserted += result.count;
  }
  let insertedNotes = 0;
  for (let index = 0; index < preparedNotes.length; index += 250) {
    const result = await db.cmsFormEntryNote.createMany({ data: preparedNotes.slice(index, index + 250), skipDuplicates: true });
    insertedNotes += result.count;
  }
  await db.auditEvent.create({
    data: {
      actor: "WORDPRESS_IMPORT",
      action: "form.entries_imported",
      target: "wordpress-source",
      details: { inserted, insertedNotes, heldWorkflowEntries, heldWorkflowNotes, statuses, omittedProtectedFields, omittedByType, omittedUnmappedFields, unmappedKinds },
    },
  });
  console.log(JSON.stringify({ ...report, inserted, alreadyPresent: prepared.length - inserted, insertedNotes, alreadyPresentNotes: preparedNotes.length - insertedNotes }));
}

try {
  await main();
} catch {
  console.error("Private Gravity Forms entry import stopped. No source row values are written to logs.");
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
