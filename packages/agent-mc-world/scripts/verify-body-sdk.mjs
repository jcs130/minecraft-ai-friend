// Run from the SDK checkout against its build or an independent installed consumer.
// This check never opens a game connection or imports a server bridge.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const consumer = process.argv[2] && resolve(process.argv[2]);
const from = createRequire(consumer ? join(consumer, 'consumer.mjs') : import.meta.url);
const root = dirname(realpathSync(from.resolve('agent-mc-world/package.json')));
if (consumer) assert.equal(root, realpathSync(join(consumer, 'node_modules', 'agent-mc-world')),
  'The consumer must have its own installation of agent-mc-world');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const sdk = await import(pathToFileURL(from.resolve('agent-mc-world/client')).href);
assert.equal(sdk.BODY_PROTOCOL, 'agent-mc-body/v1');

const declaration = join(root, pkg.exports['./client'].types);
const program = ts.createProgram([declaration], { module: ts.ModuleKind.NodeNext, noEmit: true, types: [] });
const checker = program.getTypeChecker();
const source = program.getSourceFile(declaration);
assert.ok(source, 'Missing /client declarations');
const exports = new Set(checker.getExportsOfModule(checker.getSymbolAtLocation(source)).map(s => s.name));

const requirements = {
  shared: ['BODY_PROTOCOL', 'ACTION_VERBS', 'MOTION_VERBS', 'createBodyAdapterWorld', 'classifyWake',
    'operationObservation', 'MINING_LIMIT_DEFAULTS', 'isMiningWarningText'],
  mineflayer: ['MinecraftAgentClient', 'parseSteps', 'SKILL_NAMES', 'SKILL_STEP_SCHEMA'],
  types: ['BodyAdapter', 'BodyWorldSelection', 'BodyIdentity', 'BodySnapshot', 'BodyEvent', 'BodyAction',
    'ActionReceipt', 'OperationObservation', 'MiningLimits', 'NumenBodyPort', 'NumenBodyFacts'],
};
for (const [group, names] of Object.entries(requirements)) {
  for (const name of names) {
    assert.ok(exports.has(name), 'Missing /client declaration for ' + name);
    if (group !== 'types') assert.ok(sdk[name] !== undefined, 'Missing /client runtime export for ' + name);
  }
}
console.log(JSON.stringify({ package: pkg.name, version: pkg.version, protocol: sdk.BODY_PROTOCOL, requirements }));
