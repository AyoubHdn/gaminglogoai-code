#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const lineEndingRoots = await Promise.all([
  mkdtemp(path.join(os.tmpdir(), "gla-manifest-crlf-")),
  mkdtemp(path.join(os.tmpdir(), "gla-manifest-lf-")),
  mkdtemp(path.join(os.tmpdir(), "gla-manifest-cr-")),
]);
const sourceFiles = [
  "src/server/dbService.ts",
  "src/server/authDbService.ts",
  "src/server/generation/dbService.ts",
  "workers/db/src/index.ts",
  "workers/db/src/auth.ts",
];
/** @type {Map<string, string>} */
const sourceText = new Map();
for (const relativePath of sourceFiles) {
  sourceText.set(relativePath, (await readFile(path.join(appRoot, relativePath), "utf8"))
    .replace(/\r\n|\r|\n/g, "\n"));
}
for (const [index, ending] of ["\r\n", "\n", "\r"].entries()) {
  for (const relativePath of sourceFiles) {
    const root = lineEndingRoots[index];
    if (root === undefined) throw new Error(`Missing line-ending fixture root: ${index}`);
    const target = path.join(root, relativePath);
    const text = sourceText.get(relativePath);
    if (text === undefined) throw new Error(`Missing fixture source: ${relativePath}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text.replace(/\n/g, ending), "utf8");
  }
}

/** @param {string} root @returns {Promise<{future: Buffer, candidate: Buffer, output: string}>} */
async function generateLineEndingManifest(root) {
  const output = await mkdtemp(path.join(os.tmpdir(), "gla-manifest-line-endings-"));
  const result = await generateManifests({
    appRoot: root,
    dbRoot: root,
    appSha,
    dbSha: candidateDbSha,
    outDir: output,
  });
  return {
    future: await readFile(result.futurePath),
    candidate: await readFile(result.candidatePath),
    output,
  };
}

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
  const lineEndingResults = await Promise.all(lineEndingRoots.map(generateLineEndingManifest));
  const [crlfResult, lfResult, crResult] = lineEndingResults;
  if (!crlfResult || !lfResult || !crResult) throw new Error("Missing line-ending manifest result");
  assert.deepEqual(crlfResult.future, lfResult.future);
  assert.deepEqual(lfResult.future, crResult.future);
  assert.deepEqual(crlfResult.candidate, lfResult.candidate);
  assert.deepEqual(lfResult.candidate, crResult.candidate);
  for (const result of lineEndingResults) await rm(result.output, { recursive: true, force: true });
  process.stdout.write(JSON.stringify({
    status: "PASS",
    reproducible: true,
    lineEndingCanonicalization: "PASS",
    futureOperationCount: a.futureRoot.operations.length,
    candidateOperationCount: a.dbCandidate.operations.length,
    deployedDbOperationCount: deployed.dbCandidate.operations.length,
    sourceSha: appSha,
    deployedDbSourceSha: deployedDbSha,
  }) + "\n");
} finally {
  await rm(first, { recursive: true, force: true });
  await rm(second, { recursive: true, force: true });
  for (const root of lineEndingRoots) await rm(root, { recursive: true, force: true });
}
