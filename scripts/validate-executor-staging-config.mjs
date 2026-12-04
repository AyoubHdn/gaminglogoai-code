import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.cwd());
const config = JSON.parse(
  await readFile(path.join(root, "wrangler.gaminglogoai-executor-staging.jsonc"), "utf8"),
);

assert.equal(config.account_id, "29d5671996cfe92470361986eda7b679");
assert.equal(config.name, "gaminglogoai-cloudflare-staging");
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert.equal("routes" in config, false);
assert.equal("route" in config, false);
assert.equal("custom_domains" in config, false);
assert.deepEqual(config.services, [
  { binding: "DB_SERVICE", service: "gaminglogoai-db-staging" },
  {
    binding: "GENERATION_EXECUTOR",
    service: "gaminglogoai-generation-gateway-staging",
  },
]);
assert.deepEqual(
  Object.fromEntries(
    [
      "DB_AUTH_BACKEND",
      "DB_READS_BACKEND",
      "DB_GENERATION_BACKEND",
      "GENERATION_EXECUTION_BACKEND",
      "GENERATION_EXECUTION_SCOPE",
      "CLOUDFLARE_READ_ONLY_MODE",
      "AUTH_EXTERNAL_SYNC_MODE",
    ].map((key) => [key, config.vars[key]]),
  ),
  {
    DB_AUTH_BACKEND: "service",
    DB_READS_BACKEND: "service",
    DB_GENERATION_BACKEND: "service",
    GENERATION_EXECUTION_BACKEND: "service",
    GENERATION_EXECUTION_SCOPE: "gaminglogoai-staging",
    CLOUDFLARE_READ_ONLY_MODE: "false",
    AUTH_EXTERNAL_SYNC_MODE: "disabled",
  },
);
for (const key of Object.keys(config.vars)) {
  assert.doesNotMatch(key, /SECRET|TOKEN|PASSWORD|KEY/i);
  assert.doesNotMatch(String(config.vars[key]), /whsec_|sk_live_|AKIA|BEGIN .*PRIVATE KEY/i);
}
console.log(JSON.stringify({ result: "EXECUTOR_STAGING_CONFIG_PASS", secretValues: false }));
