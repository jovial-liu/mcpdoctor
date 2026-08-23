function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}

function same(left, right) { return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right)); }
function byName(items = []) { return new Map(items.map((item) => [item.name, item])); }

export function compareReports(before, after) {
  if (!before || !after) throw new Error('two reports are required');
  const changes = []; const beforeTools = byName(before.tools); const afterTools = byName(after.tools);
  for (const [name] of beforeTools) if (!afterTools.has(name)) changes.push({ severity: 'breaking', code: 'tool-removed', subject: name, message: `Tool removed: ${name}` });
  for (const [name] of afterTools) if (!beforeTools.has(name)) changes.push({ severity: 'additive', code: 'tool-added', subject: name, message: `Tool added: ${name}` });
  for (const [name, previous] of beforeTools) {
    const current = afterTools.get(name); if (!current) continue;
    if (!same(previous.inputSchema, current.inputSchema)) changes.push({ severity: 'breaking', code: 'input-schema-changed', subject: name, message: `Input schema changed: ${name}` });
    if (!same(previous.outputSchema, current.outputSchema)) changes.push({ severity: 'review', code: 'output-schema-changed', subject: name, message: `Output schema changed: ${name}` });
    if (previous.description !== current.description) changes.push({ severity: 'review', code: 'description-changed', subject: name, message: `Description changed: ${name}` });
    if (!same(previous.annotations, current.annotations)) changes.push({ severity: 'review', code: 'annotations-changed', subject: name, message: `Annotations changed: ${name}` });
  }
  const beforeCapabilities = new Set(Object.keys(before.capabilities || {})); const afterCapabilities = new Set(Object.keys(after.capabilities || {}));
  for (const capability of beforeCapabilities) if (!afterCapabilities.has(capability)) changes.push({ severity: 'breaking', code: 'capability-removed', subject: capability, message: `Capability removed: ${capability}` });
  for (const capability of afterCapabilities) if (!beforeCapabilities.has(capability)) changes.push({ severity: 'additive', code: 'capability-added', subject: capability, message: `Capability added: ${capability}` });
  if (before.era !== after.era || before.protocolVersion !== after.protocolVersion) changes.push({ severity: 'review', code: 'protocol-changed', subject: 'protocol', message: `Protocol changed from ${before.era || 'unknown'} ${before.protocolVersion || ''} to ${after.era || 'unknown'} ${after.protocolVersion || ''}.` });
  const counts = changes.reduce((result, item) => { result[item.severity] = (result[item.severity] || 0) + 1; return result; }, {});
  return {
    schema: 'mcpdoctor/diff-v1', generatedAt: new Date().toISOString(),
    before: { server: before.serverName || '', version: before.serverVersion || '', protocol: before.protocolVersion || '', health: before.health?.score ?? null, tools: before.tools?.length || 0 },
    after: { server: after.serverName || '', version: after.serverVersion || '', protocol: after.protocolVersion || '', health: after.health?.score ?? null, tools: after.tools?.length || 0 },
    summary: { changed: changes.length > 0, breaking: changes.some((item) => item.severity === 'breaking'), counts, healthDelta: before.health?.score == null || after.health?.score == null ? null : after.health.score - before.health.score },
    changes
  };
}
