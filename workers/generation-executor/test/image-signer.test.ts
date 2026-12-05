import assert from "node:assert/strict";
import test from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { createReadOnlyImageSigner } from "../src/imageSigner.ts";
import type { ExecutorConfig } from "../src/config.ts";

const config: ExecutorConfig = {
  replicateApiToken: "fixture",
  hmacSecret: "fixture-secret",
  executionScope: "gaminglogoai-staging",
  executionTable: "fixture-table",
  awsRegion: "us-east-1",
  bucketName: "gaminglogoai-staging-private",
  outputPrefix: "generation-staging/",
};

void test("AWS SDK presigner keeps the configured staging prefix and expiry bounded", async () => {
  const signer = createReadOnlyImageSigner(
    config,
    new S3Client({
      region: config.awsRegion,
      credentials: { accessKeyId: "fixture-access", secretAccessKey: "fixture-secret" },
    }),
  );
  const result = await signer.sign("a".repeat(64));
  assert.equal(result.status, "signed");
  assert.match(result.url, /\/generation-staging\/a{64}\?/);
  assert.ok(result.expiresAt - Date.now() >= 119_000);
  assert.ok(result.expiresAt - Date.now() <= 121_000);
  await assert.rejects(() => signer.sign("../private"), /IMAGE_REQUEST_INVALID/);
});

