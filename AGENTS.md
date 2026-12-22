# aside-routines

Unofficial, dependency-free Slack app for Aside Browser routines (Node.js >= 20, ESM, zero build step).

## Boundaries

- Keep runtime dependencies at zero, no build step, bare semver (`0.1.0`), and zero comments in all code and test files (`test/zero-comments.test.mjs`).
- Read `process.env` only at CLI and config entrypoints, never inside pure library modules (`test/no-env-in-lib.test.mjs`).
- Keep App Home strictly read-only against Aside's local SQLite database and never query, read, transmit, or log routine `prompt` contents.
- Collapse root choice buttons only on a valid first owner click; leave root messages and buttons unchanged on direct thread replies.
- Keep all code, fixtures, manifests, and docs free of personal paths, hostnames, Slack IDs, tokens, or secrets (`test/no-leaks.test.mjs`).
- Never push, publish, or switch live local daemons without explicit approval.

## Verification

```sh
npm test
```
