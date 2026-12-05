import type { NextApiRequest, NextApiResponse } from "next";
import { getServerAuthSession } from "~/server/requestAuth";
import { createRequestGamingDbService } from "~/server/requestDbService";
import { createRequestGenerationImageSigner } from "~/server/generation/requestImageSigner";
import { createGenerationImageHandler } from "~/server/api/generationImage";

const handler = createGenerationImageHandler({
  getSession: getServerAuthSession,
  createDbService: createRequestGamingDbService,
  createSigner: createRequestGenerationImageSigner,
});

export default function imageHandler(req: NextApiRequest, res: NextApiResponse) {
  return handler(req, res);
}

