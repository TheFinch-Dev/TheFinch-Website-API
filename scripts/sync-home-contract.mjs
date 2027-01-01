import { readFile, writeFile } from "node:fs/promises";

const source = new URL(
  "../src/features/pages/home-contract.ts",
  import.meta.url,
);
const contract = await readFile(source, "utf8");
for (const path of [
  "../../TheFinch-Website-FrontEnd/components/home/home-contract.ts",
  "../../TheFinch-Website-Super-Admin-2026/src/lib/home-contract.ts",
]) {
  const target = new URL(path, import.meta.url);
  if (process.argv.includes("--write")) await writeFile(target, contract);
  const client = await readFile(target, "utf8");
  if (client.replaceAll("\r\n", "\n") !== contract.replaceAll("\r\n", "\n")) {
    throw new Error(`Home contract drift in ${path}`);
  }
}
