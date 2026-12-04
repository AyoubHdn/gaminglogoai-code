# GamingLogoAI generation staging root candidate

This candidate is a private, non-production configuration for the existing
`gaminglogoai-cloudflare-staging` Worker. It keeps `workers_dev` and preview
URLs disabled and declares no routes or custom domains.

The trusted service profile is:

- `DB_SERVICE` → `gaminglogoai-db-staging`
- `GENERATION_EXECUTOR` → `gaminglogoai-generation-gateway-staging`
- `DB_AUTH_BACKEND=service`
- `DB_READS_BACKEND=service`
- `DB_GENERATION_BACKEND=service`
- `GENERATION_EXECUTION_BACKEND=service`
- `GENERATION_EXECUTION_SCOPE=gaminglogoai-staging`
- `CLOUDFLARE_READ_ONLY_MODE=false`
- `AUTH_EXTERNAL_SYNC_MODE=disabled`

The only root secret required by this profile is the Wrangler secret named
`GENERATION_EXECUTOR_HMAC_SECRET`. Its value is transferred separately during
an explicitly authorized deployment and is never stored in this repository,
configuration, build artifacts, logs, or receipts.

This package does not deploy or transfer that secret. The existing staging
origin and all live resources remain unchanged until a separate rollout.
