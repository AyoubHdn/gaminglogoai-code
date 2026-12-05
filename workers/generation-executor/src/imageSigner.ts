import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { generationObjectKey } from "../../../src/server/generation/storageKey.ts";
import type { ExecutorConfig } from "./config.ts";

const SIGNED_URL_SECONDS = 120;
const IMAGE_ID_PATTERN = /^[a-f0-9]{64}$/;

export type ReadOnlyImageSigner = {
  sign(outputId: string): Promise<{ status: "signed"; url: string; expiresAt: number }>;
};

export function createReadOnlyImageSigner(
  config: ExecutorConfig,
  s3 = new S3Client({ region: config.awsRegion }),
): ReadOnlyImageSigner {
  if (config.outputPrefix !== "generation-staging/")
    throw new Error("GENERATION_OUTPUT_PREFIX_INVALID");
  return {
    async sign(outputId) {
      if (!IMAGE_ID_PATTERN.test(outputId)) throw new Error("IMAGE_REQUEST_INVALID");
      const url = await getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: config.bucketName,
          Key: generationObjectKey("generation-staging/", outputId),
        }),
        { expiresIn: SIGNED_URL_SECONDS },
      );
      return {
        status: "signed",
        url,
        expiresAt: Date.now() + SIGNED_URL_SECONDS * 1000,
      };
    },
  };
}

