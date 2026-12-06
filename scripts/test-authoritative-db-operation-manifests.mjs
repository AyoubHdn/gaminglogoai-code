#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateManifests } from "./generate-authoritative-db-operation-manifests.mjs";

/** @typedef {{sourceSha: string, kind: string, operations: string[], authenticationOperations: string[]}} OperationManifestSummary */
/** @typedef {{futureRoot: OperationManifestSummary, dbCandidate: OperationManifestSummary, deployedDb?: OperationManifestSummary, futurePath: string, candidatePath: string}} ManifestTestResult */

const appRoot = process.cwd();
const deployedDbRoot = process.env.DEPLOYED_DB_SOURCE_ROOT;
if (!deployedDbRoot) throw new Error("DEPLOYED_DB_SOURCE_ROOT is required");
const appSha = "ab7ec2035aeae25655a248d158f9d3da604b07a7";
const candidateDbSha = appSha;
const deployedDbSha = "d891ed384e4e0e1ab071bde073f7dfcf93034a2d";

const first = await mkdtemp(path.join(os.tmpdir(), "gla-manifest-"));
const second = await mkdtemp(path.join(os.tmpdir(), "gla-manifest-"));
try {
  const a = await generateManifests({ appRoot, dbRoot: appRoot, appSha, dbSha: candidateDbSha, outDir: first });
  const b = await generateManifests({ appRoot, dbRoot: appRoot, appSha, dbSha: candidateDbSha, outDir: second });
  assert.deepEqual(await readFile(a.futurePath), await readFile(b.futurePath));
  assert.deepEqual(await readFile(a.candidatePath), await readFile(b.candidatePath));
  assert.ok(a.futureRoot.authenticationOperations.length > 0);
  assert.ok(a.futureRoot.operations.includes("generation.reserveLogo"));
  assert.ok(a.dbCandidate.operations.includes("icons.getOwnedCompletedIcon"));
  assert.equal(a.futureRoot.kind, "root-db-service-client");
  assert.equal(a.dbCandidate.kind, "db-worker");
  const deployed = await generateManifests({ appRoot, dbRoot: appRoot, appSha, dbSha: candidateDbSha, deployedDbRoot, deployedDbSha, outDir: first });
  if (!deployed.deployedDb) throw new Error("Deployed DB manifest was not generated");
  assert.equal(deployed.deployedDb.sourceSha, deployedDbSha);
  assert.ok(deployed.deployedDb.operations.includes("generation.reserveLogo"));
  assert.ok(deployed.deployedDb.authenticationOperations.includes("auth.useVerificationToken"));
  assert.deepEqual(deployed.deployedDb.operations.filter((name) => name.startsWith("icons.")), [
    "icons.getCommunityIcons",
    "icons.getEmoteBases",
    "icons.getSavedIcons",
  ]);
  process.stdout.write(JSON.stringify({
    status: "PASS",
    reproducible: true,
    futureOperationCount: a.futureRoot.operations.length,
    candidateOperationCount: a.dbCandidate.operations.length,
    deployedDbOperationCount: deployed.dbCandidate.operations.length,
    sourceSha: appSha,
    deployedDbSourceSha: deployedDbSha,
  }) + "\n");
} finally {
  await rm(first, { recursive: true, force: true });
  await rm(second, { recursive: true, force: true });
}
