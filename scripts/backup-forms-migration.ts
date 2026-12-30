import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../src/lib/db.ts";

const directory = join(process.cwd(), ".local", "forms-migration-backup");
const destination = join(directory, `leads-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
try {
  const rows = await db.$queryRaw<unknown[]>`SELECT * FROM \`Lead\` ORDER BY id`;
  const serialized = JSON.stringify(rows);
  await mkdir(directory, { recursive: true });
  await writeFile(destination, serialized, { encoding: "utf8", flag: "wx", mode: 0o600 });
  const readBack = await readFile(destination, "utf8");
  const verifiedRows = JSON.parse(readBack) as unknown[];
  if (rows.length !== verifiedRows.length || hash(serialized) !== hash(readBack)) throw new Error("Backup verification mismatch");
  console.log(JSON.stringify({ verified: true, rows: rows.length, sha256: hash(readBack), location: ".local/forms-migration-backup" }));
} finally {
  await db.$disconnect();
}
