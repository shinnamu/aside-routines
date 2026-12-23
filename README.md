[한국어](README.ko.md)

# aside-routines

**aside-routines** is an unofficial Slack app for Aside Browser routines. It keeps scheduled reports concise inside the Slack channels you already use, lets you tap a button to reply in-thread, and exposes a read-only routine list in Slack App Home. Only reports a routine sends through `aside-routines post` become cards; it does not convert existing routine output automatically.

> **Original problem:** Scheduled routines dumped long walls of text into Slack. On a phone, I scrolled past the decision and typed the same reply by hand.
>
> **Redefined:** What should a routine card look like on a phone screen, and what should tapping a button do?
>
> **Result:** A short channel card whose buttons post one reply in your name into the same thread, then leave a timestamped record in place of the buttons so Aside's official Slack connection takes over.

```text
report    root <= 450 chars + 2-5 buttons  (details moved to ===THREAD===)
click     owner tap -> 1 user-token reply in same thread -> buttons collapse + timestamp
home      read-only 1:1 routine list from local state.db (zero prompt access)
```

This is an unofficial project, not an Aside product. It runs locally on macOS, Linux, and Windows (Node.js 20+; Node.js 22.13+ recommended for built-in `node:sqlite` without flags) with zero runtime dependencies, zero build step, and no cloud relay. Not yet tested on a real Windows machine.

## Surface

| Icon | Surface | Delivery | Scope | Manifest |
| :---: | --- | --- | --- | --- |
| <img src="https://a.slack-edge.com/80588/marketing/img/icons/icon_slack_hash_colored.png" width="24" height="24" align="top" alt="Slack" /> | **Slack** | Socket Mode (local, no public URL) | Channels (`C...`, `G...`, no DMs or group DMs) + read-only App Home | [apps/routines.yaml](./apps/routines.yaml) |

## Role Boundary With Aside

Aside ships native management surfaces (`Settings > Routines` for creating, editing, pausing, resuming, and running routines; `Agent Overview` for grouped scheduled runs). `aside-routines` does not replace them. It focuses on three narrow jobs inside Slack:

1. **Phone-sized channel reports**: 450-character root budget (no auto-splitting), first-line conclusion or question, details split into thread replies via `===THREAD===`, and 2 to 5 concise buttons.
2. **Owner-locked single-path button clicks**: Only `SLACK_OWNER_ID` in the verified workspace can trigger a click in supported channels. The first valid click posts 1 Slack thread reply via `SLACK_USER_TOKEN` into the same `thread_ts`, removes buttons and temporary mentions, and records the result.
3. **Read-only App Home**: Lists every active and paused routine from local `state.db` 1:1 with pagination (no 48-item truncation), details and run history modals, and zero access to routine prompts.

## Quick Start

Requires Node.js 20+ on the machine where Aside runs (Node.js 22.13+ uses built-in `node:sqlite` without flags, recommended on Windows; Node.js 20 to 22.12 falls back to external `sqlite3 -readonly -json`).

### Option A: Create the app and let Aside configure it

