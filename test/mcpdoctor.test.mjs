import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { analyzeTools } from '../src/analyze.mjs';
import { inspectServer } from '../src/protocol.mjs';
import { renderHtml, renderMarkdown } from '../src/render.mjs';

const run = promisify(execFile);

async function fakeServer() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'mcpdoctor-'));
  const file = path.join(cwd, 'server.mjs');
  await writeFile(file, `import readline from 'node:readline';
const input = readline.createInterface({ input: process.stdin });
for await (const line of input) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') reply(message.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } });
  if (message.method === 'tools/list') reply(message.id, { tools: [{ name: 'read_file', description: 'Read a file', inputSchema: { type: 'object', properties: {} } }, { name: 'run_command', inputSchema: {} }] });
  if (message.method === 'resources/list') reply(message.id, { resources: [] });
  if (message.method === 'prompts/list') reply(message.id, { prompts: [] });
}
function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n'); }
`);
  return { cwd, file };
}

test('flags missing descriptions, side effects, and weak schemas', () => {
  const findings = analyzeTools([{ name: 'delete_file', inputSchema: {} }]);
  assert.deepEqual(findings.map((item) => item.code), ['missing-description', 'side-effect-capability', 'weak-input-schema']);
});

test('performs MCP initialize and list requests over stdio', async () => {
  const fixture = await fakeServer();
  const report = await inspectServer({ command: process.execPath, args: [fixture.file], cwd: fixture.cwd, timeoutMs: 1000 });
  assert.equal(report.serverName, 'fixture');
  assert.equal(report.protocolVersion, '2025-06-18');
  assert.equal(report.tools.length, 2);
  assert.match(report.findings.map((item) => item.code).join(','), /missing-description/);
});

test('renders a reviewable report', () => {
  const report = { command: 'node server.mjs', serverName: 'fixture', serverVersion: '1.0.0', protocolVersion: '2025-06-18', durationMs: 4, redactions: 1, counts: { warning: 1 }, findings: [{ severity: 'warning', code: 'missing-description', tool: 'run', message: 'Add a description.' }], tools: [{ name: 'run', description: '' }], resources: [], prompts: [], capabilities: {}, stderr: '' };
  assert.match(renderHtml(report), /missing-description/);
  assert.match(renderMarkdown(report), /Tools \(1\)/);
  assert.match(renderMarkdown(report), /redacted locally/);
});

test('CLI writes JSON and strict mode reports findings', async () => {
  const fixture = await fakeServer(); const output = path.join(fixture.cwd, 'nested', 'report.json');
  await assert.rejects(run(process.execPath, [path.resolve('bin/mcpdoctor.mjs'), 'inspect', '--format', 'json', '--out', output, '--strict', '--timeout', '1000', '--', process.execPath, fixture.file]));
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.tools.length, 2);
  assert.ok(report.findings.length > 0);
});
