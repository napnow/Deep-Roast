import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canServeImageToViewer } from "./gallery-access";

const owner = "11111111-1111-4111-8111-111111111111";
const stranger = "22222222-2222-4222-8222-222222222222";
const published = new Date("2026-12-31T09:00:00.000Z");

describe("gallery access", () => {
  it("always serves an image to its owner", () => {
    assert.equal(
      canServeImageToViewer({ userId: owner, publishedAt: null, takedownAt: null }, owner),
      true,
    );
    assert.equal(
      canServeImageToViewer({ userId: owner, publishedAt: published, takedownAt: published }, owner),
      true,
    );
  });

  it("never serves an unpublished image to anyone else", () => {
    assert.equal(
      canServeImageToViewer({ userId: owner, publishedAt: null, takedownAt: null }, stranger),
      false,
    );
  });

  it("serves a published, visible image to any active viewer", () => {
    assert.equal(
      canServeImageToViewer({ userId: owner, publishedAt: published, takedownAt: null }, stranger),
      true,
    );
  });

  it("hides a taken-down image from everyone but its owner", () => {
    assert.equal(
      canServeImageToViewer({ userId: owner, publishedAt: published, takedownAt: published }, stranger),
      false,
    );
  });

  it("hides a withdrawn image whose takedown record is kept", () => {
    assert.equal(
      canServeImageToViewer({ userId: owner, publishedAt: null, takedownAt: published }, stranger),
      false,
    );
  });
});
