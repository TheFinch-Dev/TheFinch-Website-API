// node scripts/check-url-map.mjs http://127.0.0.1:7004 [core|other|media|all]
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";

const [origin, scope = "core"] = process.argv.slice(2);
const groups = ["core", "other", "media"];
if (!origin || ![...groups, "all"].includes(scope)) {
  throw new Error(
    "Usage: node scripts/check-url-map.mjs BASE_URL [core|other|media|all]",
  );
}
const base = new URL(origin);
if (
  !["http:", "https:"].includes(base.protocol) ||
  base.href !== base.origin + "/"
) {
  throw new Error(
    "Use an HTTP(S) origin without a path, query or credentials.",
  );
}
const site = "https://thefinch.design";
const input = await readFile(
  new URL("../docs/URL_MAP.csv", import.meta.url),
  "utf8",
);
const [header, ...lines] = input.trimEnd().split(/\r?\n/);
if (header !== '"old URL","type","new URL","expected status","content ID"')
  throw new Error("Unexpected URL ledger header");

const seen = new Set();
const rows = lines.map((line, i) => {
  // The ledger quotes each field and contains no multiline records.
  const cells = [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)];
  if (cells.length !== 5 || cells.map((m) => m[0]).join("") !== line)
    throw new Error("Invalid CSV row " + (i + 2));
  const [old, type, destination, status, id] = cells.map((m) =>
    m[1].replaceAll('""', '"'),
  );
  const source = new URL(old);
  if (
    !["thefinch.design", "www.thefinch.design"].includes(source.hostname) ||
    seen.has(old)
  )
    throw new Error("Invalid or repeated URL at line " + (i + 2));
  seen.add(old);
  const group = source.pathname.startsWith("/wp-content/uploads/")
    ? "media"
    : status === "301" ||
        [
          "page",
          "post",
          "post sitemap",
          "service",
          "service + page conflict",
        ].includes(type)
      ? "core"
      : "other";
  return { old, type, destination, status: Number(status), id, source, group };
});

function check(row) {
  const { source, destination, status } = row;
  const hostAlias = source.hostname === "www.thefinch.design";
  // Connect only to the supplied origin. Never follow redirects, including partner URLs.
  const transport = base.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    const req = transport.get(
      base,
      {
        path: source.pathname + source.search,
        headers: {
          ...(hostAlias ? { Host: source.host } : {}),
          "Accept-Encoding": "identity",
        },
        signal: AbortSignal.timeout(15000),
      },
      (res) => {
        const actual = res.statusCode;
        const location = res.headers.location || "";
        const reasons = [];
        if (actual !== status) reasons.push("status");
        if (status === 301) {
          let matches = false;
          try {
            const received = new URL(
              location,
              hostAlias
                ? source
                : new URL(source.pathname + source.search, base),
            );
            const expected = new URL(destination);
            if (!hostAlias && expected.origin === site) {
              matches =
                received.origin === base.origin &&
                received.pathname + received.search + received.hash ===
                  expected.pathname + expected.search + expected.hash;
            } else matches = received.href === expected.href;
          } catch {
            /* missing or malformed Location */
          }
          if (!location || !matches) reasons.push("destination");
        }
        const finish = () =>
          resolve({ actual, location, reason: reasons.join("; ") });
        res.on("error", () => {
          reasons.push("incomplete response");
          finish();
        });
        const html = res.headers["content-type"]?.includes("text/html");
        if (
          actual === 200 &&
          html &&
          (row.group === "media" ||
            ["robots", "sitemap", "feed"].includes(row.type))
        )
          reasons.push("HTML instead of resource");
        if (actual === 200 && html && row.group !== "media") {
          // Next may stream its not-found or error boundary after committing HTTP 200.
          let tail = "",
            error = false;
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            const part = tail + chunk;
            if (
              /NEXT_HTTP_ERROR_FALLBACK;404|name="next-error" content="not-found"|id="__next_error__"|:E\{\\"digest\\":\\"\d+/.test(
                part,
              )
            )
              error = true;
            tail = part.slice(-100);
          });
          res.on("end", () => {
            if (error) reasons.push("streamed error page");
            finish();
          });
        } else {
          res.resume();
          res.on("end", finish);
        }
      },
    );
    req.on("error", (e) =>
      resolve({ actual: "", location: "", reason: e.code || "request failed" }),
    );
  });
}

const failures = [
  [
    "group",
    "old URL",
    "type",
    "expected status",
    "actual status",
    "expected destination",
    "actual Location",
    "reason",
    "content ID",
  ],
];
const output = new URL(
  "../docs/URL_FAILURES_" + scope + ".csv",
  import.meta.url,
);
for (const group of scope === "all" ? groups : [scope]) {
  const batch = rows.filter((row) => row.group === group);
  let index = 0;
  const results = [];
  async function worker() {
    while (index < batch.length) {
      const n = index++;
      results[n] = await check(batch[n]);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  let failed = 0;
  results.forEach(({ actual, location, reason }, n) => {
    if (!reason) return;
    const { old, type, status, destination, id } = batch[n];
    failures.push([
      group,
      old,
      type,
      status,
      actual,
      status === 301 ? destination : "",
      location,
      reason,
      id,
    ]);
    failed++;
  });
  console.log(group, batch.length, "checked,", failed, "failed");
  await writeFile(
    output,
    failures
      .map((row) =>
        row
          .map((value) => '"' + String(value).replaceAll('"', '""') + '"')
          .join(","),
      )
      .join("\r\n") + "\r\n",
  );
}
if (failures.length > 1) process.exitCode = 1;
