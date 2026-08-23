#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { compareReports } from '../src/diff.mjs';
import { inspectServer } from '../src/protocol.mjs';
import { renderDiffHtml, renderDiffMarkdown, renderHtml, renderJson, renderMarkdown, renderSarif } from '../src/render.mjs';

const args = process.argv.slice(2);
if (args[0] === '--version' || args[0] === '-v') { console.log('0.2.0'); process.exit(0); }
if (['--help', '-h', 'help'].includes(args[0])) { printHelp(); process.exit(0); }
const mode = args.shift();
if (mode === 'inspect') await inspect(args);
else if (mode === 'diff') await diffReports(args);
else { console.error('mcpdoctor: use `inspect` or `diff` (try --help)'); process.exitCode = 2; }

async function inspect(values) {
  const separator = values.indexOf('--'); const options = separator === -1 ? values : values.slice(0, separator); const commandParts = separator === -1 ? [] : values.slice(separator + 1);
  let cwd = process.cwd(); let out = ''; let format = 'html'; let timeoutMs = 5000; let redact = true; let strict = false; let era = 'auto'; let legacyVersion = '2025-11-25'; let maxPages = 10;
  for (let index = 0; index < options.length; index += 1) {
    const arg = options[index];
    if (arg === '--cwd') cwd = options[++index] ?? '';
    else if (arg === '--out') out = options[++index] ?? '';
    else if (arg === '--format') format = options[++index] ?? '';
    else if (arg === '--timeout') timeoutMs = Number(options[++index]);
    else if (arg === '--era') era = options[++index] ?? '';
    else if (arg === '--protocol') legacyVersion = options[++index] ?? '';
    else if (arg === '--max-pages') maxPages = Number(options[++index]);
    else if (arg === '--no-redact') redact = false;
    else if (arg === '--strict') strict = true;
    else { console.error(`mcpdoctor: unknown option ${arg}`); process.exitCode = 2; return; }
  }
  if (!commandParts.length || !['html', 'json', 'markdown', 'sarif'].includes(format) || !['auto', 'modern', 'legacy'].includes(era) || !Number.isInteger(timeoutMs) || timeoutMs < 100 || !Number.isInteger(maxPages) || maxPages < 1) { console.error('mcpdoctor: provide a command after -- and valid format, era, timeout, and page limit'); process.exitCode = 2; return; }
  if (!out) out = `mcpdoctor.${format === 'markdown' ? 'md' : format}`;
  try {
    const report = await inspectServer({ command: commandParts[0], args: commandParts.slice(1), cwd: path.resolve(cwd), timeoutMs, redact, era, legacyVersion, maxPages });
    const output = format === 'json' ? renderJson(report) : format === 'markdown' ? renderMarkdown(report) : format === 'sarif' ? renderSarif(report) : renderHtml(report);
    const directory = out.includes('/') ? out.slice(0, out.lastIndexOf('/')) : '.';
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(out, `${output.trimEnd()}\n`, 'utf8');
    console.error(`mcpdoctor: wrote ${out} (${report.tools.length} tools, ${report.findings.length} findings)`);
    if (strict && report.findings.some((finding) => finding.severity !== 'info')) process.exitCode = 1;
  } catch (error) { console.error(`mcpdoctor: ${error.message}`); process.exitCode = 2; }
}

async function diffReports(values) {
  const beforeFile = values.shift(); const afterFile = values.shift(); let out = ''; let format = 'html'; let failOn = 'none';
  for (let index = 0; index < values.length; index += 1) {
    const arg = values[index];
    if (arg === '--out') out = values[++index] ?? '';
    else if (arg === '--format') format = values[++index] ?? '';
    else if (arg === '--fail-on') failOn = values[++index] ?? '';
    else if (arg === '--strict') failOn = 'breaking';
    else { console.error(`mcpdoctor: unknown diff option ${arg}`); process.exitCode = 2; return; }
  }
  if (!beforeFile || !afterFile || !['html', 'json', 'markdown'].includes(format) || !['none', 'any', 'breaking'].includes(failOn)) { console.error('mcpdoctor: diff needs two reports and valid format/fail-on values'); process.exitCode = 2; return; }
  if (!out) out = `mcpdoctor-diff.${format === 'markdown' ? 'md' : format}`;
  try {
    const before = JSON.parse(await fs.readFile(beforeFile, 'utf8')); const after = JSON.parse(await fs.readFile(afterFile, 'utf8'));
    const diff = compareReports(before, after); const output = format === 'json' ? renderJson(diff) : format === 'markdown' ? renderDiffMarkdown(diff) : renderDiffHtml(diff);
    const directory = out.includes('/') ? out.slice(0, out.lastIndexOf('/')) : '.';
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(out, `${output.trimEnd()}\n`, 'utf8');
    console.error(`mcpdoctor: wrote ${out} (${diff.changes.length} changes, ${diff.summary.breaking ? 'breaking' : 'non-breaking'})`);
    if ((failOn === 'any' && diff.summary.changed) || (failOn === 'breaking' && diff.summary.breaking)) process.exitCode = 1;
  } catch (error) { console.error(`mcpdoctor: ${error.message}`); process.exitCode = 2; }
}

function printHelp() { console.log(`mcpdoctor 0.2.0\n\nNegotiate, inventory, and audit an MCP stdio server.\n\nUsage:\n  mcpdoctor inspect [options] -- <server-command> [args...]\n  mcpdoctor diff <before.json> <after.json> [options]\n\nInspect options:\n  --cwd <dir>           Server working directory (default: .)\n  --out <file>          Output file (default follows format)\n  --format html|json|markdown|sarif\n  --era auto|modern|legacy\n  --protocol <version>  Legacy initialize version (default: 2025-11-25)\n  --timeout <ms>        Per-request timeout (default: 5000)\n  --max-pages <n>       Per-capability pagination limit (default: 10)\n  --strict              Exit 1 when warnings or errors are found\n  --no-redact           Keep token-shaped values (unsafe for sharing)\n\nDiff options:\n  --format html|json|markdown\n  --out <file>\n  --fail-on none|any|breaking\n  --strict              Alias for --fail-on breaking\n\nExamples:\n  mcpdoctor inspect -- npx -y @modelcontextprotocol/server-filesystem /tmp\n  mcpdoctor inspect --era modern --format sarif --out report.sarif --strict -- node server.mjs\n  mcpdoctor diff baseline.json current.json --format markdown --strict\n`); }
