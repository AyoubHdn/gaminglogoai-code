import {
  createRemoteGenerationImageSigner,
  type GenerationImageSigner,
} from "./imageSigner.ts";
import type { GenerationExecutorBinding } from "./executor.ts";

type Runtime = { GENERATION_EXECUTOR?: GenerationExecutorBinding };

function getBinding(value: unknown): GenerationExecutorBinding | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const runtime = value as Record<string, unknown>;
  const binding = runtime.GENERATION_EXECUTOR;
  if (typeof binding !== "object" || binding === null) return undefined;
  const fetch = (binding as Record<string, unknown>).fetch;
  if (typeof fetch !== "function") return undefined;
  const fetchMethod = fetch as (
    this: object,
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  return { fetch: (input, init) => fetchMethod.call(binding, input, init) };
}

export type RequestImageSignerDependencies = {
  getCloudflareRuntime(): Promise<Runtime>;
};

export async function createRequestGenerationImageSigner(
  overrides: Partial<RequestImageSignerDependencies> = {},
): Promise<GenerationImageSigner> {
  if (process.env.GENERATION_EXECUTION_BACKEND !== "service")
    throw new Error("Generation image delivery requires the service profile");
  const runtime = overrides.getCloudflareRuntime
    ? await overrides.getCloudflareRuntime()
    : (
        await (
          await import("@opennextjs/cloudflare")
        ).getCloudflareContext({ async: true })
      ).env;
  return createRemoteGenerationImageSigner(
    getBinding(runtime),
    process.env.GENERATION_EXECUTOR_HMAC_SECRET,
  );
}

