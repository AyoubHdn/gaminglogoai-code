import {
  createTRPCRouter,
  protectedProcedure,
  publicProcedure,
} from "~/server/api/trpc";
import { stableGenerationImageUrl } from "~/server/generation/imageDelivery";

export const iconRouter = createTRPCRouter({
  getIcons: protectedProcedure.query(({ ctx }) => {
    return ctx.dbService.getSavedIcons(ctx.session.user.id).then((icons) =>
      process.env.DB_READS_BACKEND === "service"
        ? icons.map((icon) => ({
            ...icon,
            imageKey: stableGenerationImageUrl(process.env.HOST_NAME ?? "", icon.id),
          }))
        : icons,
    );
  }),

  getEmoteBases: protectedProcedure.query(({ ctx }) => {
    return ctx.dbService.getEmoteBases(ctx.session.user.id).then((icons) =>
      process.env.DB_READS_BACKEND === "service"
        ? icons.map((icon) => ({
            ...icon,
            imageKey: stableGenerationImageUrl(process.env.HOST_NAME ?? "", icon.id),
          }))
        : icons,
    );
  }),

  getCommunityIcons: publicProcedure.query(({ ctx }) => {
    // The schema has no public-image marker. Keep private generated objects out
    // of the public profile until a separate public delivery contract exists.
    if (process.env.DB_READS_BACKEND === "service") return [];
    return ctx.dbService.getCommunityIcons(50);
  }),
});
