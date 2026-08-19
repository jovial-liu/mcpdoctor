#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectServer } from '../src/protocol.mjs';
import { renderHtml, renderJson, renderMarkdown } from '../src/render.mjs';

const args = process.argv.slice(2);
if (args[0] === '--version' || args[0] === '-v') { console.log('0.1.0'); process.exit(0); }
if (['--help', '-h', 'help'].includes(args[0])) { printHelp(); process.exit(0); }
const mode = args.shift();
if (mode !== 'inspect') { console.error('mcpdoctor: use `inspect` (try --help)'); process.exitCode = 2; }
else await inspect(args);

async function inspect(values) {
  const separator = values.indexOf('--'); const options = separator === -1 ? values : values.slice(0, separator); const commandParts = separator === -1 ? [] : values.slice(separator + 1);
  let cwd = process.cwd(); let out = 'mcpdoctor.html'; let format = 'html'; let timeoutMs = 5000; let redact = true; let strict = false;
  for (let index = 0; index < options.length; index += 1) {
    const arg = options[index];
    if (arg === '--cwd') cwd = options[++index] ?? '';
    else if (arg === '--out') out = options[++index] ?? '';
    else if (arg === '--format') format = options[++index] ?? '';
    else if (arg === '--timeout') timeoutMs = Number(options[++index]);
    else if (arg === '--no-redact') redact = false;
    else if (arg === '--strict') strict = true;
    else { console.error(`mcpdoctor: unknown option ${arg}`); process.exitCode = 2; return; }
  }
  if (!commandParts.length || !['html', 'json', 'markdown'].includes(format) || !Number.isInteger(timeoutMs) || timeoutMs < 100) { console.error('mcpdoctor: provide a command after --, valid format, and timeout >= 100'); process.exitCode = 2; return; }
  try {
    const report = await inspectServer({ command: commandParts[0], args: commandParts.slice(1), cwd: path.resolve(cwd), timeoutMs, redact });
    const output = format === 'json' ? renderJson(report) : format === 'markdown' ? renderMarkdown(report) : renderHtml(report);
    const directory = out.includes('/') ? out.slice(0, out.lastIndexOf('/')) : '.';
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(out, `${output.trimEnd()}\n`, 'utf8');
    console.error(`mcpdoctor: wrote ${out} (${report.tools.length} tools, ${report.findings.length} findings)`);
    if (strict && report.findings.some((finding) => finding.severity !== 'info')) process.exitCode = 1;
  } catch (error) { console.error(`mcpdoctor: ${error.message}`); process.exitCode = 2; }
}

function printHelp() { console.log(`mcpdoctor 0.1.0\n\nSmoke-test an MCP stdio server and produce a portable safety report.\n\nUsage:\n  mcpdoctor inspect [options] -- <server-command> [args...]\n\nOptions:\n  --cwd <dir>           Server working directory (default: .)\n  --out <file>          Output file (default: mcpdoctor.html)\n  --format html|json|markdown\n  --timeout <ms>        Per-request timeout (default: 5000)\n  --strict              Exit 1 when warnings or errors are found\n  --no-redact           Keep token-shaped values (unsafe for sharing)\n\nExamples:\n  mcpdoctor inspect -- npx -y @modelcontextprotocol/server-filesystem /tmp\n  mcpdoctor inspect --format json --out report.json --strict -- node server.mjs\n`); }
