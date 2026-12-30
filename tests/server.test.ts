import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createApiServer } from "../src/app/server.ts";

test("API entry point rejects unauthenticated access without caching", async (t) => {
  const server = createApiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  );

  const response = await fetch(`http://127.0.0.1:${address.port}/v1/access`);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.ok(response.headers.get("x-request-id"));
  assert.equal((await response.json()).code, "HTTP_401");
});

test("API entry point rejects auth actions outside the existing contract", async (t) => {
  const server = createApiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  );

  const response = await fetch(
    `http://127.0.0.1:${address.port}/v1/auth/unrecognized`,
    { method: "POST" },
  );
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
});

test("form entry listing and search reject unauthenticated access without caching", async (t) => {
  const server = createApiServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  }));

  const listing = await fetch(`http://127.0.0.1:${address.port}/v1/forms/form-id/entries?page=1&view=all`);
  assert.equal(listing.status, 401);
  assert.equal(listing.headers.get("cache-control"), "private, no-store");

  const search = await fetch(`http://127.0.0.1:${address.port}/v1/forms/form-id/entries/search`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ page: 1, view: "all", field: "1", operator: "contains", value: "private" }),
  });
  assert.equal(search.status, 401);
  assert.equal(search.headers.get("cache-control"), "private, no-store");

  const notes = await fetch(`http://127.0.0.1:${address.port}/v1/forms/form-id/entries/entry-id/notes?page=1`);
  assert.equal(notes.status, 401);
  assert.equal(notes.headers.get("cache-control"), "private, no-store");
});