1. Create your personal Slack app from the pre-filled manifest:
   **[Create Slack App from pre-filled manifest](https://api.slack.com/apps?new_app=1&manifest_yaml=_metadata%3A%0A%20%20major_version%3A%202%0A%20%20minor_version%3A%201%0Adisplay_information%3A%0A%20%20name%3A%20aside-routines%0A%20%20description%3A%20Scheduled%20Aside%20routine%20reports%20in%20channels%20and%20a%20read-only%20App%20Home%20list.%0A%20%20long_description%3A%20aside-routines%20posts%20concise%20scheduled%20reports%20from%20Aside%20Browser%20into%20your%20Slack%20channels%2C%20collapses%20owner%20button%20clicks%20into%20a%20timestamped%20record%2C%20and%20displays%20a%20read-only%20routine%20list%20in%20App%20Home%20over%20Socket%20Mode.%0A%20%20background_color%3A%20%22%23090B0C%22%0Afeatures%3A%0A%20%20app_home%3A%0A%20%20%20%20home_tab_enabled%3A%20true%0A%20%20%20%20messages_tab_enabled%3A%20false%0A%20%20%20%20messages_tab_read_only_enabled%3A%20true%0A%20%20bot_user%3A%0A%20%20%20%20display_name%3A%20Routines%0A%20%20%20%20always_online%3A%20true%0Aoauth_config%3A%0A%20%20scopes%3A%0A%20%20%20%20bot%3A%0A%20%20%20%20%20%20-%20chat%3Awrite%0A%20%20%20%20user%3A%0A%20%20%20%20%20%20-%20chat%3Awrite%0Asettings%3A%0A%20%20event_subscriptions%3A%0A%20%20%20%20bot_events%3A%0A%20%20%20%20%20%20-%20app_home_opened%0A%20%20interactivity%3A%0A%20%20%20%20is_enabled%3A%20true%0A%20%20org_deploy_enabled%3A%20false%0A%20%20socket_mode_enabled%3A%20true%0A%20%20token_rotation_enabled%3A%20false%0A)**
2. Generate an App-Level Token (`xapp-...` with `connections:write`), install the app to your workspace for `SLACK_BOT_TOKEN` (`xoxb-...`) and `SLACK_USER_TOKEN` (`xoxp-...`), and invite both `@Routines` and Aside's Slack bot into your channels.
3. Paste this prompt into Aside:

```text
Install and set up https://github.com/shinnamu/aside-routines locally:
1. Clone the repo and create a local .env from .env.example (ask me for SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_USER_TOKEN, and SLACK_OWNER_ID, or store them in my OS keychain).
2. Run `node bin/aside-routines check` and fix any missing or mismatched settings.
3. Configure background auto-start for `node bin/aside-routines serve` on this OS (launchd on macOS, systemd user service on Linux, or Task Scheduler on Windows).
4. Update the routines I pick so they post their reports through `node bin/aside-routines post`.
5. Verify with a `--dry-run` report and show me how to test a live button click and uninstall cleanly.
```

<details>
<summary>Option B: Manual setup (macOS, Linux, Windows PowerShell)</summary>

```sh
git clone https://github.com/shinnamu/aside-routines.git
cd aside-routines
cp .env.example .env
```

To customize the app or bot display name in `apps/routines.yaml` before creating the app:

```sh
node bin/aside-routines manifest --name "my-routines" --display-name "Routines"
```

Upload `apps/routines.svg` as the app icon if desired. Permissions requested by the default manifest:

- `SLACK_APP_TOKEN` (`xapp-...`, `connections:write`): local Socket Mode connection.
- `SLACK_BOT_TOKEN` (`xoxb-...`, bot `chat:write`): posts routine reports, updates collapsed cards, and publishes App Home.
- `SLACK_USER_TOKEN` (`xoxp-...`, user `chat:write`): posts 1 thread reply in your own Slack name when you click a button so Aside's official Slack connection continues or opens the thread session. Because user `chat:write` can post as you in accessible channels, keep this token strictly local (keychain or private `.env`); you can revoke it anytime under **OAuth & Permissions** in Slack.
- `SLACK_OWNER_ID`: your Slack user ID (`U...` or `W...`). `check` and `serve` verify via `auth.test` that `SLACK_USER_TOKEN` belongs to `SLACK_OWNER_ID` and matches `SLACK_BOT_TOKEN`'s workspace.

Load `.env` and run `check` then `serve`:

macOS / Linux (`sh` / `bash` / `zsh`):

```sh
set -a
. ./.env
set +a
node bin/aside-routines check
node bin/aside-routines serve
```

Windows PowerShell:

```powershell
Get-Content .env | ForEach-Object {
  if ($_ -match '^\s*([^#=]+)=(.*)$') {
    [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), 'Process')
  }
}
node C:\path\to\aside-routines\bin\aside-routines check
node C:\path\to\aside-routines\bin\aside-routines serve
```

On Windows, configure Task Scheduler to run `node C:\path\to\aside-routines\bin\aside-routines serve` with your environment loaded. To uninstall, stop your background service, remove the cloned directory and `~/.local/state/aside-routines`, and delete or revoke the personal Slack app in Slack.

</details>

## How It Works

Every valid owner button click follows one consistent delivery path, whether the thread already has an Aside session, is brand-new, or already received a direct reply:

1. The receiver verifies the clicked button against `payload.message.blocks` and checks owner identity, workspace `team.id`, and channel type (rejecting DMs and group DMs).
2. It posts **1 Slack thread reply** via `SLACK_USER_TOKEN` to the same `channel` and `thread_ts` using a fixed English machine-facing line: `[button] Selected "<label>"` (preserving quotes and escaping only `&`, `<`, `>` so labels cannot inject `<!here>` or mentions).
3. It reads `channel_connections` and `channel_policies` from read-only `state.db` (falling back to `ASIDE_SLACK_BOT_ID`): when `group.requireMention` is not `false` and it finds Aside's bot ID, it prefixes `<@ASIDE_BOT_ID>`.
4. Aside's official Slack connection routes the thread reply into the existing or new session. The receiver removes the buttons and temporary mention and records one of three collapsed states (localized for human UI via `ASIDE_ROUTINES_LOCALE` while keeping thread replies in English):
   - **`posted`**: `Selected "<label>" · <local time>` (`ko`: `선택: "<label>" · <현지 시각>`)
   - **`not_sent`** (definite rejection such as `not_in_channel`, `invalid_auth`, `missing_scope`): `Selected "<label>" · <local time> · Not posted to thread` (`ko`: `선택: "<label>" · <현지 시각> · 스레드 게시 실패`)
   - **`uncertain`** (potentially partial Slack failure such as `internal_error`, `fatal_error`, HTTP 5xx, or post-send network drop; never auto-retried): `Selected "<label>" · <local time> · May not have posted, check thread` (`ko`: `선택: "<label>" · <현지 시각> · 스레드에서 게시 여부 확인`)

Replying directly in the thread leaves the root card's buttons untouched (zero reply-watching, zero `Replied` labels, and zero extra prompt injection). If you handled the question in a direct reply, do not click a button afterwards.

## Safety Defaults

- **Verified owner and workspace**: `check` and `serve` fail closed unless `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_USER_TOKEN`, and `SLACK_OWNER_ID` are valid and pass `auth.test` identity + workspace matching.
- **Channel-only scope and button integrity**: Rejects DMs, group DMs (`is_mpim`/`is_im`), and user IDs (`D...`, `U...`, `W...`). Executes only the verified visible button label (no hidden `value` payloads).
- **Read-only SQLite and minimal child env**: Opens `state.db` read-only (`{ readOnly: true }` + `PRAGMA query_only = ON`) and strips all `SLACK_*` tokens when spawning fallback `sqlite3`. Never queries routine `prompt`, `config_json`, list `session_config`, or run `title`.
- **No secret, path, or label leakage**: Scrubs tokens from CLI stderr and logs, omits button labels from default logs and `pending.jsonl` (append-only, never auto-replayed on restart), and prunes recovery labels from `clicks.json` after card collapse.

See [SECURITY.md](./SECURITY.md) for the full threat model and private vulnerability reporting.

## Layout

Ten flat single-word ESM modules under `src/`:

`blocks`, `cli`, `config`, `deliver`, `home`, `index`, `post`, `receiver`, `slack`, `store`.

## Reference

<details>
<summary>Posting reports and editorial format</summary>

Pipe a message into `post` or pass `--body` (`--dry-run` validates blocks and mobile height without requiring `SLACK_BOT_TOKEN`). Plain numbered lists stay text unless you pass `--buttons <spec>`, `--buttons auto`, or `--auto-buttons`. Use `--thread <ts>` to post directly into an existing thread (12,000-character reply budget instead of the 450-character root budget).

macOS / Linux:

```sh
printf 'Two units left in stock. Order 5 units today?\n\n1. Order 5 units\n2. Check at 14:32\n===THREAD===\nSupplier lead time is 2 days.' \
  | node bin/aside-routines post <CHANNEL_ID> --buttons auto --mention "Needs decision" --dry-run
```

Windows PowerShell:

```powershell
$body = "Two units left in stock. Order 5 units today?`n`n1. Order 5 units`n2. Check at 14:32`n===THREAD===`nSupplier lead time is 2 days."
$body | node C:\path\to\aside-routines\bin\aside-routines post <CHANNEL_ID> --buttons auto --dry-run
```

Explicit `--buttons` accepts comma-separated labels or a JSON array of strings/objects:

```sh
node bin/aside-routines post <CHANNEL_ID> --body "Archive expired drafts?" --buttons '[{"label":"Keep"},{"label":"Archive","style":"primary"},{"label":"Delete permanently","style":"danger"}]' --dry-run
```

Editorial guards enforced by `composePost` / `validatePost`:

- **Root budget**: 450 visible characters (rejects overflow instead of auto-splitting); `===THREAD===` splits details into thread replies (12,000 chars each). Markdown links outside code count by display text; links inside inline/fenced code count verbatim.
- **Button hygiene**: 2 to 5 buttons (2 to 3 recommended, 4 to 5 warn, >5 rejected); strips leading numbering (`1.`, `**1.**`) while preserving quantities, colons, and times (`5 units`, `Qty: 5 units`, `14:32`); rejects duplicate labels and conflicting semantic styles (`primary` for explicit confirmation, `danger` for explicit destructive actions; recommendations belong in prose).
- **No personal waiting chrome**: Rejects auto-injected trailing lines like `Waiting on owner.` while allowing normal prose like `Waiting on delivery.`.

</details>

<details>
<summary>Two-layer architecture and JS extensions</summary>

The CLI (`aside-routines serve`) always runs the pure public core with zero shell hooks (no `ON_ACTION_CMD` support).

For trusted local launchers that need extra observation or App Home sections, import the single root entrypoint (`aside-routines`) and pass thin callbacks to `createReceiver(config, extensions)`:

- `onSelection(event)`: Observe-only callback fired after delivery and initial `chat.update` (not re-invoked on `cardUpdated: false` card-repair clicks). Receives a frozen snapshot; the receiver catches and logs errors.
- `homeBlocks(context)`: Optional callback returning extra Block Kit blocks inserted before the App Home footer (bounded within Slack's 100-block limit).
- `resolveChannel(routine)`: Optional callback customizing how App Home labels a routine's channel in rows and the details modal.
- `resolveName(routine)`: Optional callback customizing how App Home and modals display a routine's title.

</details>

<details>
<summary>Environment variables</summary>

| Environment Variable | Required | Purpose |
| --- | --- | --- |
| `SLACK_BOT_TOKEN` | `serve`, `check`, `post` (except `--dry-run`) | Bot token (`xoxb-...`, `chat:write`) |
| `SLACK_APP_TOKEN` | `serve`, `check` | Socket Mode app-level token (`xapp-...`, `connections:write`) |
| `SLACK_USER_TOKEN` | `serve`, `check` | Owner user token (`xoxp-...`, `chat:write`) for thread replies |
| `SLACK_OWNER_ID` | `serve`, `check`, `post --mention` | Owner Slack user ID (`U...` or `W...`, fail-closed) |
| `ASIDE_STATE_DB` | Optional | Path to Aside `state.db` (default `~/.aside/u/0/state.db`) |
| `ASIDE_ROUTINES_STATE_DIR` | Optional | State dir (default `~/.local/state/aside-routines`) holding `clicks.json`, `clicks.lock`, `pending.jsonl` (`0700`/`0600` on POSIX; OS ACLs on Windows) |
| `ASIDE_SLACK_BOT_ID` | Optional | Fallback Aside Slack bot user ID if `requireMention` is enabled and missing from `state.db` |
| `ASIDE_ROUTINES_LOCALE` | Optional | Human UI language for App Home and collapsed cards (`en` or `ko`, default `en`; thread replies stay English) |
| `ASIDE_ROUTINES_TIMEZONE` | Optional | IANA timezone for App Home schedule formatting |
| `SLACK_WS_IDLE_TIMEOUT_MS` | Optional | Positive integer WebSocket inactivity watchdog timeout in ms |

</details>

## Scope & Lifespan

`aside-routines` is an unofficial, self-hosted personal Slack bridge built strictly on top of Aside's official Slack connection and read-only `state.db`.

The three items below are this project's own retirement criteria (not a statement of the Aside team's roadmap):

1. Native interactive choice buttons on Aside routine channel posts with owner-locked collapse.
2. Native mobile-first channel formatting with automatic thread overflow for routine reports.
3. A native read-only routine list inside Slack App Home.

## Related

- [aside-cockpit](https://github.com/shinnamu/aside-cockpit): Timeout-safe MCP server letting external AI apps (Poke, Muse, Pally, ChatGPT, Claude, Gemini) call the Aside CLI without losing long-running tasks.

## License

[MIT](LICENSE).
