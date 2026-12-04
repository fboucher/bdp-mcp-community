# ADR 0004: Read-only and destructive-operation controls

Status: Accepted

## Context

MCP clients may invoke tools against live BDP data. Tool annotations help clients communicate risk, but they are not an enforcement mechanism.

## Decision

Annotate every tool with MCP `readOnlyHint` and `destructiveHint`. Writes are off by default. `MCP_READ_ONLY` defaults to `true`; while it is true, write tools are not registered, so they are neither listed nor callable. Destructive operations, such as dataset deletion, additionally require `MCP_ALLOW_DESTRUCTIVE=true` (default `false`), and that flag has no effect while `MCP_READ_ONLY` is true. Every tool is registered through `registerSafeTool`, which applies these rules from the tool's annotations and rejects a tool annotated as both read-only and destructive.

The general `bdp_graphql_query` tool parses GraphQL documents and rejects mutations, including documents with multiple operations. Writes are available only through annotated write tools subject to the same controls. Currently the non-destructive ones are `bdp_create_dataset`, `bdp_update_dataset`, `bdp_update_point` and `bdp_update_measurement_value`, and the one destructive tool is `bdp_delete_dataset`. Default to the non-production environment; using production requires an explicit `BDP_BASE_URL`.

## Consequences

Read-only and destructive controls must be enforced server-side and tested independently; annotations alone cannot prevent writes. The service identity's BDP permissions remain an additional boundary. The controls are implemented in `registerSafeTool` and covered by tests, including a test that every registered tool declares both hints. Status as of the write tools above: implemented.
