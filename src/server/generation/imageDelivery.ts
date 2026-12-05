const IMAGE_ID_PATTERN = /^[a-f0-9]{64}$/;

export function parseGenerationImageId(value: unknown): string {
  if (typeof value !== "string" || !IMAGE_ID_PATTERN.test(value)) {
    throw new Error("GENERATION_IMAGE_ID_INVALID");
  }
  return value;
}

export function stableGenerationImageUrl(baseUrl: string, imageId: string): string {
  const id = parseGenerationImageId(imageId);
  const origin = new URL(baseUrl).origin;
  return `${origin}/api/generation-images/${id}`;
}

