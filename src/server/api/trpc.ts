/**
 * YOU PROBABLY DON'T NEED TO EDIT THIS FILE, UNLESS:
 * 1. You want to modify request context (see Part 1).
 * 2. You want to create a new middleware or type of procedure (see Part 3).
 *
 * TL;DR - This is where all the tRPC server stuff is created and plugged in. The pieces you will
 * need to use are documented accordingly near the end.
 */

/**
 * 1. CONTEXT
 *
 * This section defines the "contexts" that are available in the backend API.
 *
 * These allow you to access things when processing a request, like the database, the session, etc.
 */
import { type CreateNextContextOptions } from "@trpc/server/adapters/next";
import { type Session } from "next-auth";
import type { PrismaClient } from "@prisma/client";

import { getServerAuthSession } from "~/server/requestAuth";
import type { GamingDbService } from "~/server/dbService";
import { createRequestGamingDbService } from "~/server/requestDbService";

type CreateContextOptions = {
  session: Session | null;
  dbService: GamingDbService;
  prisma: PrismaClient | null;
};

export type TRPCContextDependencies = {
  getServerAuthSession: typeof getServerAuthSession;
  createRequestGamingDbService: typeof createRequestGamingDbService;
  loadPrisma: () => Promise<PrismaClient>;
};

/**
 * The service-generation profile is a complete, server-owned Worker profile.
 * It must not load Prisma even though CLOUDFLARE_READ_ONLY_MODE is false: the
 * profile is allowed to reserve and complete generation through DB_SERVICE.
 * Mixed or legacy profiles retain the Vercel Prisma path instead of silently
 * pretending that a partial service configuration is supported.
 */
export function usesLegacyPrismaForTRPCContext(
  runtime: Partial<
    Record<"DB_AUTH_BACKEND" | "DB_READS_BACKEND" | "DB_GENERATION_BACKEND", string>
  > = process.env as Partial<
    Record<"DB_AUTH_BACKEND" | "DB_READS_BACKEND" | "DB_GENERATION_BACKEND", string>
  >,
): boolean {
  return !(
    runtime.DB_AUTH_BACKEND === "service" &&
    runtime.DB_READS_BACKEND === "service" &&
    runtime.DB_GENERATION_BACKEND === "service"
  );
}

const loadPrisma = async () => (await import("~/server/db")).prisma;

/**
 * This helper generates the "internals" for a tRPC context. If you need to use it, you can export
 * it from here.
 *
 * Examples of things you may need it for:
 * - testing, so we don't have to mock Next.js' req/res
 * - tRPC's `createSSGHelpers`, where we don't have req/res
 *
 * @see https://create.t3.gg/en/usage/trpc#-servertrpccontextts
 */
const createInnerTRPCContext = (opts: CreateContextOptions) => {
  return {
    session: opts.session,
    // A guard, never a fake database: accidental legacy access fails explicitly.
    prisma:
      opts.prisma ??
      new Proxy({} as PrismaClient, {
        get() {
          throw new Error(
            "Legacy Prisma access is unavailable in the service-backed Worker profile",
          );
        },
      }),
    dbService: opts.dbService,
  };
};

/**
 * This is the actual context you will use in your router. It will be used to process every request
 * that goes through your tRPC endpoint.
 *
 * @see https://trpc.io/docs/context
 */
export const createTRPCContext = async (
  opts: CreateNextContextOptions,
  dependencies: Partial<TRPCContextDependencies> = {},
) => {
  const { req, res } = opts;
  const getSession = dependencies.getServerAuthSession ?? getServerAuthSession;
  const getDbService =
    dependencies.createRequestGamingDbService ?? createRequestGamingDbService;
  const shouldLoadPrisma = usesLegacyPrismaForTRPCContext();

  // Get the session from the server using the getServerSession wrapper function
  const [session, dbService, prisma] = await Promise.all([
    getSession({ req, res }),
    getDbService(),
    shouldLoadPrisma
      ? (dependencies.loadPrisma ?? loadPrisma)()
      : Promise.resolve(null),
  ]);

  return createInnerTRPCContext({
    session,
    dbService,
    prisma,
  });
};

/**
 * 2. INITIALIZATION
 *
 * This is where the tRPC API is initialized, connecting the context and transformer.
 */
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";

const t = initTRPC.context<typeof createTRPCContext>().create({
  transformer: superjson,
  errorFormatter({ shape }) {
    return shape;
  },
});

/**
 * 3. ROUTER & PROCEDURE (THE IMPORTANT BIT)
 *
 * These are the pieces you use to build your tRPC API. You should import these a lot in the
 * "/src/server/api/routers" directory.
 */

/**
 * This is how you create new routers and sub-routers in your tRPC API.
 *
 * @see https://trpc.io/docs/router
 */
export const createTRPCRouter = t.router;

/**
 * Public (unauthenticated) procedure
 *
 * This is the base piece you use to build new queries and mutations on your tRPC API. It does not
 * guarantee that a user querying is authorized, but you can still access user session data if they
 * are logged in.
 */
export const publicProcedure = t.procedure;

/** Reusable middleware that enforces users are logged in before running the procedure. */
const enforceUserIsAuthed = t.middleware(({ ctx, next }) => {
  if (!ctx.session || !ctx.session.user) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  return next({
    ctx: {
      // infers the `session` as non-nullable
      session: { ...ctx.session, user: ctx.session.user },
    },
  });
});
export const config = {
  api: {
    bodyParser: {
      sizeLimit: "8mb", // Or "4mb", "8mb", etc. Choose a reasonable limit.
      // Should be large enough for your expected base64 image + other JSON data.
    },
  },
};
/**
 * Protected (authenticated) procedure
 *
 * If you want a query or mutation to ONLY be accessible to logged in users, use this. It verifies
 * the session is valid and guarantees `ctx.session.user` is not null.
 *
 * @see https://trpc.io/docs/procedures
 */
export const protectedProcedure = t.procedure.use(enforceUserIsAuthed);
