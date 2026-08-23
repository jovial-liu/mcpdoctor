import { spawn } from 'node:child_process';
import { redactText } from './redact.mjs';
import { analyzeTools, healthScore, severityCounts } from './analyze.mjs';

export const MODERN_PROTOCOL = '2026-07-28';
export const LEGACY_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CLIENT_INFO = { name: 'mcpdoctor', version: '0.2.1' };

function safe(value, redact) { return redact ? redactText(value) : { text: String(value ?? ''), count: 0 }; }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function createSession({ command, args, cwd, timeoutMs }) {
  const child = spawn(command, args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = ''; let stderr = ''; let spawnError = ''; let closed = false; let nextId = 1;
  const invalidStdout = []; const pending = new Map();
  const closedPromise = new Promise((resolve) => child.once('close', (code, signal) => { closed = true; for (const item of pending.values()) item.resolve({ error: { code: -32099, message: `Server exited before responding (${code ?? signal ?? 'unknown'}).` } }); pending.clear(); resolve({ code, signal }); }));

  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n'); buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); }
      catch { invalidStdout.push(line.slice(0, 300)); continue; }
      if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id).resolve(message); pending.delete(message.id); }
    }
  });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  child.once('error', (error) => { spawnError = error.message; });

  const notify = (method, params = {}) => {
    if (closed || child.stdin.destroyed) return;
    try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`); } catch { /* close race */ }
  };
  const request = (method, params = {}) => new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      notify('notifications/cancelled', { requestId: id, reason: `mcpdoctor timeout after ${timeoutMs} ms` });
      resolve({ error: { code: -32098, message: `Timed out after ${timeoutMs} ms: ${method}` }, timedOut: true });
    }, timeoutMs);
    pending.set(id, { resolve: (message) => { clearTimeout(timer); resolve(message); } });
    if (closed || spawnError || child.stdin.destroyed) {
      clearTimeout(timer); pending.delete(id); resolve({ error: { code: -32099, message: spawnError || 'Server process is not writable.' } }); return;
    }
    try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }
    catch (error) { clearTimeout(timer); pending.delete(id); resolve({ error: { code: -32099, message: error.message } }); }
  });
  const shutdown = async () => {
    if (!closed && !child.stdin.destroyed) child.stdin.end();
    await Promise.race([closedPromise, delay(200)]);
    if (!closed) child.kill('SIGTERM');
    await Promise.race([closedPromise, delay(300)]);
    if (!closed) child.kill('SIGKILL');
    await Promise.race([closedPromise, delay(100)]);
  };
  return { request, notify, shutdown, diagnostics: () => ({ stderr, invalidStdout, spawnError }) };
}

function modernMeta() {
  return {
    'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL,
    'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
    'io.modelcontextprotocol/clientCapabilities': {}
  };
}

async function listPages(session, method, key, requestMeta, maxPages) {
  const items = []; const findings = []; let cursor; let pages = 0;
  do {
    const params = {};
    if (cursor) params.cursor = cursor;
    if (requestMeta) params._meta = requestMeta;
    const response = await session.request(method, params); pages += 1;
    if (response.error) return { items, pages, findings, error: response.error, timedOut: Boolean(response.timedOut) };
    if (requestMeta) {
      findings.push(...validateModernResult(method, response.result));
      if (response.result?.resultType && response.result.resultType !== 'complete') {
        return { items, pages, findings, error: { code: -32603, message: `${method} returned unsupported resultType=${response.result.resultType}.` } };
      }
    }
    const page = response.result?.[key];
    if (!Array.isArray(page)) return { items, pages, findings, error: { code: -32603, message: `${method} returned no ${key} array.` } };
    items.push(...page); cursor = response.result?.nextCursor;
  } while (cursor && pages < maxPages);
  return { items, pages, truncated: Boolean(cursor), findings };
}

function validateModernResult(method, result) {
  const findings = [];
  if (!result || typeof result !== 'object') return [{ severity: 'error', code: 'invalid-modern-result', tool: '', method, message: `${method} returned no result object.` }];
  if (!Object.prototype.hasOwnProperty.call(result, 'resultType')) findings.push({ severity: 'warning', code: 'missing-result-type', tool: '', method, message: `${method} omitted required 2026-07-28 resultType metadata.` });
  else if (!['complete', 'input_required'].includes(result.resultType)) findings.push({ severity: 'error', code: 'invalid-result-type', tool: '', method, message: `${method} returned unknown resultType=${String(result.resultType)}.` });
  const missingCache = [];
  if (!Object.prototype.hasOwnProperty.call(result, 'ttlMs')) missingCache.push('ttlMs');
  if (!Object.prototype.hasOwnProperty.call(result, 'cacheScope')) missingCache.push('cacheScope');
  if (missingCache.length) findings.push({ severity: 'warning', code: 'missing-cache-metadata', tool: '', method, message: `${method} omitted required cache metadata: ${missingCache.join(', ')}.` });
  if (result.ttlMs !== undefined && (!Number.isInteger(result.ttlMs) || result.ttlMs < 0)) findings.push({ severity: 'error', code: 'invalid-cache-ttl', tool: '', method, message: `${method} returned invalid ttlMs; expected a non-negative integer.` });
  if (result.cacheScope !== undefined && !['public', 'private'].includes(result.cacheScope)) findings.push({ severity: 'error', code: 'invalid-cache-scope', tool: '', method, message: `${method} returned invalid cacheScope=${String(result.cacheScope)}.` });
  return findings;
}

async function gatherCapabilities(session, capabilities, requestMeta, maxPages) {
  const specifications = [
    ['tools', 'tools/list', 'tools'],
    ['resources', 'resources/list', 'resources'],
    ['resources', 'resources/templates/list', 'resourceTemplates'],
    ['prompts', 'prompts/list', 'prompts']
  ];
  const data = { tools: [], resources: [], resourceTemplates: [], prompts: [] }; const requests = {}; const findings = [];
  for (const [capability, method, key] of specifications) {
    if (!Object.prototype.hasOwnProperty.call(capabilities, capability)) { requests[method] = { state: 'skipped', reason: `${capability} capability not declared` }; continue; }
    const result = await listPages(session, method, key, requestMeta, maxPages);
    data[key] = result.items;
    findings.push(...result.findings);
    if (result.error) {
      requests[method] = { state: result.timedOut ? 'timeout' : 'error', pages: result.pages, error: result.error };
      findings.push({ severity: 'error', code: result.timedOut ? 'request-timeout' : 'request-failed', tool: '', method, message: `${method}: ${result.error.message || 'request failed'}` });
    } else {
      requests[method] = { state: result.truncated ? 'truncated' : 'ok', pages: result.pages, items: result.items.length };
      if (result.truncated) findings.push({ severity: 'warning', code: 'pagination-limit', tool: '', method, message: `${method} exceeded the ${maxPages}-page inspection limit.` });
    }
  }
  return { ...data, requests, findings };
}

async function inspectModern(options, keepSessionOnUnsupported = false) {
  const session = createSession(options); const discovery = await session.request('server/discover', { _meta: modernMeta() });
  if (discovery.error) { const diagnostics = session.diagnostics(); if (!keepSessionOnUnsupported) await session.shutdown(); return { supported: false, error: discovery.error, diagnostics, session: keepSessionOnUnsupported ? session : null }; }
  const supportedVersions = discovery.result?.supportedVersions || [MODERN_PROTOCOL];
  if (!supportedVersions.includes(MODERN_PROTOCOL)) { const diagnostics = session.diagnostics(); if (!keepSessionOnUnsupported) await session.shutdown(); return { supported: false, error: { code: -32022, message: `Server did not advertise ${MODERN_PROTOCOL}.`, data: { supported: supportedVersions } }, diagnostics, session: keepSessionOnUnsupported ? session : null }; }
  const capabilities = discovery.result?.capabilities || {};
  const gathered = await gatherCapabilities(session, capabilities, modernMeta(), options.maxPages);
  const findings = [...validateModernResult('server/discover', discovery.result), ...gathered.findings];
  const responseMeta = discovery.result?._meta || discovery._meta || {};
  const serverInfo = responseMeta['io.modelcontextprotocol/serverInfo'] || discovery.result?.serverInfo || {};
  const diagnostics = session.diagnostics(); await session.shutdown();
  return { supported: true, era: 'modern', protocolVersion: MODERN_PROTOCOL, supportedVersions, capabilities, serverInfo, instructions: discovery.result?.instructions || '', ...gathered, findings, diagnostics };
}

async function inspectLegacy(options, existingSession = null) {
  const session = existingSession || createSession(options);
  const initialize = await session.request('initialize', { protocolVersion: options.legacyVersion, capabilities: {}, clientInfo: CLIENT_INFO });
  if (initialize.error) { const diagnostics = session.diagnostics(); await session.shutdown(); return { supported: false, error: initialize.error, diagnostics }; }
  const negotiated = initialize.result?.protocolVersion || '';
  session.notify('notifications/initialized');
  const capabilities = initialize.result?.capabilities || {};
  const gathered = await gatherCapabilities(session, capabilities, null, options.maxPages);
  const diagnostics = session.diagnostics(); await session.shutdown();
  const findings = [...gathered.findings];
  if (!LEGACY_PROTOCOLS.includes(negotiated)) findings.push({ severity: 'error', code: 'unsupported-protocol-version', tool: '', message: `Server negotiated unsupported protocol version: ${negotiated || 'missing'}.` });
  return { supported: true, era: 'legacy', protocolVersion: negotiated, supportedVersions: [negotiated].filter(Boolean), capabilities, serverInfo: initialize.result?.serverInfo || {}, instructions: initialize.result?.instructions || '', ...gathered, findings, diagnostics };
}

export async function inspectServer({ command, args = [], cwd = process.cwd(), timeoutMs = 5000, redact = true, era = 'auto', legacyVersion = LEGACY_PROTOCOLS[0], maxPages = 10 } = {}) {
  if (!command) throw new Error('a command is required');
  if (!['auto', 'modern', 'legacy'].includes(era)) throw new Error('era must be auto, modern, or legacy');
  if (!LEGACY_PROTOCOLS.includes(legacyVersion)) throw new Error(`unsupported legacy protocol version: ${legacyVersion}`);
  const started = Date.now(); const options = { command, args, cwd, timeoutMs, legacyVersion, maxPages };
  const attempts = []; let result; let probeDiagnostics = null; let fallbackSession = null;
  if (era !== 'legacy') {
    const modern = await inspectModern(options, era === 'auto');
    attempts.push({ era: 'modern', state: modern.supported ? 'selected' : 'unsupported', error: modern.error || null });
    if (modern.supported) result = modern;
    else if (era === 'modern') result = modern;
    else { fallbackSession = modern.session; probeDiagnostics = fallbackSession ? null : modern.diagnostics; }
  }
  if (!result && era !== 'modern') {
    const legacy = await inspectLegacy(options, fallbackSession);
    attempts.push({ era: 'legacy', state: legacy.supported ? 'selected' : 'unsupported', error: legacy.error || null });
    result = legacy;
  }
  const findings = result.supported ? [...analyzeTools(result.tools), ...(result.findings || [])] : [{ severity: 'error', code: 'connection-failed', tool: '', message: result.error?.message || 'Could not negotiate an MCP protocol era.' }];
  const diagnostics = result.diagnostics || {}; const allInvalid = [...(probeDiagnostics?.invalidStdout || []), ...(diagnostics.invalidStdout || [])];
  if (allInvalid.length) findings.push({ severity: 'error', code: 'invalid-stdout', tool: '', message: `Server wrote ${allInvalid.length} non-JSON line(s) to stdout; stdio stdout must contain only MCP messages.` });
  if (diagnostics.spawnError) findings.push({ severity: 'error', code: 'spawn-failed', tool: '', message: diagnostics.spawnError });
  const fields = [
    ['command', [command, ...args].join(' ')], ['stderr', [probeDiagnostics?.stderr, diagnostics.stderr].filter(Boolean).join('\n')],
    ['serverName', result.serverInfo?.name || ''], ['serverVersion', result.serverInfo?.version || ''], ['instructions', result.instructions || '']
  ];
  let redactions = 0; const safeFields = {};
  for (const [key, value] of fields) { const sanitized = safe(value, redact); safeFields[key] = sanitized.text; redactions += sanitized.count; }
  const safeJson = (value, fallback) => { const sanitized = safe(JSON.stringify(value ?? fallback), redact); redactions += sanitized.count; try { return JSON.parse(sanitized.text); } catch { return fallback; } };
  const safeFindings = safeJson(findings, []); const health = healthScore(safeFindings);
  return {
    schema: 'mcpdoctor/v2', generatedAt: new Date().toISOString(), durationMs: Date.now() - started,
    era: result.era || 'unknown', protocolVersion: result.protocolVersion || '', supportedVersions: result.supportedVersions || [], negotiation: { requested: era, attempts },
    ...safeFields, capabilities: safeJson(result.capabilities, {}), requests: safeJson(result.requests, {}),
    tools: safeJson(result.tools, []), resources: safeJson(result.resources, []), resourceTemplates: safeJson(result.resourceTemplates, []), prompts: safeJson(result.prompts, []),
    findings: safeFindings, counts: severityCounts(safeFindings), health, invalidStdout: safeJson(allInvalid, []), redactions
  };
}
