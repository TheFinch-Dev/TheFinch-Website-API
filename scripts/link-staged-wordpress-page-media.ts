import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { db } from "../src/lib/db.ts";

const [mode, ledgerPath] = process.argv.slice(2);
assert.ok(mode === "--dry-run" || mode === "--apply", "Usage: link-staged-wordpress-page-media.ts <--dry-run|--apply> <private source-ledger.json>");
assert.ok(ledgerPath, "Provide the private media staging ledger path.");
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && decodeURIComponent(database.pathname.slice(1)) === "thefinch_dev", "This reconciliation is restricted to local thefinch_dev.");

type LedgerItem = { status?: string; mediaId?: string | null; reasons?: string[]; source?: { sourceId?: number; parentId?: number; path?: string; archiveMatches?: string[]; alt?: string } };
type ImageBlock = { type?: unknown; data?: Record<string, unknown> };
type PageDraft = { sections?: unknown[] } & Record<string, unknown>;
const ledger = JSON.parse(await readFile(ledgerPath, "utf8")) as { items?: LedgerItem[] } | LedgerItem[];
const items = Array.isArray(ledger) ? ledger : ledger.items ?? [];
const pathKey = (value: string) => {
  try {
    const path = decodeURIComponent(new URL(value, "https://wordpress.invalid").pathname).replace(/^\/+/, "");
    return path.replace(/^.*?uploads\//, "").toLowerCase();
  } catch { return ""; }
};
const safeByPath = new Map<string, { mediaId: string; alt: string }[]>();
const reviewByPath = new Map<string, Set<string>>();
const safeByFilename = new Map<string, { mediaId: string; parentId: number | null }[]>();
for (const item of items) {
  const keys = [item.source?.path, ...(item.source?.archiveMatches ?? [])].filter((value): value is string => !!value).map(pathKey).filter(Boolean);
  if (item.status === "review_required") {
    for (const key of new Set(keys)) reviewByPath.set(key, new Set([...(reviewByPath.get(key) ?? []), ...(item.reasons?.length ? item.reasons : ["review_required"])]));
  }
  if (!["staged", "matched_existing"].includes(item.status ?? "") || !/^upload-[a-f0-9-]{36}$/.test(item.mediaId ?? "")) continue;
  for (const key of new Set(keys)) {
    safeByPath.set(key, [...(safeByPath.get(key) ?? []), { mediaId: item.mediaId!, alt: item.source?.alt?.trim() ?? "" }]);
    const filename = key.split("/").at(-1) ?? "";
    if (filename) safeByFilename.set(filename, [...(safeByFilename.get(filename) ?? []), { mediaId: item.mediaId!, parentId: Number.isInteger(item.source?.parentId) ? item.source!.parentId! : null }]);
  }
}
for (const [key, choices] of safeByPath) {
  const ids = new Set(choices.map((choice) => choice.mediaId));
  if (ids.size !== 1) safeByPath.delete(key);
}

function rewrite(draft: PageDraft, sourceId: number | null) {
  let mapped = 0, alreadyLocal = 0, unresolved = 0, altsRestored = 0;
  const unresolvedReasons: Record<string, number> = {};
  const unresolvedHosts: Record<string, number> = {};
  const filenameAudit = { exactUnique: 0, exactUniqueSameParent: 0, exactUniqueOtherParent: 0, exactAmbiguous: 0, wordpressVariantUnique: 0, wordpressVariantAmbiguous: 0, noCandidate: 0 };
  const content = structuredClone(draft);
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const child of value) visit(child); return; }
    const block = value as ImageBlock;
    if (block.type === "image" && block.data && typeof block.data.src === "string") {
      if (/^\/blog-media\/upload-[a-f0-9-]{36}$/.test(block.data.src)) alreadyLocal++;
      else {
        const key = pathKey(block.data.src), match = safeByPath.get(key)?.[0];
        if (!match) {
          unresolved++;
          const reasons = reviewByPath.get(key);
          for (const reason of reasons?.size ? reasons : new Set(["no_exact_eligible_ledger_match"])) unresolvedReasons[reason] = (unresolvedReasons[reason] ?? 0) + 1;
          let host = "invalid_or_empty";
          try { host = new URL(block.data.src, "https://wordpress.invalid").hostname; } catch { /* Keep only aggregate URL provenance. */ }
          unresolvedHosts[host] = (unresolvedHosts[host] ?? 0) + 1;
          const filename = key.split("/").at(-1) ?? "";
          const exactCandidateIds = new Set((safeByFilename.get(filename) ?? []).map((candidate) => candidate.mediaId));
          const exactCandidates = exactCandidateIds.size;
          const base = filename.replace(/-\d{2,5}x\d{2,5}(?=\.[^.]+$)/, "");
          const variantCandidates = new Set((safeByFilename.get(base) ?? []).map((candidate) => candidate.mediaId)).size;
          if (exactCandidates === 1) {
            filenameAudit.exactUnique++;
            const candidate = (safeByFilename.get(filename) ?? []).find((item) => exactCandidateIds.has(item.mediaId));
            if (candidate?.parentId !== null && sourceId !== null && candidate?.parentId === sourceId) filenameAudit.exactUniqueSameParent++;
            else filenameAudit.exactUniqueOtherParent++;
          }
          else if (exactCandidates > 1) filenameAudit.exactAmbiguous++;
          else if (variantCandidates === 1) filenameAudit.wordpressVariantUnique++;
          else if (variantCandidates > 1) filenameAudit.wordpressVariantAmbiguous++;
          else filenameAudit.noCandidate++;
        }
        else {
          block.data.src = `/blog-media/${match.mediaId}`;
          mapped++;
          if (typeof block.data.alt !== "string" || !block.data.alt.trim()) {
            if (match.alt) { block.data.alt = match.alt.slice(0, 300); altsRestored++; }
          }
        }
      }
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(content);
  return { content, mapped, alreadyLocal, unresolved, unresolvedReasons, unresolvedHosts, filenameAudit, altsRestored };
}

