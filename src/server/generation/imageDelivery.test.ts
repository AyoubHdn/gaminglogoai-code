import assert from "node:assert/strict";
import test from "node:test";
import { parseGenerationImageId, stableGenerationImageUrl } from "./imageDelivery.ts";

void test("stable image URLs use the protected endpoint and preserve output identity", () => {
  const id = "a".repeat(64);
  assert.equal(
    stableGenerationImageUrl("https://gaminglogoai.example/path", id),
    `https://gaminglogoai.example/api/generation-images/${id}`,
  );
  assert.equal(parseGenerationImageId(id), id);
  assert.throws(() => parseGenerationImageId("A".repeat(64)), /INVALID/);
  assert.throws(() => stableGenerationImageUrl("not-a-url", id), /Invalid URL/);
});

