import type { IncomingMessage } from "node:http";
import { readJsonBody } from "../../lib/json-body.ts";
import { AccessError } from "../../lib/errors.ts";
import { messages as m } from "../../lib/messages.ts";
import { bulkUpdateEntries, exportEntriesCsv, exportFormPackage, getForm, importFormPackage, listEntries, listEntryNotes, listForms, previewFormImport, publishForm, saveForm, updateEntry } from "./service.ts";

export async function formsRoute(request: IncomingMessage, url: URL, userId: string) {
  const path = url.pathname.slice("/v1/forms".length).split("/").filter(Boolean);
  if (path.length > 4 || path.some((part) => part.length > 191 || !/^[a-zA-Z0-9-]+$/.test(part))) throw new AccessError(m.notFound, 404);
  if (request.method !== "GET" && request.headers.origin !== process.env.AUTH_URL) throw new AccessError(m.originDenied, 403);
  const body = () => readJsonBody(request.iterator({ destroyOnReturn: false }), request.headers["content-type"], 1_050_000);
  if (request.method === "GET" && path.length === 2 && path[1] === "entries") return { status: 200, body: await listEntries(userId, path[0], Object.fromEntries(url.searchParams)) };
  if (request.method === "GET" && path.length === 2 && path[1] === "export") return { status: 200, body: await exportFormPackage(userId, path[0]) };
  if (request.method === "GET" && path.length === 3 && path[1] === "entries" && path[2] === "export") return { status: 200, body: await exportEntriesCsv(userId, path[0]) };
  if (request.method === "GET" && path.length === 4 && path[1] === "entries" && path[3] === "notes") return { status: 200, body: await listEntryNotes(userId, path[0], path[2], Object.fromEntries(url.searchParams)) };
  if (request.method === "POST" && path.length === 3 && path[1] === "entries" && path[2] === "search") return { status: 200, body: await listEntries(userId, path[0], await body()) };
  if (request.method === "POST" && path.length === 2 && path[0] === "import" && path[1] === "preview") return { status: 200, body: await previewFormImport(userId, await body()) };
  if (request.method === "POST" && path.length === 1 && path[0] === "import") return { status: 201, body: await importFormPackage(userId, await body()) };
  if (request.method === "POST" && path.length === 4 && path[1] === "entries" && path[3] === "action") return { status: 200, body: await updateEntry(userId, path[0], path[2], await body()) };
  if (request.method === "POST" && path.length === 3 && path[1] === "entries" && path[2] === "bulk-action") return { status: 200, body: await bulkUpdateEntries(userId, path[0], await body()) };
  if (request.method === "GET" && path.length <= 1) return { status: 200, body: path[0] ? await getForm(userId, path[0]) : await listForms(userId, Object.fromEntries(url.searchParams)) };
  if (request.method === "POST" && path.length === 2 && path[1] === "publish") return { status: 200, body: await publishForm(userId, path[0], await body()) };
  if ((request.method === "POST" && path.length === 0) || (request.method === "PUT" && path.length === 1)) return { status: path.length ? 200 : 201, body: await saveForm(userId, path[0], await body()) };
  throw new AccessError(m.method, 405);
}
