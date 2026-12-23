[English](README.md)

# aside-routines

**aside-routines**는 Aside Browser 예약 루틴을 위한 비공식 Slack 앱입니다. 이미 쓰는 Slack 채널에서 루틴 보고를 폰 한 화면 크기로 줄이고, 버튼 한 번으로 같은 스레드에 답글을 남기며, Slack App Home에 읽기 전용 루틴 목록을 보여줍니다. 루틴이 `aside-routines post`로 보낸 보고만 카드가 되며, 기존 루틴의 보고를 자동으로 바꾸지는 않습니다.

> **원래 문제:** 예약 루틴이 긴 본문을 채널에 그대로 쏟아내서, 폰에서는 핵심 결정이 스크롤에 묻히고 같은 답장을 매번 손으로 쳤습니다.
>
> **다시 규정한 문제:** 폰 화면 한 장에 들어오는 루틴 카드는 어떤 모양이어야 하고, 버튼은 무슨 일만 해야 할까?
>
> **결과:** 짧은 채널 카드의 버튼을 누르면 본인 이름으로 같은 스레드에 답글 1건을 남기고 버튼 자리에 시각 기록 한 줄을 남기며, 이후 세션은 Aside 공식 Slack 연결이 이어받습니다.

```text
report    원글 450자 이하 + 버튼 2~5개  (자세한 내용은 ===THREAD===로 분리)
click     소유자 탭 -> 같은 스레드에 사용자 답글 1건 -> 버튼 접힘 + 현지 시각
home      로컬 state.db 기반 읽기 전용 1:1 루틴 목록 (프롬프트 비조회)
```

Aside의 공식 제품이 아닌 개인 프로젝트입니다. macOS, Linux, Windows(Node.js 20+, 플래그 없는 내장 `node:sqlite`용 Node.js 22.13+ 권장)에서 런타임 의존성 0, 빌드 단계 0, 클라우드 중계 없이 로컬로 실행합니다. 실제 Windows 기기에서는 아직 확인하지 못했습니다.

## 지원 표면

| 아이콘 | 표면 | 연결 방식 | 범위 | 매니페스트 |
| :---: | --- | --- | --- | --- |
| <img src="https://a.slack-edge.com/80588/marketing/img/icons/icon_slack_hash_colored.png" width="24" height="24" align="top" alt="Slack" /> | **Slack** | Socket Mode (로컬, 공개 URL 없음) | 채널(`C...`, `G...`, DM·그룹 DM 제외) + 읽기 전용 App Home | [apps/routines.yaml](./apps/routines.yaml) |

## Aside 공식 기능과의 역할 경계

Aside 본체에는 공식 관리 화면(`Settings > Routines`의 루틴 생성·수정·일시 정지·즉시 실행, `Agent Overview`의 예약 실행 묶음)이 있습니다. `aside-routines`는 이를 대체하지 않고 Slack 안에서 필요한 세 가지 역할만 맡습니다.

1. **폰 한 화면 기준의 채널 보고**: 원글 450자 안전 상한(자동 분할 없음), 첫 줄 결론이나 질문, 근거·목록은 `===THREAD===`로 스레드 분리, 버튼 2~5개.
2. **소유자 잠금 단일 경로 버튼 클릭**: 검증된 워크스페이스의 `SLACK_OWNER_ID`가 허용된 채널에서 누른 첫 클릭만 받습니다. `SLACK_USER_TOKEN`으로 같은 `thread_ts`에 스레드 답글 1건을 게시하고 버튼과 임시 멘션을 거둔 뒤 결과를 기록합니다.
3. **읽기 전용 App Home**: 로컬 `state.db`의 활성·일시 정지 루틴을 페이지네이션으로 1:1 전체 표시(48개 잘림 방지)하고 상세·실행 기록 모달을 제공합니다. 루틴 `prompt`는 읽지 않습니다.

## 빠른 시작

Aside가 설치된 기기에 Node.js 20 이상이 필요합니다(Node.js 22.13+는 플래그 없이 내장 `node:sqlite`를 써서 Windows에서 권장하며, Node.js 20~22.12는 외부 `sqlite3 -readonly -json`으로 자동 폴백합니다).

