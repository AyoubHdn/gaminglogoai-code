import { parseGenerationImageId } from "./imageDelivery.ts";
import type { GenerationExecutorBinding } from "./executor.ts";

export type GenerationImageSigningRequest = {
  outputId: string;
  executionScope: string;
};

export type GenerationImageSigningResult = {
  status: "signed";
  url: string;
  expiresAt: number;
};

export type GenerationImageSigner = {
  sign(input: GenerationImageSigningRequest): Promise<GenerationImageSigningResult>;
};

async function signRequest(secret: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const value = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  );
  return Array.from(new Uint8Array(value), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function parseResult(value: unknown): GenerationImageSigningResult {
  if (
    typeof value !== "object" ||
    value === null ||
    (value as { status?: unknown }).status !== "signed" ||
    typeof (value as { url?: unknown }).url !== "string" ||
    !(value as { url: string }).url.startsWith("https://") ||
    typeof (value as { expiresAt?: unknown }).expiresAt !== "number" ||
    !Number.isSafeInteger((value as { expiresAt: number }).expiresAt)
  ) {
    throw new Error("GENERATION_IMAGE_SIGNING_RESULT_INVALID");
  }
  const result = value as GenerationImageSigningResult;
  const remaining = result.expiresAt - Date.now();
  if (remaining < 60_000 || remaining > 300_000) {
    throw new Error("GENERATION_IMAGE_SIGNING_EXPIRY_INVALID");
  }
  return result;
}

export function createRemoteGenerationImageSigner(
  binding: GenerationExecutorBinding | undefined,
  hmacSecret = "",
): GenerationImageSigner {
  if (!binding || typeof binding.fetch !== "function")
    throw new Error("GENERATION_EXECUTOR binding is required for image delivery");
  if (!hmacSecret)
    throw new Error("GENERATION_EXECUTOR_HMAC_SECRET is required for image delivery");
  return {
    async sign(input) {
      const request = {
        operation: "sign-image",
        outputId: parseGenerationImageId(input.outputId),
        executionScope: input.executionScope,
      };
      const body = JSON.stringify(request);
      const timestamp = String(Date.now());
      let response: Response;
      try {
        response = await binding.fetch("https://generation-executor.internal/sign-image", {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/json",
            "x-generation-executor-timestamp": timestamp,
            "x-generation-executor-signature": await signRequest(hmacSecret, timestamp, body),
          },
          body,
        });
      } catch {
        throw new Error("GENERATION_IMAGE_SIGNING_UNAVAILABLE");
      }
      if (!response.ok) throw new Error("GENERATION_IMAGE_SIGNING_FAILED");
      const envelope: unknown = await response.json();
      if (
        typeof envelope !== "object" || envelope === null ||
        (envelope as { ok?: unknown }).ok !== true
      ) throw new Error("GENERATION_IMAGE_SIGNING_FAILED");
      return parseResult((envelope as { data?: unknown }).data);
    },
  };
}

