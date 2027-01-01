import type { IncomingMessage } from "node:http";
import { readJsonBody } from "../../lib/json-body.ts";
import { AccessError } from "../../lib/errors.ts";
import { messages as m } from "../../lib/messages.ts";
import { savedSections, saveSection } from "./saved-sections.ts";
import {
  getPage,
  listPages,
  previewPage,
  publishPage,
  savePage,
} from "./service.ts";

export async function pagesRoute(
  request: IncomingMessage,
  url: URL,
  userId: string,
) {
  const path = url.pathname
    .slice("/v1/pages".length)
    .split("/")
    .filter(Boolean);
  if (
    path.length > 2 ||
    path.some((part) => part.length > 191 || !/^[a-zA-Z0-9-]+$/.test(part))
  )
    throw new AccessError(m.notFound, 404);
  if (
    request.method !== "GET" &&
    request.headers.origin !== process.env.AUTH_URL
  )
    throw new AccessError(m.originDenied, 403);
  const body = () =>
    readJsonBody(
      request.iterator({ destroyOnReturn: false }),
      request.headers["content-type"],
      262144,
    );
  if (path[0] === "sections") {
    if (request.method === "GET")
      return { status: 200, body: await savedSections(userId, path[1]) };
    if (request.method === (path[1] ? "PUT" : "POST"))
      return {
        status: path[1] ? 200 : 201,
        body: await saveSection(userId, path[1], await body()),
      };
    throw new AccessError(m.method, 405);
  }
  if (request.method === "POST" && path.length === 1 && path[0] === "preview")
    return { status: 200, body: await previewPage(userId, await body()) };
  if (request.method === "POST" && path.length === 2 && path[1] === "publish")
    return {
      status: 200,
      body: await publishPage(userId, path[0], await body()),
    };
  if (request.method === "GET" && path.length <= 1)
    return {
      status: 200,
      body: path[0]
        ? await getPage(userId, path[0])
        : await listPages(userId, Object.fromEntries(url.searchParams)),
    };
  if (
    (request.method === "POST" && !path.length) ||
    (request.method === "PUT" && path.length === 1)
  )
    return {
      status: path.length ? 200 : 201,
      body: await savePage(userId, path[0], await body()),
    };
  throw new AccessError(m.method, 405);
}