### 방법 A: 앱 만들고 Aside에게 설정 맡기기

1. 아래 미리 채운 매니페스트 링크로 개인용 Slack 앱을 만듭니다.
   **[미리 채운 매니페스트로 Create Slack App 열기](https://api.slack.com/apps?new_app=1&manifest_yaml=_metadata%3A%0A%20%20major_version%3A%202%0A%20%20minor_version%3A%201%0Adisplay_information%3A%0A%20%20name%3A%20aside-routines%0A%20%20description%3A%20Scheduled%20Aside%20routine%20reports%20in%20channels%20and%20a%20read-only%20App%20Home%20list.%0A%20%20long_description%3A%20aside-routines%20posts%20concise%20scheduled%20reports%20from%20Aside%20Browser%20into%20your%20Slack%20channels%2C%20collapses%20owner%20button%20clicks%20into%20a%20timestamped%20record%2C%20and%20displays%20a%20read-only%20routine%20list%20in%20App%20Home%20over%20Socket%20Mode.%0A%20%20background_color%3A%20%22%23090B0C%22%0Afeatures%3A%0A%20%20app_home%3A%0A%20%20%20%20home_tab_enabled%3A%20true%0A%20%20%20%20messages_tab_enabled%3A%20false%0A%20%20%20%20messages_tab_read_only_enabled%3A%20true%0A%20%20bot_user%3A%0A%20%20%20%20display_name%3A%20Routines%0A%20%20%20%20always_online%3A%20true%0Aoauth_config%3A%0A%20%20scopes%3A%0A%20%20%20%20bot%3A%0A%20%20%20%20%20%20-%20chat%3Awrite%0A%20%20%20%20user%3A%0A%20%20%20%20%20%20-%20chat%3Awrite%0Asettings%3A%0A%20%20event_subscriptions%3A%0A%20%20%20%20bot_events%3A%0A%20%20%20%20%20%20-%20app_home_opened%0A%20%20interactivity%3A%0A%20%20%20%20is_enabled%3A%20true%0A%20%20org_deploy_enabled%3A%20false%0A%20%20socket_mode_enabled%3A%20true%0A%20%20token_rotation_enabled%3A%20false%0A)**
2. App-Level Token(`xapp-...`, `connections:write`)을 만들고 워크스페이스에 설치해 `SLACK_BOT_TOKEN`(`xoxb-...`)과 `SLACK_USER_TOKEN`(`xoxp-...`)을 발급받은 뒤, 루틴 채널에 `@Routines` 봇과 Aside 공식 Slack 봇을 둘 다 초대합니다.
3. 아래 요청문을 Aside에 붙여 넣습니다.

```text
https://github.com/shinnamu/aside-routines 저장소를 로컬에 설치하고 설정해 줘:
1. 저장소를 클론하고 .env.example을 바탕으로 로컬 .env를 만들어 줘(SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_USER_TOKEN, SLACK_OWNER_ID는 내게 묻거나 OS 키체인에 저장).
2. `node bin/aside-routines check`를 실행해 빠지거나 어긋난 설정을 고쳐 줘.
3. 이 OS에 맞게 `node bin/aside-routines serve` 백그라운드 자동 시작을 설정해 줘(macOS launchd, Linux systemd 사용자 서비스, Windows 작업 스케줄러).
4. 내가 고른 루틴이 `node bin/aside-routines post`로 보고를 보내도록 바꿔 줘.
5. `--dry-run` 보고로 확인하고, 실제 버튼 클릭 테스트와 깔끔한 제거 방법까지 알려 줘.
```

<details>
<summary>방법 B: 수동 설치 (macOS, Linux, Windows PowerShell)</summary>

```sh
git clone https://github.com/shinnamu/aside-routines.git
cd aside-routines
cp .env.example .env
```

앱 이름이나 봇 표시 이름을 바꿔 매니페스트를 출력하려면:

```sh
node bin/aside-routines manifest --name "my-routines" --display-name "Routines"
```

필요하면 `apps/routines.svg`를 앱 아이콘으로 올립니다. 기본 매니페스트의 권한은 다음과 같습니다.

- `SLACK_APP_TOKEN`(`xapp-...`, `connections:write`): 로컬 Socket Mode 연결.
- `SLACK_BOT_TOKEN`(`xoxb-...`, 봇 `chat:write`): 루틴 보고 게시, 원글 접기 갱신, App Home 발행.
- `SLACK_USER_TOKEN`(`xoxp-...`, 사용자 `chat:write`): 버튼 클릭 시 소유자 본인 이름으로 같은 스레드에 답글 1건을 게시해 Aside 공식 Slack 연결이 세션을 이어받게 합니다. 접근 가능한 채널에 본인 이름으로 쓸 수 있는 권한이므로 토큰은 로컬(키체인·비공개 `.env`)에만 보관하고, 필요 없으면 Slack 앱 설정 **OAuth & Permissions**에서 언제든 철회할 수 있습니다.
- `SLACK_OWNER_ID`: 소유자 Slack 사용자 ID(`U...` 또는 `W...`). `check`와 `serve`가 `auth.test`로 `SLACK_USER_TOKEN` 소유자와 워크스페이스 일치를 검증합니다.

`.env`를 불러온 뒤 `check`와 `serve`를 실행합니다.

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

Windows에서는 작업 스케줄러에 환경 변수를 불러와 `node C:\path\to\aside-routines\bin\aside-routines serve`를 실행하도록 등록합니다. 제거할 때는 백그라운드 서비스를 중지하고 클론 폴더와 `~/.local/state/aside-routines`를 지운 뒤 Slack에서 개인 앱을 삭제·철회합니다.

</details>

## 동작 방식

유효한 소유자 버튼 클릭은 기존 세션 유무나 직접 답글 여부와 관계없이 모두 하나의 경로로 동작합니다.

1. 수신기가 `payload.message.blocks`와 버튼 라벨을 대조하고 소유자 ID, 워크스페이스 `team.id`, 채널 종류(DM·그룹 DM 거부)를 검증합니다.
2. `SLACK_USER_TOKEN`으로 같은 `channel`과 `thread_ts`에 영어 고정 형식의 스레드 답글 1건을 게시합니다: `[button] Selected "<label>"` (따옴표는 유지하고 `&`, `<`, `>`만 이스케이프해 `<!here>`·멘션 주입을 차단합니다).
3. 읽기 전용 `state.db`의 `channel_connections`·`channel_policies`(없을 때 `ASIDE_SLACK_BOT_ID` 폴백)를 확인해 `group.requireMention`이 `false`가 아니고 Aside 봇 ID가 있으면 `<@ASIDE_BOT_ID>`를 앞에 붙입니다.
4. Aside 공식 Slack 연결이 그 답글을 받아 기존 또는 새 세션을 이어갑니다. 수신기는 버튼과 임시 멘션을 거두고 3가지 상태 중 하나를 남깁니다(`ASIDE_ROUTINES_LOCALE`은 사람용 UI에만 쓰며 스레드 답글은 영어 고정):
   - **`posted`**: `선택: "<label>" · <현지 시각>` (`en`: `Selected "<label>" · <local time>`)
   - **`not_sent`** (`not_in_channel`, `invalid_auth`, `missing_scope` 등 확정 거절): `선택: "<label>" · <현지 시각> · 스레드 게시 실패` (`en`: `Selected "<label>" · <local time> · Not posted to thread`)
   - **`uncertain`** (`internal_error`, `fatal_error`, HTTP 5xx, 전송 후 응답 유실 등 일부 성공 가능 오류, 자동 재전송 금지): `선택: "<label>" · <현지 시각> · 스레드에서 게시 여부 확인` (`en`: `Selected "<label>" · <local time> · May not have posted, check thread`)

스레드에 직접 답글을 달아도 원글 버튼은 그대로 남습니다(답글 감시·`Replied` 표시·추가 프롬프트 주입 없음). 직접 답글로 먼저 처리했다면 뒤늦게 버튼을 다시 누르지 마세요.

## 안전 기본값

- **소유자·워크스페이스 검증**: `check`와 `serve`는 4개 필수 설정과 `auth.test` 소유자·워크스페이스 일치를 확인하며 어긋나면 바로 멈춥니다(fail-closed).
- **채널 전용·버튼 무결성**: DM, 그룹 DM(`is_mpim`/`is_im`), 사용자 ID(`D...`, `U...`, `W...`)를 거부하고 원글에 보이는 버튼 문구만 전달합니다(숨은 `value` 실행 차단).
- **읽기 전용 SQLite·최소 자식 환경**: `state.db`를 읽기 전용(`{ readOnly: true }`, `PRAGMA query_only = ON`)으로 열고 외부 `sqlite3` 폴백 시 `SLACK_*` 토큰을 전부 제외한 최소 환경만 넘깁니다. 루틴 `prompt`, `config_json`, 목록 `session_config`, 실행 `title`은 조회하지 않습니다.
- **토큰·경로·문구 미노출**: CLI stderr와 로그에서 토큰을 마스킹하고, 기본 로그와 `pending.jsonl`(재기동 시 자동 재전송하지 않는 append-only 실패 장부)에 버튼 문구를 남기지 않으며, 원글이 접힌 뒤 `clicks.json`의 복구 문구도 정리합니다.

전체 위협 모델과 비공개 취약점 제보는 [SECURITY.md](./SECURITY.md)를 참고하세요.

## 구조

`src/` 아래 평평한 단일 단어 ESM 모듈 10개로 구성됩니다.

`blocks`, `cli`, `config`, `deliver`, `home`, `index`, `post`, `receiver`, `slack`, `store`.

## 참고

<details>
<summary>보고 게시와 편집 규격</summary>

`post`에 표준 입력이나 `--body`로 본문을 넘깁니다(`--dry-run`은 `SLACK_BOT_TOKEN` 없이 블록과 모바일 높이 추정치를 확인합니다). 일반 번호 목록은 `--buttons <spec>`, `--buttons auto`, `--auto-buttons`를 주지 않으면 텍스트로 남습니다. `--thread <ts>`는 기존 스레드에 바로 게시합니다(원글 450자 대신 답글 12,000자 한도 적용).

macOS / Linux:

```sh
printf '재고 2개 남았어. 오늘 5개 주문할까?\n\n1. 5개 주문\n2. 14:32에 다시 확인\n===THREAD===\n공급처 리드타임은 2일이야.' \
  | node bin/aside-routines post <CHANNEL_ID> --buttons auto --mention "결정 필요" --dry-run
```

Windows PowerShell:

```powershell
$body = "재고 2개 남았어. 오늘 5개 주문할까?`n`n1. 5개 주문`n2. 14:32에 다시 확인`n===THREAD===`n공급처 리드타임은 2일이야."
$body | node C:\path\to\aside-routines\bin\aside-routines post <CHANNEL_ID> --buttons auto --dry-run
```

명시 `--buttons`는 쉼표 구분 문자열이나 JSON 배열을 받습니다.

```sh
node bin/aside-routines post <CHANNEL_ID> --body "만료 초안을 정리할까?" --buttons '[{"label":"유지"},{"label":"보관","style":"primary"},{"label":"영구 삭제","style":"danger"}]' --dry-run
```

`composePost` / `validatePost` 편집 규격:

- **원글 상한**: 가시 450자(자동 분할 없이 거부), `===THREAD===`로 스레드 답글 분리(각 12,000자). 코드 밖 링크는 표시 글자 수로, 코드 안 링크는 원문 그대로 셉니다.
- **버튼 규칙**: 2~5개(2~3개 권장, 4~5개 경고, 6개 이상 거부). 앞 번호(`1.`, `**1.**`)만 걷고 수량·콜론·시각(`5개 주문`, `수량: 5개 주문`, `14:32`)은 유지합니다. 중복 라벨과 의미·색 충돌(`primary`는 확정, `danger`는 명시적 파괴 행동만, 추천은 본문)을 거부합니다.
- **개인 대기 문구 금지**: `Waiting on owner.` 같은 자동 삽입형 대기 줄은 거부·제거하고 `Waiting on delivery.` 같은 일반 보고 문장은 허용합니다.

</details>

<details>
<summary>2층 구조와 JS 확장점</summary>

CLI(`aside-routines serve`)는 외부 셸 훅(`ON_ACTION_CMD`) 없이 순수 공개 코어로만 동작합니다.

신뢰하는 로컬 런처에서 관찰 로깅이나 App Home 커스터마이징이 필요하면 단일 루트 진입점(`aside-routines`)을 import해 `createReceiver(config, extensions)`에 콜백을 넘깁니다.

- `onSelection(event)`: 전달과 최초 원글 갱신 뒤 호출되는 관찰 전용 콜백(`cardUpdated: false` 원글 복구 클릭에서는 재호출 안 함). 동결된 스냅샷을 전달하며 예외가 나도 수신기 동작에 영향을 주지 않습니다.
- `homeBlocks(context)`: App Home 푸터 앞에 추가할 Block Kit 블록 배열(100블록 한도 내 결합).
- `resolveChannel(routine)`: App Home 행과 상세 모달의 채널 표기 커스텀 콜백.
- `resolveName(routine)`: App Home과 모달의 루틴 제목 표기 커스텀 콜백.

</details>

<details>
<summary>환경 변수</summary>

| 변수 | 필수 여부 | 역할 |
| --- | --- | --- |
| `SLACK_BOT_TOKEN` | `serve`, `check`, `post`(`--dry-run` 제외) | 봇 토큰 (`xoxb-...`, `chat:write`) |
| `SLACK_APP_TOKEN` | `serve`, `check` | Socket Mode 앱 토큰 (`xapp-...`, `connections:write`) |
| `SLACK_USER_TOKEN` | `serve`, `check` | 스레드 답글을 게시하는 소유자 사용자 토큰 (`xoxp-...`, `chat:write`) |
| `SLACK_OWNER_ID` | `serve`, `check`, `post --mention` | 소유자 Slack 사용자 ID (`U...` 또는 `W...`, 미설정 시 fail-closed) |
| `ASIDE_STATE_DB` | 선택 | Aside `state.db` 경로 (기본 `~/.aside/u/0/state.db`) |
| `ASIDE_ROUTINES_STATE_DIR` | 선택 | 상태 디렉터리 (기본 `~/.local/state/aside-routines`, `clicks.json`·`clicks.lock`·`pending.jsonl`, POSIX `0700`/`0600`·Windows OS ACL) |
| `ASIDE_SLACK_BOT_ID` | 선택 | `requireMention` 활성 시 `state.db`에 없을 때 쓰는 Aside 봇 ID 폴백 |
| `ASIDE_ROUTINES_LOCALE` | 선택 | App Home·접힌 카드 사람용 언어 (`en` 또는 `ko`, 기본 `en`, 스레드 답글은 영어 고정) |
| `ASIDE_ROUTINES_TIMEZONE` | 선택 | App Home 일정 표시용 IANA 시간대 |
| `SLACK_WS_IDLE_TIMEOUT_MS` | 선택 | WebSocket 유휴 감시 타임아웃(양의 정수 ms) |

</details>

## 범위와 수명

`aside-routines`는 Aside 공식 Slack 연결과 읽기 전용 `state.db` 위에 얹는 비공식 개인용 브리지입니다.

아래 세 항목은 이 프로젝트 자체의 은퇴 기준입니다(Aside 팀의 로드맵을 대신 말하지 않습니다).

1. Aside 루틴 채널 보고에 소유자 잠금 선택 버튼과 접기 기록이 기본 탑재될 때.
2. 루틴 보고의 모바일 화면 기준 압축과 스레드 분리가 기본 지원될 때.
3. Slack App Home에서 읽기 전용 루틴 목록을 공식 제공할 때.

## 함께 쓰는 프로젝트

- [aside-cockpit](https://github.com/shinnamu/aside-cockpit): 외부 AI 앱(Poke, Muse, Pally, ChatGPT, Claude, Gemini)이 긴 작업 타임아웃 없이 Aside CLI를 MCP로 호출하게 해주는 비공식 서버.

## 라이선스

[MIT](LICENSE).
