import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("image history filter supports a published-only mode", () => {
  const source = readFileSync("src/server/services/image-history-query.ts", "utf8");
  assert.match(source, /publishedOnly = false/);
  assert.match(source, /publishedOnly \? isNotNull\(imageGenerations\.publishedAt\)/);
});

test("image history route forwards published=1", () => {
  const route = readFileSync("src/app/api/image-history/route.ts", "utf8");
  assert.match(route, /params\.get\("published"\) === "1"/);
  assert.match(route, /listImageHistory\(/);
});

test("image record exposes publish state to the client", () => {
  const types = readFileSync("src/types/index.ts", "utf8");
  for (const field of ["publishedAt", "takedownAt", "takedownReason"]) {
    assert.match(types, new RegExp(`${field}\\?: string \\| null`));
  }
});
