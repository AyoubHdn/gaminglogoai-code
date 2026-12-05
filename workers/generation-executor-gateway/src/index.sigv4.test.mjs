import assert from "node:assert/strict";
import test from "node:test";
import gateway, { signedLambdaRequest } from "./index.ts";

const baseEnv = { AWS_REGION: "us-east-1", GENERATION_LAMBDA_FUNCTION_URL: "https://example.lambda-url.us-east-1.on.aws/", AWS_ACCESS_KEY_ID: "ASIAEXAMPLE", AWS_SECRET_ACCESS_KEY: "secret-example" };

test("temporary credentials include the security token in the signature", async () => {
  const original = globalThis.fetch;
  /** @type {Array<{headers: Headers, redirect?: RequestRedirect}>} */ const captured = [];
  globalThis.fetch = async (input, init) => { captured.push({ headers: new Headers(init?.headers), redirect: init?.redirect }); return new Response("ok"); };
  try { await signedLambdaRequest({ ...baseEnv, AWS_SESSION_TOKEN: "session-token-example" }, JSON.stringify({ requestId: "fixture" }), "1760000000000", "root-signature"); } finally { globalThis.fetch = original; }
  assert.equal(captured.length, 1);
  const result = captured[0]; assert.ok(result);
  assert.equal(result.headers.get("x-amz-security-token"), "session-token-example");
  assert.match(result.headers.get("authorization") ?? "", /x-amz-security-token/);
  assert.equal(result.redirect, "manual");
});

test("long-lived credentials omit the security token", async () => {
  const original = globalThis.fetch;
  /** @type {Array<{headers: Headers, redirect?: RequestRedirect}>} */ const captured = [];
  globalThis.fetch = async (input, init) => { captured.push({ headers: new Headers(init?.headers), redirect: init?.redirect }); return new Response("ok"); };
  try { await signedLambdaRequest(baseEnv, JSON.stringify({ requestId: "fixture" }), "1760000000000", "root-signature"); } finally { globalThis.fetch = original; }
  assert.equal(captured.length, 1);
  const result = captured[0]; assert.ok(result);
  assert.equal(result.headers.get("x-amz-security-token"), null);
  assert.doesNotMatch(result.headers.get("authorization") ?? "", /x-amz-security-token/);
  assert.equal(result.redirect, "manual");
});

test("authenticated invalid image input is rejected before Lambda transport", async () => {
  const body = JSON.stringify({ operation: "sign-image", outputId: "not-a-hex-id", executionScope: "gaminglogoai-staging" });
  const timestamp = String(Date.now());
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("root-secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  const signature = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const original = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound++; return new Response("unexpected"); };
  try {
    const response = await gateway.fetch(new Request("https://gateway.invalid", {
      method: "POST",
      headers: { "x-generation-executor-timestamp": timestamp, "x-generation-executor-signature": signature },
      body,
    }), { GENERATION_EXECUTOR_HMAC_SECRET: "root-secret", GENERATION_EXECUTION_SCOPE: "gaminglogoai-staging", AWS_REGION: "us-east-1", GENERATION_LAMBDA_FUNCTION_URL: baseEnv.GENERATION_LAMBDA_FUNCTION_URL, AWS_ACCESS_KEY_ID: baseEnv.AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: baseEnv.AWS_SECRET_ACCESS_KEY });
    assert.equal(response.status, 400);
    assert.equal(outbound, 0);
  } finally { globalThis.fetch = original; }
});
