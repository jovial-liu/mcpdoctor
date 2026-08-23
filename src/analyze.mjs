const DANGEROUS = /(?:^|[_\s:-])(delete|remove|destroy|write|execute|shell|command|run|install|move|rename|upload)(?:$|[_\s:-])/i;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

function schemaSignals(value, depth = 0, signals = { externalRefs: 0, maxDepth: 0 }) {
  if (!value || typeof value !== 'object') return signals;
  signals.maxDepth = Math.max(signals.maxDepth, depth);
  if (typeof value.$ref === 'string' && /^(?:https?|file):/i.test(value.$ref)) signals.externalRefs += 1;
  if (depth >= 40) return signals;
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) child.forEach((item) => schemaSignals(item, depth + 1, signals));
    else schemaSignals(child, depth + 1, signals);
  }
  return signals;
}

export function analyzeTools(tools = []) {
  const findings = []; const seen = new Set();
  for (const tool of tools) {
    const name = String(tool?.name || 'unnamed-tool');
    if (seen.has(name)) findings.push({ severity: 'error', code: 'duplicate-tool-name', tool: name, message: `Tool name is duplicated: ${name}` });
    seen.add(name);
    if (!TOOL_NAME.test(name)) findings.push({ severity: 'warning', code: 'invalid-tool-name', tool: name, message: 'Tool name should be 1–128 ASCII letters, digits, underscores, hyphens, or dots.' });
    if (!tool?.description) findings.push({ severity: 'warning', code: 'missing-description', tool: name, message: 'Tool has no description; an agent cannot inspect its intended side effects.' });
    const sideEffect = DANGEROUS.test(`${name} ${tool?.description || ''}`);
    if (sideEffect) findings.push({ severity: 'warning', code: 'side-effect-capability', tool: name, message: 'Name or description suggests a side effect; review confirmation and scope controls.' });
    if (sideEffect && !tool?.annotations) findings.push({ severity: 'info', code: 'missing-tool-annotations', tool: name, message: 'Side-effecting tool has no behavior annotations; clients have fewer hints for confirmation UX.' });
    if (sideEffect && tool?.annotations?.readOnlyHint === true) findings.push({ severity: 'warning', code: 'annotation-conflict', tool: name, message: 'Tool appears side-effecting but declares readOnlyHint=true; annotations are untrusted and should be reviewed.' });
    if (!tool?.inputSchema || tool.inputSchema.type !== 'object') findings.push({ severity: 'warning', code: 'weak-input-schema', tool: name, message: 'Tool inputSchema is missing or is not an object schema.' });
    const schema = schemaSignals(tool?.inputSchema);
    if (schema.externalRefs) findings.push({ severity: 'warning', code: 'external-schema-ref', tool: name, message: 'Tool schema contains an external $ref; clients should not auto-dereference remote schemas.' });
    if (schema.maxDepth > 24) findings.push({ severity: 'warning', code: 'deep-input-schema', tool: name, message: `Tool schema depth is ${schema.maxDepth}; bound validation depth and time before use.` });
  }
  if (!tools.length) findings.push({ severity: 'info', code: 'no-tools', tool: '', message: 'Server returned no tools.' });
  return findings;
}

export function severityCounts(findings = []) { return findings.reduce((counts, item) => { counts[item.severity] = (counts[item.severity] || 0) + 1; return counts; }, {}); }

export function healthScore(findings = []) {
  const penalties = { error: 40, warning: 8, info: 2 };
  const score = Math.max(0, findings.reduce((value, item) => value - (penalties[item.severity] || 0), 100));
  return { score, status: score >= 90 ? 'healthy' : score >= 65 ? 'review' : 'critical' };
}
