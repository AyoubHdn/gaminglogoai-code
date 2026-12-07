#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(path.join(process.cwd(), "package.json"));

/** @type {typeof import("typescript")} */
const ts = require("typescript");

const EXACT_PROCEDURE = /^(?:user|icons|auth|generation)\.[A-Za-z][A-Za-z0-9]*$/;

/**
 * @typedef {import("typescript").Node} TsNode
 * @typedef {import("typescript").SourceFile} TsSourceFile
 * @typedef {import("typescript").TypeAliasDeclaration} TsTypeAliasDeclaration
 * @typedef {import("typescript").FunctionDeclaration} TsFunctionDeclaration
 * @typedef {{relativePath: string, bytes: Buffer, text: string, sourceFile: TsSourceFile}} SourceInput
 * @typedef {Record<string, string>} CliArguments
 * @typedef {[string, string]} StringPair
 * @typedef {Record<string, string[]>} OperationRegistries
 * @typedef {"root-db-service-client" | "db-worker"} ManifestKind
 * @typedef {{schemaVersion: 1, manifestVersion: 1, sourceSha: string, kind: ManifestKind, registry: string, operations: string[], authenticationOperations: string[], sourceInputHashes: Record<string, string>}} OperationManifest
 * @typedef {{inputs: SourceInput[], parts: OperationRegistries, operations: string[], authenticationOperations: string[]}} AppRegistry
 * @typedef {{appRoot: string, dbRoot: string, appSha: string, dbSha: string, outDir: string, deployedDbRoot?: string, deployedDbSha?: string, activeRoot?: string, activeRootSha?: string, activeRootIncludeGeneration?: boolean}} ManifestOptions
 * @typedef {{futureRoot: OperationManifest, dbCandidate: OperationManifest, deployedDb?: OperationManifest, registries: {appParts: OperationRegistries, dbParts: OperationRegistries, deployedParts?: OperationRegistries}}} RegistryResult
 * @typedef {RegistryResult & {futurePath: string, candidatePath: string, deployedPath?: string, activeRootPath?: string, activeRootManifest?: OperationManifest}} ManifestResult
 */

/** @param {string[]} argv @returns {CliArguments} */
function parseArgs(argv) {
  /** @type {CliArguments} */
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (typeof value !== "string" || !value.startsWith("--")) throw new Error(`Unexpected argument: ${value}`);
    const key = value.slice(2);
    const next = argv[index + 1];
    if (typeof next !== "string" || next.startsWith("--")) throw new Error(`Missing value for --${key}`);
    result[key] = next;
    index += 1;
  }
  return result;
}

/** @param {CliArguments} args @param {string} name @returns {string} */
function requireValue(args, name) {
  const value = args[name];
  if (!value) throw new Error(`Missing --${name}`);
  return value;
}

/** @param {CliArguments} args @param {string} name @returns {string} */
function requireArgument(args, name) {
  const value = requireValue(args, name);
  return path.resolve(value);
}

/** @param {Buffer} bytes @returns {string} */
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Decode UTF-8 strictly and make line endings part of the manifest's explicit
 * cross-platform hashing contract. Canonical CRLF bytes match the reviewed
 * manifests generated from the Windows source tree.
 *
 * @param {Buffer} rawBytes
 * @param {string} relativePath
 * @returns {{bytes: Buffer, text: string}}
 */
function canonicalSourceBytes(rawBytes, relativePath) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
  } catch (error) {
    throw new Error(`Invalid UTF-8 source input: ${relativePath}`, { cause: error });
  }
  const canonicalText = text.replace(/\r\n|\r|\n/g, "\n").replace(/\n/g, "\r\n");
  return { bytes: Buffer.from(canonicalText, "utf8"), text: canonicalText };
}

