# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |
| `< 0.1.0` | No |

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Report vulnerabilities privately through GitHub Security Advisories (`Security` -> `Advisories` -> `Report a vulnerability` on this repository, maintained by Namu Shin). Include affected version(s), reproduction steps, and potential impact.

## Security Model

`aside-routines` is an unofficial, self-hosted personal Slack Socket Mode client for Aside Browser routines. It is intended strictly for your own machine, your own Aside installation, and your own Slack workspace, not for multi-user or hosted SaaS operation.

Default trust boundaries and hardening controls:

- **Fail-closed owner and workspace authorization**: `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_USER_TOKEN`, and `SLACK_OWNER_ID` (valid Slack user ID format) are required for `check` and `serve`. Startup and `check` verify via `auth.test` that `SLACK_USER_TOKEN` belongs to `SLACK_OWNER_ID` and matches `SLACK_BOT_TOKEN`'s workspace (`team_id`). Incoming `block_actions` and `app_home_opened` events check both `SLACK_OWNER_ID` and the verified `team.id`, rejecting unauthorized callers with zero Slack mutations, zero deliveries, and zero DB reads.
- **Channel-only scope and button integrity**: Both `post` and `serve` accept only Slack channel IDs (`C...`, `G...`) and reject DMs, group DMs (`channel.is_mpim === true` or `is_im === true`), and user IDs (`D...`, `U...`, `W...`). Button clicks are verified against `payload.message.blocks`, only the visible button label is delivered (no hidden `value` execution instructions), and Slack control syntax (`&`, `<`, `>`) is escaped in user-token thread replies so labels cannot inject `<!here>` or user/channel mentions.
- **Read-only local SQLite access and minimal child environment**: Aside's local `state.db` is opened strictly read-only (`{ readOnly: true }` + `PRAGMA query_only = ON` on `node:sqlite` for Node.js 22.13+, or async `sqlite3 -readonly -json` with `PRAGMA query_only = ON` on fallback). The external `sqlite3` CLI child process receives only a strict minimal allowlist environment (`PATH`, `HOME`, `USERPROFILE`, `SystemRoot`, `TMPDIR`, `TEMP`, `TMP`, `LC_ALL`, `LANG`) with zero `SLACK_*` tokens.
- **Minimal DB reads and strict prompt/credential non-disclosure**: SQL queries never select the routine `prompt` column or channel connection credential columns (`config_json`). Home list queries omit `session_config`, run history queries omit session `title`, and detail views extract only model ID, provider, and reasoning effort.
- **No filesystem path, label, or token leakage**: Slack UI error blocks and collapsed card statuses use fixed safe messages (`en` / `ko` for human UI; fixed English for machine-facing thread replies) without exposing local filesystem paths or raw error text. Tokens are format-validated before HTTP requests and scrubbed from CLI stderr (including unknown-command/flag errors) and logs. Default receiver logs omit raw button label text and personal identifiers, and click-store/pending errors return sanitized error codes without filesystem paths.
- **Minimal Slack scopes and no shell hooks**: Connects outbound over Slack Socket Mode with zero public HTTP endpoint and zero external shell hook execution (`ON_ACTION_CMD` is not supported). The default manifest (`apps/routines.yaml`) requests only bot `chat:write`, user `chat:write` (strictly for posting owner button replies into threads; stored locally and revocable anytime in Slack app settings), and `app_home_opened`, with no `channels:history`, `im:history`, `message.im`, `commands`, `assistant:write`, or `reactions:*`.
- **Click-store locking, idempotency, and recovery**: Click-store reads and writes on `clicks.json` (not the full network call) are guarded by an exclusive lock file (`clicks.lock`) with a per-lock ownership nonce verified before release and owner-PID liveness checks before stale-lock cleanup. State directories and files use `0700` / `0600` permissions on POSIX systems (Windows relies on OS ACLs rather than POSIX mode bits). Empty existing or unreadable `clicks.json` files fail closed rather than resetting deduplication history. Potentially partial Slack errors (`internal_error`, `fatal_error`, `service_unavailable`, HTTP 5xx, or post-send network drops) are classified as `uncertain` and never auto-retried; once a card is collapsed, recovery label text is pruned while the permanent dedup tombstone remains. Failed or uncertain deliveries are appended to a local `0600` audit ledger (`pending.jsonl`) containing only status, channel, timestamp, and reason metadata (never button labels or message bodies) and are never auto-replayed on restart so process restarts cannot trigger duplicate side effects. JS extensions (`onSelection`, `homeBlocks`, `resolveChannel`, `resolveName`) run inside trusted local launcher code; `onSelection` receives a frozen snapshot and is not re-invoked on card-repair clicks.
