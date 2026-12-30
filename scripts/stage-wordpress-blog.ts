import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { db } from "../src/lib/db.ts";
import { prepareLedger } from "./source-ledger.ts";

const [source] = process.argv.slice(2);
assert.ok(source, "Provide the WordPress SQL export path.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(
  ["127.0.0.1", "localhost"].includes(database.hostname) &&
    decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev",
  "Source staging is restricted to the local thefinch_dev database.",
);

try {
  const { records, excludedMeta } = prepareLedger(await readFile(source, "utf8"));
  assert.ok(records.length, "No WordPress Blog records were found.");
  const existing = await db.wordpressBlogSource.count({ where: { sourceSite: "thefinch.design" } });
  assert.equal(existing, 0, "Blog source data already exists; reset it explicitly before staging again.");
  for (let index = 0; index < records.length; index += 50) {
    await db.wordpressBlogSource.createMany({
      data: records.slice(index, index + 50).map((record) => ({
        sourceSite: "thefinch.design",
        sourceId: record.id,
        sourceStatus: record.status,
        sourceHash: record.hash,
        source: record.data,
      })),
    });
  }
  console.log(JSON.stringify({ staged: records.length, excludedSensitiveMeta: excludedMeta }));
} finally {
  await db.$disconnect();
}
