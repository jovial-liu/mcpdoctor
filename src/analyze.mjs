const DANGEROUS = /(?:^|[_\s:-])(delete|remove|destroy|write|execute|shell|command|run|install|move|rename|upload)(?:$|[_\s:-])/i;

export function analyzeTools(tools = []) {
  const findings = []; const seen = new Set();
  for (const tool of tools) {
    const name = String(tool?.name || 'unnamed-tool');
    if (seen.has(name)) findings.push({ severity: 'error', code: 'duplicate-tool-name', tool: name, message: `Tool name is duplicated: ${name}` });
    seen.add(name);
    if (!tool?.description) findings.push({ severity: 'warning', code: 'missing-description', tool: name, message: 'Tool has no description; an agent cannot inspect its intended side effects.' });
    if (DANGEROUS.test(`${name} ${tool?.description || ''}`)) findings.push({ severity: 'warning', code: 'side-effect-capability', tool: name, message: 'Name or description suggests a side effect; review confirmation and scope controls.' });
    if (!tool?.inputSchema || tool.inputSchema.type !== 'object') findings.push({ severity: 'warning', code: 'weak-input-schema', tool: name, message: 'Tool inputSchema is missing or is not an object schema.' });
  }
  if (!tools.length) findings.push({ severity: 'info', code: 'no-tools', tool: '', message: 'Server returned no tools.' });
  return findings;
}

export function severityCounts(findings = []) { return findings.reduce((counts, item) => { counts[item.severity] = (counts[item.severity] || 0) + 1; return counts; }, {}); }
