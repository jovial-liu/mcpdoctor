import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { analyzeTools, healthScore } from '../src/analyze.mjs';
import { compareReports } from '../src/diff.mjs';
import { inspectServer, MODERN_PROTOCOL } from '../src/protocol.mjs';
import { renderDiffHtml, renderDiffMarkdown, renderHtml, renderMarkdown, renderSarif } from '../src/render.mjs';

const run = promisify(execFile);

async function fakeServer({ era = 'modern', invalidStdout = false, hangTools = false, omitModernMetadata = false } = {}) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'mcpdoctor-'));
  const file = path.join(cwd, 'server.mjs');
  await writeFile(file, `import readline from 'node:readline';
const era = ${JSON.stringify(era)};
const hangTools = ${JSON.stringify(hangTools)};
const omitModernMetadata = ${JSON.stringify(omitModernMetadata)};
${invalidStdout ? "process.stdout.write('not-json\\n');" : ''}
const input = readline.createInterface({ input: process.stdin });
for await (const line of input) {
  const message = JSON.parse(line);
  if (message.method === 'server/discover') {
    if (era === 'modern') reply(message.id, { supportedVersions: ['2026-07-28'], capabilities: { tools: {}, resources: {}, prompts: {} }, instructions: 'Use read_file first.', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'modern-fixture', version: '2.0.0' } } });
    else fail(message.id, -32601, 'Method not found');
  }
  if (message.method === 'initialize') reply(message.id, { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'legacy-fixture', version: '1.0.0' } });
  if (message.method === 'tools/list') {
    if (hangTools) continue;
    if (era === 'modern' && !message.params?.cursor) reply(message.id, { tools: [{ name: 'read_file', description: 'Read one file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }], nextCursor: 'page-2' });
    else if (era === 'modern') reply(message.id, { tools: [{ name: 'search.docs', description: 'Search documentation', inputSchema: { type: 'object', properties: {} } }] });
    else reply(message.id, { tools: [{ name: 'run_command', inputSchema: {} }] });
  }
  if (message.method === 'resources/list') reply(message.id, { resources: [] });
  if (message.method === 'resources/templates/list') reply(message.id, { resourceTemplates: [] });
  if (message.method === 'prompts/list') reply(message.id, { prompts: [] });
}
function reply(id, result) {
  if (era === 'modern' && !omitModernMetadata) result = { resultType: 'complete', ttlMs: 60000, cacheScope: 'private', ...result };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
}
function fail(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\\n'); }
`);
  return { cwd, file };
}

test('finds tool naming, schema, annotation, and side-effect risks', () => {
  const findings = analyzeTools([{ name: 'delete file', description: 'Delete a file', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', $ref: 'https://example.test/schema.json' } }]);
  const codes = findings.map((item) => item.code);
  assert.ok(codes.includes('invalid-tool-name'));
  assert.ok(codes.includes('side-effect-capability'));
  assert.ok(codes.includes('annotation-conflict'));
  assert.ok(codes.includes('external-schema-ref'));
  assert.equal(healthScore(findings).status, 'review');
});

test('negotiates the modern era and follows pagination', async () => {
  const fixture = await fakeServer();
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 500 });
  assert.equal(report.era, 'modern');
  assert.equal(report.protocolVersion, MODERN_PROTOCOL);
  assert.equal(report.serverName, 'modern-fixture');
  assert.equal(report.tools.length, 2);
  assert.equal(report.requests['tools/list'].pages, 2);
  assert.equal(report.requests['resources/templates/list'].state, 'ok');
  assert.equal(report.health.score, 100);
});

test('reports required modern result and cache metadata omissions', async () => {
  const fixture = await fakeServer({ omitModernMetadata: true });
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 500 });
  const codes = report.findings.map((item) => item.code);
  assert.ok(codes.includes('missing-result-type'));
  assert.ok(codes.includes('missing-cache-metadata'));
  assert.ok(report.findings.some((item) => item.method === 'server/discover'));
  assert.ok(report.findings.some((item) => item.method === 'tools/list'));
  assert.equal(report.health.status, 'critical');
});

