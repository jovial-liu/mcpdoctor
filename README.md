# mcpdoctor

![local-first](https://img.shields.io/badge/local--first-no_upload-111827?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)

Negotiate, inventory, and audit an [MCP](https://modelcontextprotocol.io/) stdio server before handing it to an agent.

![mcpdoctor flow](demo.svg)

`mcpdoctor` probes the modern `2026-07-28` era, falls back to the legacy initialize handshake when needed, follows list pagination, and only requests capabilities the server declares. It then audits tool contracts and emits self-contained HTML, JSON, Markdown, or SARIF. It is zero-dependency and never uploads server output.

## Install

```bash
npx --yes github:jovial-liu/mcpdoctor#v1 --help
```

## Quick start

```bash
mcpdoctor inspect -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

Open `mcpdoctor.html` to review:

- whether modern discovery or legacy initialization was selected;
- the negotiated version, request-level success/timeout state, and a 0–100 health score;
- required modern `resultType`, `ttlMs`, and `cacheScope` response metadata;
- the tools, resources, and prompts exposed by the server;
- duplicate/invalid names, weak or deeply nested schemas, external `$ref` values, annotation conflicts, missing descriptions, and side-effect signals;
- server stderr and the exact launch command, with token-shaped values redacted.

Use SARIF and strict mode in CI:

```bash
mcpdoctor inspect --format sarif --out mcpdoctor.sarif --strict -- node ./server.mjs
```

`--strict` exits with status 1 when warnings or errors are found, making the report a lightweight contract check for an MCP catalog.

Save JSON reports and gate contract drift between releases:

```bash
mcpdoctor inspect --format json --out baseline.json -- node ./server-v1.mjs
mcpdoctor inspect --format json --out current.json -- node ./server-v2.mjs
mcpdoctor diff baseline.json current.json --format markdown --out drift.md --strict
```

The diff detects removed/added tools, input and output schema changes, description or annotation changes, capability changes, protocol-era migration, and health-score movement. `--strict` fails only on breaking drift; use `--fail-on any` to freeze the full contract.

Turn a reviewed report into a deterministic local server for client and gateway tests:

```bash
npx --yes github:jovial-liu/mcpstub#v1 from baseline.json --out fixtures/server.json
npx --yes github:jovial-liu/mcpstub#v1 serve fixtures/server.json
```

[`mcpstub`](https://github.com/jovial-liu/mcpstub) preserves the advertised contract and generates placeholder results; it does not capture or replay production tool output.

Pin an era when testing migration behavior:

```bash
mcpdoctor inspect --era modern -- node ./server.mjs
mcpdoctor inspect --era legacy --protocol 2025-11-25 -- node ./server.mjs
```

## Protocol support

The default `--era auto` follows the official migration model:

1. send `server/discover` with per-request metadata for `2026-07-28`;
2. if discovery is unsupported, use the legacy `initialize` / `notifications/initialized` flow;
3. request `tools/list`, `resources/list`, `resources/templates/list`, and `prompts/list` only when their capabilities are declared;
4. follow opaque pagination cursors up to `--max-pages` (default 10).

For modern servers, every discovery and list response is also checked for the required result discriminator and cache metadata introduced by the 2026-07-28 schema.

See the official [2026-07-28 release](https://blog.modelcontextprotocol.io/posts/2026-07-28/), [legacy lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle), and [stdio transport rules](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).

## Library API

```js
import { inspectServer, renderMarkdown } from 'mcpdoctor';

const report = await inspectServer({
  command: 'node',
  args: ['./server.mjs'],
  timeoutMs: 5000,
  era: 'auto',
  maxPages: 10
});
console.log(renderMarkdown(report));
```

## Safety model

`mcpdoctor` only starts the command you give it and speaks MCP over stdin/stdout. It never calls an advertised tool. It does not invoke a shell or infer that a name is proof of malicious behavior. Tool annotations are treated as untrusted hints. Findings and the health score are review prompts, not verdicts. Run servers with the permissions and working directory you intend to grant them.

## Development

```bash
npm test
npm run lint
```

MIT licensed. Contributions for more protocol checks and renderers are welcome.
