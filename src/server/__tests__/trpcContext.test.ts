import assert from "node:assert/strict";
import test from "node:test";
import type { CreateNextContextOptions } from "@trpc/server/adapters/next";
import type { Session } from "next-auth";
import type { PrismaClient } from "@prisma/client";
import type { GamingDbService } from "../dbService.ts";
import {
  createTRPCContext,
  usesLegacyPrismaForTRPCContext,
} from "../api/trpc.ts";

const session: Session = {
  user: { id: "service-user", email: "service-user@example.invalid" },
  expires: "2099-01-01T00:00:00.000Z",
};

const dbService = {} as GamingDbService;
const requestOptions = {
  req: {} as CreateNextContextOptions["req"],
  res: {} as CreateNextContextOptions["res"],
};

function withProfile<T>(
  values: Record<string, string | undefined>,
  callback: () => Promise<T>,
): Promise<T> {
  const names = [
    "DB_AUTH_BACKEND",
    "DB_READS_BACKEND",
    "DB_GENERATION_BACKEND",
  ] as const;
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) {
    const value = values[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return callback().finally(() => {
    for (const name of names) {
      const value = previous[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

void test("service-generation context does not import or expose Prisma", async () => {
  await withProfile(
    {
      DB_AUTH_BACKEND: "service",
      DB_READS_BACKEND: "service",
      DB_GENERATION_BACKEND: "service",
    },
    async () => {
      let prismaLoads = 0;
      const context = await createTRPCContext(requestOptions, {
        getServerAuthSession: () => Promise.resolve(session),
        createRequestGamingDbService: () => Promise.resolve(dbService),
        loadPrisma: () => {
          prismaLoads += 1;
          return Promise.reject(new Error("PRISMA_MUST_NOT_LOAD"));
        },
      });
      assert.equal(prismaLoads, 0);
      assert.equal(context.prisma, context.prisma);
      assert.throws(() => context.prisma.user, /service-backed Worker profile/);
      assert.equal(context.dbService, dbService);
    },
  );
});

void test("legacy Vercel context still loads Prisma", async () => {
  await withProfile(
    {
      DB_AUTH_BACKEND: "prisma",
      DB_READS_BACKEND: "prisma",
      DB_GENERATION_BACKEND: "legacy",
    },
    async () => {
      const prisma = {} as PrismaClient;
      let prismaLoads = 0;
      const context = await createTRPCContext(requestOptions, {
        getServerAuthSession: () => Promise.resolve(session),
        createRequestGamingDbService: () => Promise.resolve(dbService),
        loadPrisma: () => {
          prismaLoads += 1;
          return Promise.resolve(prisma);
        },
      });
      assert.equal(prismaLoads, 1);
      assert.equal(context.prisma, prisma);
    },
  );
});

void test("service-generation profile fails closed without DB_SERVICE", async () => {
  await withProfile(
    {
      DB_AUTH_BACKEND: "service",
      DB_READS_BACKEND: "service",
      DB_GENERATION_BACKEND: "service",
    },
    async () => {
      let prismaLoads = 0;
      await assert.rejects(
        createTRPCContext(requestOptions, {
          getServerAuthSession: () => Promise.resolve(session),
          createRequestGamingDbService: () => {
            return Promise.reject(
              new Error("DB_SERVICE binding is required for service reads"),
            );
          },
          loadPrisma: () => {
            prismaLoads += 1;
            return Promise.reject(new Error("PRISMA_FALLBACK_USED"));
          },
        }),
        /DB_SERVICE binding is required/,
      );
      assert.equal(prismaLoads, 0);
    },
  );
});

void test("only the complete service profile suppresses legacy Prisma", () => {
  assert.equal(
    usesLegacyPrismaForTRPCContext({
      DB_AUTH_BACKEND: "service",
      DB_READS_BACKEND: "service",
      DB_GENERATION_BACKEND: "service",
    }),
    false,
  );
  assert.equal(
    usesLegacyPrismaForTRPCContext({
      DB_AUTH_BACKEND: "service",
      DB_READS_BACKEND: "service",
      DB_GENERATION_BACKEND: "legacy",
    }),
    true,
  );
});
