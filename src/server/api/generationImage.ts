import type { NextApiRequest, NextApiResponse } from "next";
import type { Session } from "next-auth";
import type { GamingDbService } from "~/server/dbService";
import type { GenerationImageSigner } from "~/server/generation/imageSigner";

export type GenerationImageHandlerDependencies = {
  getSession: (ctx: { req: NextApiRequest; res: NextApiResponse }) => Promise<Session | null>;
  createDbService: () => Promise<GamingDbService>;
  createSigner: () => Promise<GenerationImageSigner>;
};

export function createGenerationImageHandler(
  dependencies: GenerationImageHandlerDependencies,
) {
  return async function generationImageHandler(
    req: NextApiRequest,
    res: NextApiResponse,
  ) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      res.status(405).end();
      return;
    }
    const rawId = req.query.id;
    if (typeof rawId !== "string" || !/^[a-f0-9]{64}$/.test(rawId)) {
      res.status(400).json({ error: "Invalid image ID" });
      return;
    }
    const session = await dependencies.getSession({ req, res });
    const userId = session?.user?.id;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const icon = await dependencies.createDbService().then((db) =>
      db.getOwnedCompletedIcon(userId, rawId),
    );
    if (!icon) {
      res.status(404).json({ error: "Image not found" });
      return;
    }
    if (process.env.DB_GENERATION_BACKEND === "service") {
      const signed = await dependencies.createSigner().then((signer) =>
        signer.sign({
          outputId: rawId,
          executionScope: process.env.GENERATION_EXECUTION_SCOPE ?? "",
        }),
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.redirect(302, signed.url);
      return;
    }
    const key = icon.imageKey ?? icon.id;
    res.redirect(
      302,
      `https://${process.env.NEXT_PUBLIC_S3_BUCKET_NAME_GAMING}.s3.${process.env.NEXT_PUBLIC_AWS_REGION_GAMING}.amazonaws.com/${key}`,
    );
  };
}