test('falls back to a legacy initialize handshake on method-not-found', async () => {
  const fixture = await fakeServer({ era: 'legacy' });
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 500 });
  assert.equal(report.era, 'legacy');
  assert.equal(report.protocolVersion, '2025-11-25');
  assert.deepEqual(report.negotiation.attempts.map((item) => item.era), ['modern', 'legacy']);
  assert.equal(report.requests['resources/list'].state, 'skipped');
  assert.ok(report.findings.some((item) => item.code === 'side-effect-capability'));
});

test('pinned modern mode refuses a legacy-only server', async () => {
  const fixture = await fakeServer({ era: 'legacy' });
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 500, era: 'modern' });
  assert.equal(report.era, 'unknown');
  assert.ok(report.findings.some((item) => item.code === 'connection-failed'));
  assert.equal(report.health.status, 'critical');
});

test('reports non-JSON stdout as a transport violation', async () => {
  const fixture = await fakeServer({ invalidStdout: true });
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 500 });
  assert.ok(report.findings.some((item) => item.code === 'invalid-stdout'));
  assert.equal(report.invalidStdout[0], 'not-json');
});

test('times out a declared capability without hanging the inspection', async () => {
  const fixture = await fakeServer({ hangTools: true });
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 100 });
  assert.equal(report.requests['tools/list'].state, 'timeout');
  assert.ok(report.findings.some((item) => item.code === 'request-timeout'));
  assert.equal(report.health.status, 'critical');
});

test('renders health, negotiation, and SARIF', async () => {
  const fixture = await fakeServer();
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 500 });
  assert.match(renderHtml(report), /health \/ 100/);
  assert.match(renderMarkdown(report), /Capability requests/);
  const sarif = JSON.parse(renderSarif(report));
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].properties.protocolVersion, MODERN_PROTOCOL);
});

test('CLI writes SARIF and strict mode reports legacy findings', async () => {
  const fixture = await fakeServer({ era: 'legacy' }); const output = path.join(fixture.cwd, 'nested', 'report.sarif');
  await assert.rejects(run(process.execPath, [path.resolve('bin/mcpdoctor.mjs'), 'inspect', '--format', 'sarif', '--out', output, '--strict', '--timeout', '500', '--', process.execPath, fixture.file]));
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.version, '2.1.0');
  assert.ok(report.runs[0].results.length > 0);
});

test('compares tool, schema, capability, protocol, and health drift', () => {
  const before = { serverName: 'fixture', serverVersion: '1', era: 'legacy', protocolVersion: '2025-11-25', health: { score: 96 }, capabilities: { tools: {}, resources: {} }, tools: [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }, { name: 'old_tool', inputSchema: { type: 'object' } }] };
  const after = { serverName: 'fixture', serverVersion: '2', era: 'modern', protocolVersion: '2026-07-28', health: { score: 80 }, capabilities: { tools: {}, prompts: {} }, tools: [{ name: 'read_file', description: 'Read safely', inputSchema: { type: 'object', required: ['path'] } }, { name: 'new_tool', inputSchema: { type: 'object' } }] };
  const diff = compareReports(before, after); const codes = diff.changes.map((item) => item.code);
  assert.ok(codes.includes('tool-removed'));
  assert.ok(codes.includes('tool-added'));
  assert.ok(codes.includes('input-schema-changed'));
  assert.ok(codes.includes('capability-removed'));
  assert.ok(codes.includes('protocol-changed'));
  assert.equal(diff.summary.breaking, true);
  assert.equal(diff.summary.healthDelta, -16);
  assert.match(renderDiffMarkdown(diff), /Breaking: yes/);
  assert.match(renderDiffHtml(diff), /BREAKING DRIFT/);
});

test('CLI diff writes JSON and fails on breaking drift', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mcpdoctor-diff-')); const beforeFile = path.join(root, 'before.json'); const afterFile = path.join(root, 'after.json'); const output = path.join(root, 'nested', 'diff.json');
  await writeFile(beforeFile, JSON.stringify({ tools: [{ name: 'removed', inputSchema: { type: 'object' } }], capabilities: { tools: {} }, health: { score: 100 } }));
  await writeFile(afterFile, JSON.stringify({ tools: [], capabilities: {}, health: { score: 90 } }));
  await assert.rejects(run(process.execPath, [path.resolve('bin/mcpdoctor.mjs'), 'diff', beforeFile, afterFile, '--format', 'json', '--out', output, '--strict']));
  const diff = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(diff.summary.breaking, true);
  assert.equal(diff.changes[0].code, 'tool-removed');
});
