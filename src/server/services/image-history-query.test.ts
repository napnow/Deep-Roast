import assert from "node:assert/strict";
import test from "node:test";
import { buildImageHistorySearchFilter } from "./image-history-query";

function collectChunks(
  node: unknown,
  params: unknown[] = [],
  identifiers: string[] = [],
  text: string[] = [],
) {
  if (!node || typeof node !== "object") return { params, identifiers, text };
  if ("queryChunks" in node && Array.isArray(node.queryChunks)) {
    for (const chunk of node.queryChunks) {
      collectChunks(chunk, params, identifiers, text);
    }
  }
  if ("value" in node) {
    const value = node.value;
    if (Array.isArray(value)) text.push(value.join(""));
    if (node.constructor.name === "Param") params.push(value);
  }
  if ("name" in node && typeof node.name === "string") identifiers.push(node.name);
  return { params, identifiers, text };
}

test("scopes image history search to the user and keeps metacharacters as parameters", () => {
  const chunks = collectChunks(buildImageHistorySearchFilter("owner-id", "%"));

  assert.deepEqual(chunks.params, ["owner-id", "%", "%"]);
  assert.deepEqual(chunks.identifiers, ["user_id", "prompt", "model"]);
  const query = chunks.text.join(" ");
  assert.match(query, /strpos\(lower\(/);
  assert.doesNotMatch(query, /owner-id|%|ILIKE|LIKE/);
});

test("keeps the owner condition when no search term is supplied", () => {
  const chunks = collectChunks(buildImageHistorySearchFilter("owner-id", ""));

  assert.deepEqual(chunks.params, ["owner-id"]);
  assert.deepEqual(chunks.identifiers, ["user_id"]);
  assert.doesNotMatch(chunks.text.join(" "), /strpos/);
});
