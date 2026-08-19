# mcpdoctor

![local-first](https://img.shields.io/badge/local--first-no_upload-111827?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)

Smoke-test an [MCP](https://modelcontextprotocol.io/) stdio server and get a report you can actually review before handing the server to an agent.

![mcpdoctor flow](demo.svg)

`mcpdoctor` performs the JSON-RPC handshake, asks for tools/resources/prompts, flags missing descriptions and suspicious side-effect capabilities, redacts token-shaped values, and emits self-contained HTML, JSON, or Markdown. It is zero-dependency and never uploads the server output.

## Install

```bash
npx --yes github:jovial-liu/mcpdoctor#v1 --help
```

## Quick start

```bash
mcpdoctor inspect -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

Open `mcpdoctor.html` to review:

- whether `initialize` succeeded and which protocol version was negotiated;
- the tools, resources, and prompts exposed by the server;
- duplicate names, weak input schemas, missing descriptions, and names/descriptions that suggest side effects such as shell, write, delete, or execute;
- server stderr and the exact launch command, with token-shaped values redacted.

Use JSON or strict mode in CI:

```bash
mcpdoctor inspect --format json --out mcp-report.json --strict -- node ./server.mjs
```

`--strict` exits with status 1 when warnings or errors are found, making the report a lightweight contract check for an MCP catalog.

## Library API

```js
import { inspectServer, renderMarkdown } from 'mcpdoctor';

const report = await inspectServer({
  command: 'node',
  args: ['./server.mjs'],
  timeoutMs: 5000
});
console.log(renderMarkdown(report));
```

## Safety model

`mcpdoctor` only starts the command you give it and speaks MCP over stdin/stdout. It does not invoke a shell, call tools on your behalf, or infer that a name is proof of malicious behavior. Findings are review prompts, not verdicts. Run servers with the permissions and working directory you intend to grant them.

## Development

```bash
npm test
npm run lint
```

MIT licensed. Contributions for more protocol checks and renderers are welcome.
