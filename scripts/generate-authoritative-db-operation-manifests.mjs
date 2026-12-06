#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(path.join(process.cwd(), "package.json"));
const ts = require("typescript");

const EXACT_PROCEDURE = /^(?:user|icons|auth|generation)\.[A-Za-z][A-Za-z0-9]*$/;

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) throw new Error(`Unexpected argument: ${value}`);
    const key = value.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) throw new Error(`Missing value for --${key}`);
    result[key] = next;
    index += 1;
  }
  return result;
}

function requireArgument(args, name) {
  const value = args[name];
  if (!value) throw new Error(`Missing --${name}`);
  return path.resolve(value);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function loadSource(root, relativePath) {
  const absolutePath = path.join(root, relativePath);
  const bytes = await readFile(absolutePath);
  const text = bytes.toString("utf8");
  const sourceFile = ts.createSourceFile(
    relativePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  return { relativePath, bytes, text, sourceFile };
}

function literalText(node) {
  if (ts.isLiteralTypeNode(node)) return literalText(node.literal);
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

function findTypeAlias(sourceFile, name) {
  let found;
  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  if (!found) throw new Error(`Missing typed registry ${name}`);
  return found;
}

function stringUnion(sourceFile, name) {
  const alias = findTypeAlias(sourceFile, name);
  const members = alias.type.kind === ts.SyntaxKind.UnionType
    ? alias.type.types
    : [alias.type];
  const values = members.map(literalText);
  if (values.some((value) => !value)) throw new Error(`Registry ${name} is not a string-literal union`);
  return values;
}

function findFunction(sourceFile, name) {
  let found;
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  if (!found) throw new Error(`Missing registry function ${name}`);
  return found;
}

function stringLiteralsInFunction(sourceFile, functionName, predicate) {
  const functionNode = findFunction(sourceFile, functionName);
  const values = [];
  function visit(node) {
    const value = literalText(node);
    if (value && predicate(value)) values.push(value);
    ts.forEachChild(node, visit);
  }
  visit(functionNode.body);
  return values;
}

function uniqueSorted(values, label) {
  const normalized = values.map(String);
  if (normalized.some((value) => !EXACT_PROCEDURE.test(value))) {
    throw new Error(`${label} contains a non-procedure name`);
  }
  const duplicates = normalized.filter((value, index) => normalized.indexOf(value) !== index);
  if (duplicates.length) throw new Error(`${label} contains duplicate procedure names`);
  return [...normalized].sort();
}

function assertDisjointRegistryParts(parts) {
  const seen = new Map();
  for (const [registry, names] of Object.entries(parts)) {
    for (const name of names) {
      const previous = seen.get(name);
      if (previous && previous !== registry) {
        throw new Error(`Conflicting procedure definition: ${name}`);
      }
      seen.set(name, registry);
    }
  }
}

function manifest({ sourceSha, kind, registry, operations, authenticationOperations, inputs }) {
  return {
    schemaVersion: 1,
    manifestVersion: 1,
    sourceSha,
    kind,
    registry,
    operations: uniqueSorted(operations, kind),
    authenticationOperations: uniqueSorted(authenticationOperations, `${kind}.authenticationOperations`),
    sourceInputHashes: Object.fromEntries(
      inputs.map((input) => [input.relativePath.replaceAll("\\", "/"), sha256(input.bytes)]).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

async function writeManifest(outputDir, name, value) {
  const target = path.join(outputDir, name);
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return target;
}

async function readAppRegistry(appRoot, includeGeneration) {
  const inputs = [
    await loadSource(appRoot, "src/server/dbService.ts"),
    await loadSource(appRoot, "src/server/authDbService.ts"),
  ];
  if (includeGeneration) inputs.push(await loadSource(appRoot, "src/server/generation/dbService.ts"));
  const parts = {
    "GamingDbService.DbServiceOperation": uniqueSorted(stringUnion(inputs[0].sourceFile, "DbServiceOperation"), "DbServiceOperation"),
    "GamingAuthDbService.remote-call-registry": uniqueSorted(stringLiteralsInFunction(inputs[1].sourceFile, "createRemoteGamingAuthDbService", (value) => value.startsWith("auth.")), "GamingAuthDbService"),
  };
  if (includeGeneration) {
    parts["GenerationDbService.remote-call-registry"] = uniqueSorted(stringLiteralsInFunction(inputs[2].sourceFile, "createRemoteGenerationDbService", (value) => value.startsWith("generation.")), "GenerationDbService");
  }
  assertDisjointRegistryParts(parts);
  const authenticationOperations = parts["GamingAuthDbService.remote-call-registry"];
  return { inputs, parts, operations: Object.values(parts).flat(), authenticationOperations };
}

async function readRegistries(appRoot, dbRoot, appSha, dbSha, deployedDbRoot, deployedDbSha) {
  const appRegistry = await readAppRegistry(appRoot, true);
  const appInputs = appRegistry.inputs;
  const dbInputs = await Promise.all([
    loadSource(dbRoot, "workers/db/src/index.ts"),
    loadSource(dbRoot, "workers/db/src/auth.ts"),
  ]);
  const deployedInputs = deployedDbRoot
    ? await Promise.all([
        loadSource(deployedDbRoot, "workers/db/src/index.ts"),
        loadSource(deployedDbRoot, "workers/db/src/auth.ts"),
      ])
    : undefined;

  const dbRead = stringUnion(dbInputs[0].sourceFile, "ReadOperation");
  const dbAuth = stringUnion(dbInputs[1].sourceFile, "AuthOperation");
  const dbGeneration = stringLiteralsInFunction(
    dbInputs[0].sourceFile,
    "createDbRpcHandler",
    (value) => value.startsWith("generation."),
  );

  const appParts = appRegistry.parts;
  const dbParts = {
    "workers/db.ReadOperation": uniqueSorted(dbRead, "ReadOperation"),
    "workers/db.AuthOperation": uniqueSorted(dbAuth, "AuthOperation"),
    "workers/db.createDbRpcHandler.generation-dispatch": uniqueSorted([...new Set(dbGeneration)], "generation-dispatch"),
  };
  assertDisjointRegistryParts(appParts);
  assertDisjointRegistryParts(dbParts);
  const deployedParts = deployedInputs
    ? {
        "workers/db.ReadOperation": uniqueSorted(stringUnion(deployedInputs[0].sourceFile, "ReadOperation"), "deployed ReadOperation"),
        "workers/db.AuthOperation": uniqueSorted(stringUnion(deployedInputs[1].sourceFile, "AuthOperation"), "deployed AuthOperation"),
        "workers/db.createDbRpcHandler.generation-dispatch": uniqueSorted([...new Set(stringLiteralsInFunction(deployedInputs[0].sourceFile, "createDbRpcHandler", (value) => value.startsWith("generation.")))], "deployed generation-dispatch"),
      }
    : undefined;
  if (deployedParts) assertDisjointRegistryParts(deployedParts);

  const dbOperations = Object.values(dbParts).flat();
  const dbAuthOperations = dbParts["workers/db.AuthOperation"];

  return {
    futureRoot: manifest({
      sourceSha: appSha,
      kind: "root-db-service-client",
      registry: Object.keys(appParts).join(";"),
          operations: appRegistry.operations,
          authenticationOperations: appRegistry.authenticationOperations,
      inputs: appInputs,
    }),
    dbCandidate: manifest({
      sourceSha: dbSha,
      kind: "db-worker",
      registry: Object.keys(dbParts).join(";"),
      operations: dbOperations,
      authenticationOperations: dbAuthOperations,
      inputs: dbInputs,
    }),
    deployedDb: deployedParts
      ? manifest({
          sourceSha: deployedDbSha,
          kind: "db-worker",
          registry: Object.keys(deployedParts).join(";"),
          operations: Object.values(deployedParts).flat(),
          authenticationOperations: deployedParts["workers/db.AuthOperation"],
          inputs: deployedInputs,
        })
      : undefined,
    registries: { appParts, dbParts, deployedParts },
  };
}

function assertManifest(value, label) {
  if (!value || value.schemaVersion !== 1 || value.manifestVersion !== 1) throw new Error(`${label}: schema version`);
  if (typeof value.sourceSha !== "string" || !/^[0-9a-f]{40}$/.test(value.sourceSha)) throw new Error(`${label}: source SHA`);
  if (!Array.isArray(value.operations) || value.operations.length === 0) throw new Error(`${label}: operations`);
  if (value.operations.some((name, index, list) => !EXACT_PROCEDURE.test(name) || list.indexOf(name) !== index)) throw new Error(`${label}: malformed or duplicate operation`);
  if (JSON.stringify(value.operations) !== JSON.stringify([...value.operations].sort())) throw new Error(`${label}: operations not sorted`);
  if (!Array.isArray(value.authenticationOperations) || value.authenticationOperations.some((name) => !value.operations.includes(name))) throw new Error(`${label}: authentication operations`);
  if (!value.sourceInputHashes || typeof value.sourceInputHashes !== "object" || Array.isArray(value.sourceInputHashes)) throw new Error(`${label}: source input hashes`);
}

export async function generateManifests(options) {
  const result = await readRegistries(
    options.appRoot,
    options.dbRoot,
    options.appSha,
    options.dbSha,
    options.deployedDbRoot,
    options.deployedDbSha,
  );
  await mkdir(options.outDir, { recursive: true });
  const futurePath = await writeManifest(options.outDir, "future-root-required-operations.json", result.futureRoot);
  const candidatePath = await writeManifest(options.outDir, "db-candidate-provided-operations.json", result.dbCandidate);
  const deployedPath = result.deployedDb
    ? await writeManifest(options.outDir, "deployed-db-provided-operations.json", result.deployedDb)
    : undefined;
  const activeRoot = options.activeRoot
    ? await readAppRegistry(options.activeRoot, options.activeRootIncludeGeneration !== false)
    : undefined;
  const activeRootManifest = activeRoot
    ? manifest({
        sourceSha: options.activeRootSha,
        kind: "root-db-service-client",
        registry: Object.keys(activeRoot.parts).join(";"),
        operations: activeRoot.operations,
        authenticationOperations: activeRoot.authenticationOperations,
        inputs: activeRoot.inputs,
      })
    : undefined;
  const activeRootPath = activeRootManifest
    ? await writeManifest(options.outDir, "active-root-required-operations.json", activeRootManifest)
    : undefined;
  assertManifest(result.futureRoot, "future-root-required-operations");
  assertManifest(result.dbCandidate, "db-candidate-provided-operations");
  if (result.deployedDb) assertManifest(result.deployedDb, "deployed-db-provided-operations");
  if (activeRootManifest) assertManifest(activeRootManifest, "active-root-required-operations");
  return { ...result, futurePath, candidatePath, deployedPath, activeRootPath, activeRootManifest };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = await generateManifests({
    appRoot: requireArgument(args, "app-root"),
    dbRoot: requireArgument(args, "db-root"),
    appSha: args["app-sha"],
    dbSha: args["db-sha"],
    outDir: requireArgument(args, "out-dir"),
    deployedDbRoot: args["deployed-db-root"] ? path.resolve(args["deployed-db-root"]) : undefined,
    deployedDbSha: args["deployed-db-sha"],
    activeRoot: args["active-root"] ? path.resolve(args["active-root"]) : undefined,
    activeRootSha: args["active-root-sha"],
    activeRootIncludeGeneration: args["active-root-include-generation"] !== "false",
  });
  if (!/^[0-9a-f]{40}$/i.test(result.futureRoot.sourceSha) || !/^[0-9a-f]{40}$/i.test(result.dbCandidate.sourceSha)) throw new Error("Source SHA must be exact 40-character hex");
  process.stdout.write(JSON.stringify({
    futureRoot: result.futurePath,
    dbCandidate: result.candidatePath,
    deployedDb: result.deployedPath,
    activeRoot: result.activeRootPath,
    futureOperations: result.futureRoot.operations.length,
    candidateOperations: result.dbCandidate.operations.length,
  }) + "\n");
}
