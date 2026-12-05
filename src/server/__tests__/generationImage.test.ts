/* eslint-disable @typescript-eslint/require-await -- Test doubles implement async contracts. */
import assert from "node:assert/strict";
import test from "node:test";
import { createGenerationImageHandler } from "../api/generationImage.ts";
import type { GamingDbService } from "../dbService.ts";

const imageId = "a".repeat(64);
const icon = {
  id: imageId,
  prompt: "synthetic",
  userId: "user-a",
  imageKey: "generation-staging/" + imageId,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

function response() {
  const headers = new Map<string, string>();
  const state: { code?: number; value?: unknown; location?: string } = {};
  const res = {
    headers,
    setHeader(name: string, value: string) { headers.set(name, value); },
    status(code: number) { state.code = code; return { json(value: unknown) { state.value = value; }, end() { return undefined; } }; },
    redirect(code: number, location: string) { state.code = code; state.location = location; },
  } as never;
  return { res, state };
}

function db(): GamingDbService {
  return {
    getCredits: async () => 1,
    getHasPurchasedCredits: async () => false,
    getSavedIcons: async () => [],
    getEmoteBases: async () => [],
    getCommunityIcons: async () => [],
    getOwnedCompletedIcon: async (userId, id) => userId === "user-a" && id === imageId ? icon : null,
  };
}

void test("owned image delivery requires the session owner and redirects to a short-lived signer", async () => {
  const previous = process.env.DB_GENERATION_BACKEND;
  process.env.DB_GENERATION_BACKEND = "service";
  try {
    let signerCalls = 0;
    const handler = createGenerationImageHandler({
      getSession: async () => ({ user: { id: "user-a" }, expires: "2099-01-01" }),
      createDbService: async () => db(),
      createSigner: async () => ({
        sign: async (input) => {
          signerCalls++;
          assert.equal(input.outputId, imageId);
          return { status: "signed", url: "https://private.example/signed", expiresAt: Date.now() + 120_000 };
        },
      }),
    });
    const output = response();
    await handler({ method: "GET", query: { id: imageId } } as never, output.res);
    assert.deepEqual(output.state, { code: 302, location: "https://private.example/signed" });
    assert.equal(signerCalls, 1);
  } finally {
    if (previous === undefined) delete process.env.DB_GENERATION_BACKEND;
    else process.env.DB_GENERATION_BACKEND = previous;
  }
});

void test("malformed and unauthenticated image requests never reach DB or signer", async () => {
  let dbCalls = 0;
  const handler = createGenerationImageHandler({
    getSession: async () => null,
    createDbService: async () => { dbCalls++; return db(); },
    createSigner: async () => { throw new Error("signer must not run"); },
  });
  const badOutput = response();
  await handler({ method: "GET", query: { id: "not-an-image" } } as never, badOutput.res);
  assert.deepEqual(badOutput.state, { code: 400, value: { error: "Invalid image ID" } });
  const anonymousOutput = response();
  await handler({ method: "GET", query: { id: imageId } } as never, anonymousOutput.res);
  assert.deepEqual(anonymousOutput.state, { code: 401, value: { error: "Authentication required" } });
  assert.equal(dbCalls, 0);
});

