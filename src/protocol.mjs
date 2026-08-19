import { spawn } from 'node:child_process';
import { redactText } from './redact.mjs';
import { analyzeTools, severityCounts } from './analyze.mjs';

function safe(value, redact) { return redact ? redactText(value) : { text: String(value ?? ''), count: 0 }; }

export async function inspectServer({ command, args = [], cwd = process.cwd(), timeoutMs = 5000, redact = true } = {}) {
  if (!command) throw new Error('a command is required');
  const started = Date.now(); const child = spawn(command, args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = ''; let stderr = ''; let spawnError = ''; let redactions = 0; const pending = new Map(); let nextId = 1;
  const responseHandler = (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n'); buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let message; try { message = JSON.parse(line); } catch { continue; }
      if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id).resolve(message); pending.delete(message.id); }
    }
  };
  child.stdout.on('data', responseHandler); child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', (error) => { spawnError = error.message; });
  const request = (method, params = {}) => new Promise((resolve) => {
    const id = nextId++; const timer = setTimeout(() => { pending.delete(id); resolve({ error: { code: -1, message: `Timed out after ${timeoutMs} ms: ${method}` } }); }, timeoutMs);
    pending.set(id, { resolve: (message) => { clearTimeout(timer); resolve(message); } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const notify = (method, params = {}) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  let initialize = {}; let toolsResult = {}; let resourcesResult = {}; let promptsResult = {};
  try {
    initialize = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcpdoctor', version: '0.1.0' } });
    notify('notifications/initialized');
    [toolsResult, resourcesResult, promptsResult] = await Promise.all([request('tools/list'), request('resources/list'), request('prompts/list')]);
  } finally {
    child.kill('SIGTERM');
  }
  const tools = toolsResult.result?.tools || []; const findings = analyzeTools(tools);
  const fields = [
    ['command', [command, ...args].join(' ')], ['stderr', stderr], ['serverName', initialize.result?.serverInfo?.name || ''], ['serverVersion', initialize.result?.serverInfo?.version || '']
  ];
  const safeFields = {}; for (const [key, value] of fields) { const result = safe(value, redact); safeFields[key] = result.text; redactions += result.count; }
  const safeJson = (value) => { const result = safe(JSON.stringify(value ?? {}), redact); redactions += result.count; try { return JSON.parse(result.text); } catch { return {}; } };
  const safeTools = safeJson(tools); const safeResources = safeJson(resourcesResult.result?.resources || []); const safePrompts = safeJson(promptsResult.result?.prompts || []); const safeCapabilities = safeJson(initialize.result?.capabilities || {});
  if (spawnError) findings.push({ severity: 'error', code: 'spawn-failed', tool: '', message: spawnError });
  if (initialize.error) findings.push({ severity: 'error', code: 'initialize-failed', tool: '', message: initialize.error.message || 'Server rejected initialize.' });
  return {
    schema: 'mcpdoctor/v1', generatedAt: new Date().toISOString(), durationMs: Date.now() - started,
    ...safeFields, protocolVersion: initialize.result?.protocolVersion || '',
    tools: safeTools, resources: safeResources, prompts: safePrompts, findings, capabilities: safeCapabilities, counts: severityCounts(findings), redactions
  };
}