/** @param {string} root @param {string} relativePath @returns {Promise<SourceInput>} */
async function loadSource(root, relativePath) {
  const absolutePath = path.join(root, relativePath);
  const canonical = canonicalSourceBytes(await readFile(absolutePath), relativePath);
  const { bytes, text } = canonical;
  const sourceFile = ts.createSourceFile(
    relativePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  return { relativePath, bytes, text, sourceFile };
}

/** @param {TsNode} node @returns {string | undefined} */
function literalText(node) {
  if (ts.isLiteralTypeNode(node)) return literalText(node.literal);
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : undefined;
}

/** @param {TsSourceFile} sourceFile @param {string} name @returns {TsTypeAliasDeclaration} */
function findTypeAlias(sourceFile, name) {
  /** @type {TsTypeAliasDeclaration | undefined} */
  let found;
  /** @param {TsNode} node */
  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  if (!found) throw new Error(`Missing typed registry ${name}`);
  return found;
}

/** @param {TsSourceFile} sourceFile @param {string} name @returns {string[]} */
function stringUnion(sourceFile, name) {
  const alias = findTypeAlias(sourceFile, name);
  const members = ts.isUnionTypeNode(alias.type)
    ? alias.type.types
    : [alias.type];
  const values = members.map(literalText);
  /** @type {string[]} */
  const stringValues = [];
  for (const value of values) {
    if (typeof value !== "string" || !value) throw new Error(`Registry ${name} is not a string-literal union`);
    stringValues.push(value);
  }
  return stringValues;
}

/** @param {TsSourceFile} sourceFile @param {string} name @returns {TsFunctionDeclaration} */
function findFunction(sourceFile, name) {
  /** @type {TsFunctionDeclaration | undefined} */
  let found;
  /** @param {TsNode} node */
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  if (!found) throw new Error(`Missing registry function ${name}`);
  return found;
}

/** @param {TsSourceFile} sourceFile @param {string} functionName @param {(value: string) => boolean} predicate @returns {string[]} */
function stringLiteralsInFunction(sourceFile, functionName, predicate) {
  const functionNode = findFunction(sourceFile, functionName);
  if (!functionNode.body) throw new Error(`Registry function ${functionName} has no body`);
  /** @type {string[]} */
  const values = [];
  /** @param {TsNode} node */
  function visit(node) {
    const value = literalText(node);
    if (value && predicate(value)) values.push(value);
    ts.forEachChild(node, visit);
  }
  visit(functionNode.body);
  return values;
}

/** @param {string[]} values @param {string} label @returns {string[]} */
function uniqueSorted(values, label) {
  const normalized = [...values];
  if (normalized.some((value) => !EXACT_PROCEDURE.test(value))) {
    throw new Error(`${label} contains a non-procedure name`);
  }
  const duplicates = normalized.filter((value, index) => normalized.indexOf(value) !== index);
  if (duplicates.length) throw new Error(`${label} contains duplicate procedure names`);
  return [...normalized].sort();
}

/** @param {OperationRegistries} parts @returns {void} */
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

/** @param {{sourceSha: string, kind: ManifestKind, registry: string, operations: string[], authenticationOperations: string[], inputs: SourceInput[]}} value @returns {OperationManifest} */
function manifest({ sourceSha, kind, registry, operations, authenticationOperations, inputs }) {
  /** @type {StringPair[]} */
  const sourceInputHashEntries = [];
  for (const input of inputs) {
    sourceInputHashEntries.push([input.relativePath.replaceAll("\\", "/"), sha256(input.bytes)]);
  }
  return {
    schemaVersion: 1,
    manifestVersion: 1,
    sourceSha,
    kind,
    registry,
    operations: uniqueSorted(operations, kind),
    authenticationOperations: uniqueSorted(authenticationOperations, `${kind}.authenticationOperations`),
    sourceInputHashes: Object.fromEntries(sourceInputHashEntries.sort(([a], [b]) => a.localeCompare(b))),
  };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is string[]} */
function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** @param {unknown} value @returns {value is Record<string, string>} */
function isStringRecord(value) {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

/** @param {string} outputDir @param {string} name @param {OperationManifest} value @returns {Promise<string>} */
async function writeManifest(outputDir, name, value) {
  const target = path.join(outputDir, name);
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return target;
}

/** @param {string} appRoot @param {boolean} includeGeneration @returns {Promise<AppRegistry>} */
async function readAppRegistry(appRoot, includeGeneration) {
  const dbInput = await loadSource(appRoot, "src/server/dbService.ts");
  const authInput = await loadSource(appRoot, "src/server/authDbService.ts");
  /** @type {SourceInput[]} */
  const inputs = [dbInput, authInput];
  /** @type {OperationRegistries} */
  const parts = {
    "GamingDbService.DbServiceOperation": uniqueSorted(stringUnion(dbInput.sourceFile, "DbServiceOperation"), "DbServiceOperation"),
    "GamingAuthDbService.remote-call-registry": uniqueSorted(stringLiteralsInFunction(authInput.sourceFile, "createRemoteGamingAuthDbService", (value) => value.startsWith("auth.")), "GamingAuthDbService"),
  };
  if (includeGeneration) {
    const generationInput = await loadSource(appRoot, "src/server/generation/dbService.ts");
    inputs.push(generationInput);
    parts["GenerationDbService.remote-call-registry"] = uniqueSorted(stringLiteralsInFunction(generationInput.sourceFile, "createRemoteGenerationDbService", (value) => value.startsWith("generation.")), "GenerationDbService");
  }
  assertDisjointRegistryParts(parts);
  const authenticationOperations = parts["GamingAuthDbService.remote-call-registry"];
  if (!authenticationOperations) throw new Error("Missing authentication registry");
  return { inputs, parts, operations: Object.values(parts).flat(), authenticationOperations };
}

/** @param {string} appRoot @param {string} dbRoot @param {string} appSha @param {string} dbSha @param {string | undefined} deployedDbRoot @param {string | undefined} deployedDbSha @returns {Promise<RegistryResult>} */
async function readRegistries(appRoot, dbRoot, appSha, dbSha, deployedDbRoot, deployedDbSha) {
  const appRegistry = await readAppRegistry(appRoot, true);
  const appInputs = appRegistry.inputs;
  const dbIndexInput = await loadSource(dbRoot, "workers/db/src/index.ts");
  const dbAuthInput = await loadSource(dbRoot, "workers/db/src/auth.ts");
  const dbInputs = [dbIndexInput, dbAuthInput];
  const deployedIndexInput = deployedDbRoot ? await loadSource(deployedDbRoot, "workers/db/src/index.ts") : undefined;
  const deployedAuthInput = deployedDbRoot ? await loadSource(deployedDbRoot, "workers/db/src/auth.ts") : undefined;
  const deployedInputs = deployedIndexInput && deployedAuthInput ? [deployedIndexInput, deployedAuthInput] : undefined;

  const dbRead = stringUnion(dbIndexInput.sourceFile, "ReadOperation");
  const dbAuth = stringUnion(dbAuthInput.sourceFile, "AuthOperation");
  const dbGeneration = stringLiteralsInFunction(
    dbIndexInput.sourceFile,
    "createDbRpcHandler",
    (value) => value.startsWith("generation."),
  );

  const appParts = appRegistry.parts;
  /** @type {OperationRegistries} */
  const dbParts = {
    "workers/db.ReadOperation": uniqueSorted(dbRead, "ReadOperation"),
    "workers/db.AuthOperation": uniqueSorted(dbAuth, "AuthOperation"),
    "workers/db.createDbRpcHandler.generation-dispatch": uniqueSorted([...new Set(dbGeneration)], "generation-dispatch"),
  };
  assertDisjointRegistryParts(appParts);
  assertDisjointRegistryParts(dbParts);
  const deployedParts = deployedInputs && deployedIndexInput && deployedAuthInput
    ? {
        "workers/db.ReadOperation": uniqueSorted(stringUnion(deployedIndexInput.sourceFile, "ReadOperation"), "deployed ReadOperation"),
        "workers/db.AuthOperation": uniqueSorted(stringUnion(deployedAuthInput.sourceFile, "AuthOperation"), "deployed AuthOperation"),
        "workers/db.createDbRpcHandler.generation-dispatch": uniqueSorted([...new Set(stringLiteralsInFunction(deployedIndexInput.sourceFile, "createDbRpcHandler", (value) => value.startsWith("generation.")))], "deployed generation-dispatch"),
      }
    : undefined;
  if (deployedParts) assertDisjointRegistryParts(deployedParts);

  const dbOperations = Object.values(dbParts).flat();
  const dbAuthOperations = dbParts["workers/db.AuthOperation"];
  if (!dbAuthOperations) throw new Error("Missing DB authentication registry");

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
    deployedDb: deployedParts && deployedInputs
      ? manifest({
          sourceSha: deployedDbSha ?? (() => { throw new Error("Missing deployed DB source SHA"); })(),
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

/** @param {unknown} value @param {string} label @returns {asserts value is OperationManifest} */
function assertManifest(value, label) {
  if (!isRecord(value) || value.schemaVersion !== 1 || value.manifestVersion !== 1) throw new Error(`${label}: schema version`);
  if (typeof value.sourceSha !== "string" || !/^[0-9a-f]{40}$/.test(value.sourceSha)) throw new Error(`${label}: source SHA`);
  if (!isStringArray(value.operations) || value.operations.length === 0) throw new Error(`${label}: operations`);
  const operations = value.operations;
  if (operations.some((name, index, list) => !EXACT_PROCEDURE.test(name) || list.indexOf(name) !== index)) throw new Error(`${label}: malformed or duplicate operation`);
  if (JSON.stringify(operations) !== JSON.stringify([...operations].sort())) throw new Error(`${label}: operations not sorted`);
  if (!isStringArray(value.authenticationOperations) || value.authenticationOperations.some((name) => !operations.includes(name))) throw new Error(`${label}: authentication operations`);
  if (!isStringRecord(value.sourceInputHashes)) throw new Error(`${label}: source input hashes`);
}

/** @param {ManifestOptions} options @returns {Promise<ManifestResult>} */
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
        sourceSha: options.activeRootSha ?? (() => { throw new Error("Missing active root source SHA"); })(),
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = await generateManifests({
    appRoot: requireArgument(args, "app-root"),
    dbRoot: requireArgument(args, "db-root"),
    appSha: requireValue(args, "app-sha"),
    dbSha: requireValue(args, "db-sha"),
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
