# Changelog

## 0.2.1

- Document the `mcpdoctor` → `mcpstub` workflow for deterministic MCP client fixtures.

## 0.2.0

- Add automatic `2026-07-28` discovery with legacy initialize fallback.
- Respect declared capabilities and follow opaque list pagination cursors.
- Report request errors, timeouts, invalid stdout, tool-name/schema risks, and annotation conflicts.
- Add a 0–100 health score plus SARIF output for CI.
- Add report snapshot diffing with breaking-drift and any-drift CI gates.
- Validate required modern result discriminators and cache metadata.

## 0.1.0

- Initial zero-dependency MCP stdio handshake and tool-safety report.