const pages = await db.cmsPage.findMany({ where: { kind: "PORTFOLIO", publishedRevisionId: null }, select: { id: true, version: true, draft: true, wordpressSource: { select: { sourceId: true } } } });
const allResults = pages.map((page) => ({ page, result: rewrite(page.draft as PageDraft, page.wordpressSource?.sourceId ?? null) }));
const candidates = allResults.filter(({ result }) => result.mapped > 0);
const ids = [...new Set(candidates.flatMap(({ result }) => {
  const found: string[] = [];
  const scan = (v: unknown) => { if (!v || typeof v !== "object") return; if (Array.isArray(v)) return v.forEach(scan); const b = v as ImageBlock; if (b.type === "image" && typeof b.data?.src === "string" && b.data.src.startsWith("/blog-media/upload-")) found.push(b.data.src.slice("/blog-media/".length)); Object.values(v).forEach(scan); };
  scan(result.content); return found;
}))];
const assets = await db.blogMediaAsset.findMany({ where: { id: { in: ids } }, select: { id: true, metadata: true } });
const known = new Set(assets.filter((asset) => (asset.metadata as { src?: unknown })?.src === `/blog-media/${asset.id}`).map((asset) => asset.id));
const invalid = ids.filter((id) => !known.has(id));
assert.equal(invalid.length, 0, "A staged media ID is missing from the local API media library or does not have a valid local source.");

if (mode === "--apply") {
  for (const { page, result } of candidates) {
    const updated = await db.cmsPage.updateMany({
      where: { id: page.id, version: page.version, publishedRevisionId: null },
      data: { draft: result.content as object, version: { increment: 1 } },
    });
    assert.equal(updated.count, 1, "A draft changed during reconciliation; rerun the dry-run before applying.");
  }
}
const unresolvedReasons = allResults.reduce<Record<string, number>>((counts, item) => {
  for (const [reason, count] of Object.entries(item.result.unresolvedReasons)) counts[reason] = (counts[reason] ?? 0) + count;
  return counts;
}, {});
const filenameAudit = allResults.reduce((counts, item) => {
  for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += item.result.filenameAudit[key];
  return counts;
}, { exactUnique: 0, exactUniqueSameParent: 0, exactUniqueOtherParent: 0, exactAmbiguous: 0, wordpressVariantUnique: 0, wordpressVariantAmbiguous: 0, noCandidate: 0 });
const unresolvedHosts = allResults.reduce<Record<string, number>>((counts, item) => {
  for (const [host, count] of Object.entries(item.result.unresolvedHosts)) counts[host] = (counts[host] ?? 0) + count;
  return counts;
}, {});
console.log(JSON.stringify({ mode, portfolioDraftsReviewed: pages.length, draftsChanged: candidates.length, eligibleImagesLinked: candidates.reduce((sum, item) => sum + item.result.mapped, 0), existingLocalImages: allResults.reduce((sum, item) => sum + item.result.alreadyLocal, 0), unresolvedImageReferences: allResults.reduce((sum, item) => sum + item.result.unresolved, 0), unresolvedReasonCounts: unresolvedReasons, unresolvedFilenameAudit: filenameAudit, unresolvedSourceHosts: unresolvedHosts, sourceAltValuesRestored: candidates.reduce((sum, item) => sum + item.result.altsRestored, 0), published: 0 }));
await db.$disconnect();
