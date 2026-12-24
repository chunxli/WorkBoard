![Work Board — local-first Copilot workspace](docs/screenshots/work-board-banner.png)

# Work Board

Work Board is a local-first workspace for quickly creating, running, comparing, resuming, and archiving [GitHub Copilot CLI](https://github.com/github/copilot-cli) work. A Work points at a real directory, keeps its prompt beside the resources, and collects portable output for every run.

The existing scheduled task system remains available as **Automations**. The application is still a single Next.js process: UI, API routes, queue, and cron scheduler run together.

Once Work Board is running, open the bilingual [in-app Docs](http://localhost:3100/docs) at `/docs` for the complete feature guide, operational boundaries, and Release Notes.

## Quick Start

For a concise Chinese/English guide to setup and basic usage, see [README.quickstart.md](README.quickstart.md).

**Prerequisites:** Git, **Node.js 24 LTS** with npm (recommended), and the [GitHub Copilot CLI](https://github.com/github/copilot-cli) installed on `PATH` (via WinGet, Homebrew, install script, Scoop/Chocolatey, or global npm/pnpm/yarn/Bun/Volta `@github/copilot`; optional override via `WORKBOARD_COPILOT_CLI_PATH`). Sign in to Copilot once with `copilot login` before running Work tasks. Work Board's local website does not require an Entra application or client secret.

### Windows PowerShell

For a fresh local checkout, copy and run:

```powershell
git clone https://github.com/chunxli/WorkBoard.git
Set-Location .\WorkBoard
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npm run background:start
Start-Process "http://127.0.0.1:3100"
```

### macOS / Linux

```sh
git clone https://github.com/chunxli/WorkBoard.git
cd WorkBoard
test -f .env || cp .env.example .env
npm ci
npm run background:start
```

Open **[http://127.0.0.1:3100](http://127.0.0.1:3100)** after startup reports success.

- Keep both website Entra credential values empty in `.env` for login-free, loopback-only local mode. The copy commands above do not overwrite an existing `.env`.
- `background:start` generates Prisma Client, creates/applies the local SQLite migrations, builds the Release, and starts the server in the background. No separate Prisma or build commands are needed for this path.
- After successful startup, browser tabs and the starting terminal can be closed. Runs and system notifications continue while the server and desktop session remain running; notifications must be enabled in Settings and allowed by the OS.
- Current-user login autostart is enabled by default. To opt out, set `WORKBOARD_AUTOSTART="false"` before starting. Copilot-account and protected MCP authentication remain separate from starting the website.
- Check status with `npm run background:status`; inspect diagnostics with `npm run background:logs`. `npm run background:stop` stops the server **and removes its owned login-startup entry**. See [background commands](#run-the-release-in-the-background) for updates and restart behavior.

## Recent updates

- **App commit badge & one-click update to `origin/main`:** the top navigation bar and **Settings → App version & updates** display the running server's Git commit SHA and branch and automatically check `origin/main` for newer commits. On a clean local `main` checkout running via `npm run background:start` with no active or queued Runs, click **Update** to fast-forward `main`, run `npm ci` when lockfiles change, apply Prisma migrations, rebuild, restart the managed background server, and reload automatically (preserving the previous `.next` Release in `.next-backup` during builds so failed builds or mid-build OS restarts automatically restore the last working Release on startup).
- **Multi-session Work launch (1–5 concurrent Sessions) & workspace layout controls:** New work supports configuring 1–5 simultaneous Session slots mixing **Copilot CLI** and **CaseIQ**, each with independent Model, Context, Think effort, Agent, and CaseIQ settings. Side-by-side lanes have independent draggable, remembered column widths (with **Reset widths**), the Work detail toolbar supports collapsing left/right side panels (`PanelLeft` / `PanelRight`) to expand conversation width, and CaseIQ SupportIQ sign-in / MCP tool approval banners stay hidden while idle/verified and surface only when needed.
- **Model-aware `Think effort` & `long_context` adaptation:** model selectors inspect each model's supported reasoning efforts and `long_context` capability from the Copilot account catalog, disabling unsupported choices in forms and stepping down effort / dropping `long_context` automatically on upstream runtime rejection across CLI, SDK, CaseIQ, Automation, and Terminal paths.
- **Security, privacy & reliability hardening:** strict workspace-bounded SDK auto-approval allowlist (blocking shell subexpressions and automatic `git` execution), repo-local `.git/config` / `core.worktree` / `extensions.worktreeConfig` / submodule-recursion isolation, 128-bit IPv6/IPv4 CIDR filtering with an IP-pinned CONNECT/SSH Git remote guard (plus optional `WORKBOARD_ALLOWED_GIT_HOSTS`), segment-by-segment `.workboard` symlink/ACL enforcement with atomic exclusive temp files, bounded multi-line PEM & JSONL secret redaction, SQLite WAL mode, and attach-synchronized SSE live log catch-up.
- **SupportIQ Windows WAM TSE bridge & Stop-to-Sign-In:** on Windows hosts with a signed-in dedicated TSE account in Windows Account Manager, both CaseIQ task runs and personal HTTP SupportIQ entries in ordinary Copilot CLI automatically route through `scripts/supportiq-mcp-bridge.mjs`—keeping corporate OneAuth active in ordinary CLI while eliminating Windows Credential Manager OAuth slot collisions caused by background clients, with automatic interactive WAM sign-in fallback during `[>_]` Terminal Resume. Active CaseIQ Runs blocking authentication expose **Stop Run & sign in to SupportIQ**, active sign-in deduplicates to the bottom callout without startup junction-reset flicker, and CaseIQ shared OAuth also links `entra-broker-accounts` and `entra-broker-cache`.
- **Saved prompts, Terminal Resume, Skills/MCP tabs & full-reply copy:** **Skills** and **MCP** tabs in the left sidebar of Session Conversation list available workspace/personal/plugin/CaseIQ Skills and sanitized MCP servers (with runtime filters and one-click **Use in Follow Up** insertion); **Saved prompts** beside `Add files` inserts or immediately sends/queues user-saved Prompt templates (with inline draft saving); `[>_]` on single Works and paired lanes resumes either `copilot --resume` or native CaseIQ in Windows Terminal while preserving `CASEIQ` engine ownership; and every assistant reply includes a compact bottom-right **Copy | MD | Text** bar (`Copy` writes clean HTML rich text + HTML source).
- **Quick Work renaming:** edit Current or Archived card titles using the pencil icon. Enter/checkmark saves and Esc/cancel discards; names are trimmed to 1-200 characters, failures preserve the draft, and folders, Prompts and Run history are unchanged. [Card features](#features).
- **Composer keyboard shortcuts:** Enter sends Follow Up / Steer now, Shift+Enter inserts a new line, and a small hint explains both. IME confirmation, held Enter, and disabled Send states are protected. [Work details](#work-details).
- **Missing-directory auto-archive:** confirmed missing idle Work roots on this host move to Archived on list load or a 30-second background scan without deleting history or recreating folders. Active execution and unverified access failures remain protected. [Archiving behavior](#features).
- **Better New work browsing:** the folder list fills the available directory-column height without growing the form to fit every folder. New Work names come from the selected directory; the redundant Advanced Name field is removed. This does not rename folders or rewrite existing Work names.
- **Account-aware model selection:** primary and fallback choices use the installed CLI's support list plus the current Copilot account's model catalog/policy. Unavailable entries remain visible but disabled. Availability failures are explicitly marked Unverified with Retry, not silently treated as an empty successful list. Metadata checks create no inference session or paid test Prompt; quota, transient failures and parameter compatibility can still affect a request.
- **Two real Work runtimes:** Runtime offers **Copilot CLI** and **Copilot SDK** in creation/settings and Execute. CLI is the built-in default; an explicitly saved SDK default is respected. CLI directly runs the installed `copilot -p` command, never an SDK-controlled CLI session. SDK retains its current conversation controls and MCP limitations. Existing Work/Run history is not migrated; an Execute override affects that Run, and Follow Up inherits its parent Run's engine.
- **CaseIQ web Runtime:** choose **CaseIQ** beside Copilot CLI/SDK, enter your Prompt and use the normal **Create & Run / Execute / Conversation / Follow Up** workflow without opening Terminal. The unmodified CaseIQ launcher prepares its original plugins and permissions; private session bindings preserve the provider across Queue, cancellation, timeout and continuation. Legacy Terminal sessions remain separate; there is no ordinary-CLI/SDK fallback. Sign-in and MCP controls are collapsed top banners. Each Work's **MCP configuration** side tab manages its own session approvals (legacy `/mcp` bookmarks redirect there); **Settings → CaseIQ MCP defaults** defines initial defaults with automatic approval initially enabled for discovered MCPs. New configurations copy those defaults, existing saved choices remain unchanged, and each Work/session can override individual MCPs. Tool approval does not automate other MCP sign-in or bypass organization restrictions. **Docs → CaseIQ Guides** links the [operations guide](docs/caseiq-integration.md) at `/docs/caseiq` and [native bridge reference](docs/caseiq-native-bridge.md) at `/docs/caseiq/bridge`, rendered from the same Markdown. Real enterprise authentication, model/customer-case use and telemetry delivery require their own authorized validation.
- **Startup is not a host error:** queued Runs without an assigned hostname show a waiting state, not "another machine." Live controls remain unavailable until the local host and session are confirmed. Missing history during a pending/running Run is shown as waiting for recorded messages and recovers through normal polling; finished Runs still report genuinely unavailable history. Known foreign hosts remain blocked.
- **Selected-folder references:** the New work name strip shows the selected folder's immediate contents, not its siblings. Click a name to insert it at the Prompt caret or replace selected text. [Selection and refresh behavior](#features).
- **Images and files in Prompts:** New work, Follow Up and Steer now accept paste, drop and file-picker input, including attachment-only messages, with upload progress and retry-safe receipts. [Limits, storage and backup](#work-directory-layout).
- **User Skills by runtime:** native CLI discovers Skills through its own local configuration. SDK creation/resume explicitly load `skillDirectories` from the current user's Copilot settings, including a custom `COPILOT_HOME`; malformed SDK settings report an error.
- **SDK live controls:** SDK Work conversations retain approvals, agent questions, MCP forms and sanitized connection/authentication states. Native CLI Runs do not mount or call this SDK panel. Without approved SDK Entra host configuration, protected MCPs retain their Terminal-authentication blocker rather than a misleading Sign in button. Configured SDK hosts retain supported native OAuth; built-in GitHub uses the Copilot account. All actions remain owner/host/Run/session scoped. This does not resolve independent authentication failures or HTTP 504s.
- **CLI queue during execution:** native CLI keeps the same Work details layout and live history, but offers no Steer or SDK approvals/questions/MCP controls. Drafts and attachments can be added to the queue while it runs; queued Follow Up Runs execute in order after the earlier Run finishes and resume the same native session with only the new input. Unsupported non-interactive requests remain explicit errors, without automatic Full access or SDK fallback.
- **A focused conversation workspace:** wider details, separate side tabs, a pinned toolbar, bottom-docked composer, expandable Work files and denser messages with folded tool activity. [Work details](#work-details).
- **Safer session continuation:** minute Terminal-history synchronization, explicit IN TERMINAL / SYNCING / TERMINAL states, and checked Resume, Follow Up and immediate Steering paths. [Session behavior](#features).
- **Work Board notifications:** Windows branding and compact metrics, with clicks opening the corresponding Work, standalone Run or test Settings page. OS permissions and native themes still apply. [Notification behavior](#features).
- **Login startup and recovery:** default-on current-user autostart, distinct process/registration status, and a Windows PowerShell 5.1 fix for absent Run values. [Autostart controls](#start-automatically-after-login).
- **Optional comparison UI:** Skill comparison creation remains hidden by default; existing results and APIs stay available. [Configuration](#configuration).

This summarizes the current source, not a new version tag or confirmation that an existing background instance has loaded it. Apply pending migrations and rebuild/restart the serving application when upgrading; see [Release commands](#run-the-release-in-the-background).

## Application tour

### Work Board

Current Work is displayed as a responsive card grid. Drag the card handle to persist a custom order, or use the card actions to open the directory, resume the latest eligible session in Windows Terminal, or inspect the Work.

![Work Board card grid showing successful, running, and in-terminal Work](docs/screenshots/work-board.png)

### Work details

Work details opens **Session conversation first**, with Execution settings, Prompt and Run history in separate side tabs. The latest Run, results, artifacts and Terminal Resume remain accessible without stacking settings below messages. The output setting controls readable text or raw JSON events, and Work timeout defaults to None.

- **Available-width workspace:** Work details and its navigation fill the viewport with 16px mobile / 24px larger-screen gutters. The tab rail and file pane keep their widths, giving the extra space to the conversation; other pages retain their centered layout.
- **One compact toolbar:** a rounded toolbar stays pinned below the global navigation and groups session views and current Run controls while keeping Follow Up prominent. Desktop controls are 32px high, with at least 44px touch targets and wrapping on narrow screens.
- **Direct actions:** Follow Up focuses the conversation composer, **Work details** beside the title reveals the full name and metadata without shifting messages, and Copy path, Explorer, VS Code, Terminal Resume, and archive/restore sit directly on the toolbar as compact icon actions.
- **Focused workspace:** Conversation is the default side tab; Execution settings, MCP configuration (when applicable), Prompt, and Run history have separate panels rather than appearing below messages. Switching panels preserves drafts. The history count covers the loaded Runs, not the lifetime total.
- **Paired Sessions:** on the local Windows host, **Create & Run Both** starts independent Copilot CLI and CaseIQ Sessions with one saved Prompt and attachment set. **Both** displays their histories side by side with a resizable, remembered divider; on narrow layouts, **Jump to** scrolls between the stacked histories without changing send destinations. Both sends each new Follow Up to both; a runtime tab targets only that Session. Each Session has its own queue, status, and output folder under `work-results-<session-id>` in the shared Work directory. See the [CaseIQ integration guide](docs/caseiq-integration.md#同一-work-双-session) for directory boundaries.
- **Remembered Session tab:** this browser remembers the last Session tab chosen for each Work, including **Both** or **All**. A link with an explicit Session view opens that view without changing the saved choice.
- **Docked Follow Up:** messages scroll independently while the composer stays at the bottom of the Conversation panel, including the Raw output view. Its background and input surface follow the page theme without a bright white panel. **Saved prompts** beside **Add files** lists your saved Prompt templates so you can insert one into the draft, send/queue it directly in one click (with Append/Replace when the draft already has text), or save the current draft / add a new template inline. The toolbar's Follow Up action returns to the conversation and focuses the existing draft. Press **Enter** for the primary action (**Add to Queue** while active, **Send Follow Up** after completion), or **Shift+Enter** for a new line; a small hint stays visible. SDK **Steer now** remains a separate action. IME confirmation and a disabled primary button never submit.
- **Queued messages:** active managed CLI/SDK/CaseIQ Runs show **Add to Queue** instead of Send Follow Up; **Enter** queues the draft, and SDK keeps a separate **Steer now** action for immediate delivery. Multiple messages and attachments persist as PENDING Runs and execute FIFO in the same session after earlier Runs finish, including failure, cancellation and timeout. Queueing does not modify the active Prompt or deliver input to the active Run. Refresh/restart retains the queue; the composer previews the first 20 waiting messages, without limiting queue length. Open a queued Run to inspect or cancel it; cancelling a waiting message skips only that message. Work details keep the active Run's status/raw output visible while later messages wait.
- **Images and files:** paste a screenshot, drop files, or use **Add files** in Follow Up and live **Steer now**. Attachment-only messages are supported. Files stay local to the page until Send, then upload into the owning Work before the instruction is dispatched: at most **25 MiB per file, 10 files and 100 MiB per message**. Upload progress and errors remain inline; a failed attempt preserves the draft and successful receipts for the same-request retry. Switching Work tabs keeps the draft, but a full reload/navigation does not restore unsent browser File objects. Clipboard filesystem-file support varies by browser; selection and drag/drop are alternatives.
- **Long Copilot CLI prompts on Windows:** if the full launch command would exceed the Windows limit, Work Board passes the original text through stdin from a temporary UTF-8 `.txt` file instead. No manual attachment is needed, and existing attachments and the target Session are unchanged. This does not change model context limits.
- **Responsive controls:** long titles truncate, with the full name available on hover and in Work details. Narrow screens wrap controls and use horizontal section tabs.
- **Resizable side panes:** desktop dividers beside Conversation keep breathing room on both sides and drag to adjust the left sidebar and the right Work files pane where each is displayed. The same browser and site restore the saved widths on the first paint after refreshing or reopening. Double-click a divider to restore only that side's default, or focus it and use the Left/Right arrow keys. Narrow screens continue to use section tabs without discarding the saved widths.
- **Denser reading:** session prose uses 13px text with tighter headings, paragraphs, lists, and tables; code remains independently scrollable. Each assistant reply includes a compact bottom-right **Copy | MD | Text** bar (`Copy` copies clean HTML rich text + HTML markup, `MD` copies raw Markdown, `Text` copies stripped plain text), and conversation code blocks have a compact, borderless **Copy code** icon (28px desktop / 44px touch target) that preserves code text, indentation and line breaks. A green check and tooltip confirm copying; clipboard errors stay visible. Inline code and Markdown on other pages remain unchanged.
- **Earlier history:** reach the top of the conversation, then keep scrolling upward to load until a new visible user/assistant message (including attachment-only messages) appears or history is exhausted. Tool-only, subagent-only and empty pages are traversed automatically without discarding their records; your reading position is preserved. Loading blocks duplicate requests, failures retain completed pages and Retry resumes from their earliest cursor. The same behavior applies inside pinned-history windows. Opening the page or scrolling within a code block does not load history prematurely; switching views or navigating to a Pin/latest cancels the batch.
- **Conversation Pins:** hover a recorded assistant paragraph, heading, list entry or code line to pin its exact source position. The **Pins** shelf below Work files belongs to the current Session and persists in the database across refreshes/browsers. Click a preview to load, focus and highlight that location; older Pins open a bounded history window with earlier/later navigation and **Back to latest messages**, without changing the active Run or draft. Remove Pins from their line or shelf. Changed/replaced or missing source history reports an explicit error rather than jumping to unrelated output. Follow Up reuses its Session; starting a new Work Run creates a new Session with its own Pins.
- **Work files:** the right pane lists the current Work directory. Expand folders on demand and open files in a new browser tab. When a Run finishes, Work files automatically refreshes and highlights newly generated files (plus collapsed parent folders and unselected paired tabs) as **New**; clicking a highlighted file to open it or insert its path smoothly fades the highlight away. Each paired Session's folder icon opens its exact output folder, without changing Follow Up destinations. On narrow screens it opens the Files tab; the header arrow returns to Conversation. The **Shared / Copilot CLI / CaseIQ** views also switch locations directly. The action beside each ordinary file/folder inserts its full native absolute path into Follow Up at the remembered caret/selection, or appends when no position is known, then returns to Conversation and focuses the editor. It only references the path: no upload or automatic send. Sending, frozen drafts and IME composition disable insertion; the 100,000-character limit is checked without truncation. This is read-only, owner-scoped access: redirected folders are not exposed, HTML previews cannot run scripts or access the application origin, unknown formats download, and files larger than 16 MiB report a preview limit.

The session conversation shows retained user/assistant messages across linked Runs, with earlier-history pagination, incremental updates, raw output, and a full session download. Empty prose events do not create empty message bubbles. Consecutive finished tool calls and adjacent runtime metadata—including turns with failed calls—fold into one expandable summary with any failure count highlighted, separated by messages, new user turns, and session starts or resumes; live Running progress remains visible separately. Matching tool-call IDs combine arguments and results in one expandable entry, while turn-end, usage-checkpoint, and stopped events remain inspectable rather than occupying separate full-size rows. The duplicate session-Run and Steering-audit panels are not displayed; stored Run history, Steering records, and inline delivery/error handling are retained. Missing or unrecorded history is not reconstructed from a truncated Run log. Run details show Result and Output before the collapsed Run details section containing repository, process, execution, and related-Run information; status, cancellation, and errors remain visible.

**Session usage** in the bottom-left of Conversation lists recorded MCP server calls and Skill invocations by name. On narrow screens, expand it above Follow Up. Counts cover the selected Session's retained history across Runs and Follow Ups, including messages not yet loaded on screen. The main count includes each recorded call start once, not only successful calls. A separate red count in parentheses shows calls with a matching recorded failure. Missing results do not count as failures; Skill records show invocations only, not a separate outcome. Configurations, permission requests, and mentions in text do not count.

**Pending Run preparation** is shown on Work and Run details. Until Copilot starts, the page distinguishes waiting from an observed preparation step. For directory snapshots it shows actual files scanned and bytes read, without inventing a percentage or an ETA. This is feedback only; queueing and cancellation behavior are unchanged.

Work cards show the latest Run's actual model usage and total input + output tokens after the Copilot session shuts down. Hover the token count for input, output, cache, and reasoning details. Work Board checks persisted session events for both readable-text and JSON CLI Runs; exit code 0 is not considered success when tools or sub-agents remain unfinished, are cancelled before a root response, or no root-level final response exists. In that case it resumes the same session up to three times before marking the Run failed.

![Work details showing execution settings and Terminal Resume](docs/screenshots/work-detail.png)

## Features

- **Fast Work creation** — enter or browse to a directory, create and automatically select a child folder when needed, write a prompt, then create and run in one action. Missing directories are created automatically. The Prompt supports pasted screenshots, dropped files and **Add files**, including an attachment-only Prompt, with the same **25 MiB per file, 10 files / 100 MiB total** limits as messages. All three create actions save files and Prompt references before continuing. An upload/save failure freezes the draft; Retry reuses the created Work rather than making a duplicate. Create only shows saved attachments in the Work's Prompt tab. Unsent browser files do not survive a full reload.
- **Initial Prompt attachments** — initial uploads reserve `.workboard/attachments/<work-id>/<work-id>/`; finalization seals their metadata without a database migration. Managed CLI/SDK Runs receive verified native file attachments. Interactive Terminal receives saved relative file references instead: its CLI does not support native attachment flags in interactive mode. Files are retained on disk, including failed-attempt uploads; back up them with the Work, database and sessions.
- **First Run in Terminal** — create a Work and open a new interactive Copilot session in Windows Terminal with the saved Prompt and CLI settings. Work Board reads session history every minute, including while Terminal is running.
- **Draggable Work cards** — scan Current Work as a responsive card grid and drag cards into a persistent custom order with pointer, touch, or keyboard controls.
- **Quick Work renaming** — click the pencil beside a card title to edit its name in place. Enter/checkmark saves; Esc/cancel discards. Names are trimmed and limited to 200 characters; the directory, Prompt and Run history stay unchanged, and save errors keep the draft visible.
- **Conversation-first Work details** — a pinned compact toolbar, sidebar sections, docked composer, and read-only file pane keep messages in focus. See [Work details](#work-details).
- **Card-level local actions** — open a Work directory in Windows Explorer or VS Code, or resume its latest eligible Copilot session in Windows Terminal directly from the card. Active or starting Terminal sessions show **IN TERMINAL**; stopped sessions awaiting history settlement show light-green **SYNCING**.
- **Detail-page shortcuts** — Work and Run detail headers also provide Explorer, VS Code, Terminal Resume, and archive/restore icons. Run-page archive acts on the owning Work (or legacy Automation), not the individual Run history.
- **Common Root directories** — save frequently used roots in New Work, browse their immediate child folders, select a Work directory, or open a root or child folder directly in Windows Explorer. The root dropdown remembers the last selection per user in the same browser across refreshes and browser/server restarts. Removed shortcuts fall back to the first available root; restoring a root does not select a Work directory or load its Prompt. Background Work updates and window-focus refreshes preserve the folder list and in-flight loading; use the directory refresh button to reload its contents. Clearing site storage resets this preference.
- **Prompt file-name strip** — below the New work Prompt, a compact horizontal row lists all immediate files and folders inside the **selected Work Directory**, including dot-prefixed names; it does not recurse. A single click on a left-side folder selects its contents without requiring double-click navigation. Directory input edits, Browse selection, Use current, new folders and copied destinations all update the same source; merely browsing another parent does not. Click or keyboard-activate a name to insert it at the remembered caret, replacing selected text and restoring Prompt focus. Only the original name is inserted, with separating spaces as needed: no path prefix, file read or upload. The strip labels its selected directory and has its own refresh/retry action; an unselected, missing or unreadable directory never falls back to parent-folder contents.
- **Prompt templates & Saved prompts** — fill, append, or replace prompt text with built-in workflows in New work, manage or import reusable Markdown and plain-text templates in Settings, and insert, directly send/queue, or save custom prompts from **Saved prompts** in Follow Up.
- **Portable prompts** — `PROMPT.md` is the source of truth and autosaves with external-edit conflict detection. New Work can read an existing top-level `Prompt` (no extension), `PROMPT.md`, or numbered Prompt file without changing it; multiple Works sharing one directory use `PROMPT-2.md`, `PROMPT-3.md`, and so on.
- **Numbered folder copies** — confirm and copy the selected directory to the next monotonic sibling (`work-2`, `work-3`, and so on), open the copy in Explorer for edits, then return to write the Prompt and run it. Copies include hidden files, `.git`, dependencies, and build output.
- **Resource initialization** — start from the selected local path or copy a registered Resource into a new Work directory.
- **Dual engines** — use the existing Copilot CLI runner or the official `@github/copilot-sdk`. CLI is the default.
- **Verified model choices** — Work creation/settings and Automation creation/edit share account-aware model availability. Disabled, not-enabled and account-unlisted models cannot be newly selected; stored values remain visible with a warning instead of being cleared. Auto remains available. Account metadata is cached briefly, with **Refresh models** to recheck; failed verification preserves unverified choices. This does not probe every model with a billable request.
- **Explicit Work execution settings** — configure engine, agent, primary and fallback models, context size, reasoning effort, permissions, and readable or raw JSON output per Work. Every Run freezes those settings for later inspection.
- **Runtime-specific permissions** — native CLI uses `--allow-all-tools` for Standard tools and `--allow-all` only when Full access was explicitly selected. It has no SDK permission callback or live approval UI; unsupported non-interactive requests fail visibly instead of escalating. SDK retains its existing approval/question/policy handling. Organization restrictions and MCP authentication are not bypassed.
- **Execution defaults** — set shared Work and Automation defaults in Settings; new items inherit them while existing saved settings remain unchanged.
- **Optional Work timeout** — Work runs default to no timeout, but each Work can set a 30–86400 second limit. Automation timeouts remain independently configurable.
- **Skill comparisons (opt-in UI)** — set `WORKBOARD_SHOW_SKILL_COMPARISON="true"` and restart to show the creation panel. It is hidden by default; existing results and experiment APIs remain available. Discover project Skills or add a local directory, freeze one resource snapshot, then run isolated copies with explicit `/skill-name` or automatic invocation.
- **Live and resumable runs** — stream output, cancel managed Runs, and resume the exact Copilot session in Windows Terminal from a Work card, Work details, or Run details. External Terminal Runs must be stopped in Terminal, not with Work Board's Cancel action. CaseIQ web Runs persist stop decisions before acceptance, retain their Session reservation until wrapper identity and exit receipts are verified, settle Run/Experiment/Work state atomically from verified receipts on recovery, and refresh missing Follow Up end-state baselines before the next Run. Detail-page status checks run independently of conversation and raw-output loading, including the first response, periodic polling, and tab focus. Activity-check failures stay visible and do not enable an unverified Resume.
- **Live elapsed time** — started `RUNNING` Runs update their duration every second in Work details, Run details, the Runs list and Automation history without fetching or refreshing the page just to advance the clock. Returning to the tab catches up to wall-clock time; finished Runs keep their recorded duration and queued Runs without a start time keep `-`.
- **MCP limitations remain explicit** — native CLI uses its own authentication, not Work Board's SDK Entra configuration. Real testing observed a successful protected MCP call in a new native session and an authentication failure on same-session resume; this split does not claim that limitation is fixed. Native errors remain in history/logs even if the CLI exits 0. SDK keeps its existing **Authenticate in Terminal** blocker, Reload/Verify controls and optional approved-host OAuth. See [MCP company-account authentication](#mcp-company-account-authentication).
- **Terminal history and settlement** — while Terminal runs, Work Board checkpoints history every minute and catches up on startup. A lightweight check looks for stopped sessions every two seconds; after at least two seconds of unchanged stopped history, the Run settles using its saved exit status or complete response evidence. **SYNCING** means settlement is pending and does not display the full Run timer. Closing a window alone does not mean success: unconfirmed outcomes remain light-green **TERMINAL** (`UNKNOWN`) and can recover on a later checkpoint. Resume and inline Follow Up may first settle a stopped parent, then recheck session locks, history, source state, and conflicting Runs. Token/model totals appear when Copilot persists usage events, typically at session shutdown.
- **In-app Follow Up, message queueing and SDK Steering** — active managed CLI/SDK Runs accept **Add to Queue**, while only an active SDK Run accepts immediate **Steer now**. After completion, Send Follow Up starts a linked Run. Each queued message inherits its parent's engine/session and sends only its own new text/files, without replaying the original Prompt. Waiting input is not displayed as already delivered; restored queued input uses execution time so it follows the predecessor's reply. Existing SDK acceptance/audit/Prompt repair and ambiguous-delivery safeguards remain intact, including repair of previously accepted historical CLI-wrapper records without transport replay. External Terminal ownership, other directory/session owners and session locks still block unsafe submissions. Same-request retries remain idempotent.
- **Refresh-stable input order** — if a pending Follow Up's original message is outside the latest history page, its saved input stays before subsequent replies at its submission time instead of moving to the bottom. Loading Earlier replaces that placeholder with the original message without duplication.
- **Quiet Windows background execution** — background CLI lookup and managed runtime startup keep their console windows hidden. Live Steering sends over the existing runtime connection. Explicit Open Terminal/Resume and Open VS Code actions still open their requested visible windows.
- **Default-on login autostart** — successful background start/restart registers current-user login startup on Windows, macOS, or Linux with systemd user services. Explicit background stop removes registration; `WORKBOARD_AUTOSTART=false` disables it. See [login startup and recovery](#start-automatically-after-login).
- **Native CLI runtime** — CLI Work Runs spawn the installed executable with `-p`, native attachment arguments and `--session-id` / `--resume`; they do not create an SDK client, controller or RPC connection. Text and streamed JSON output, native process metrics, session history, model fallback and completion checks are retained. Cancellation/timeout stop the owned process tree, not unrelated sessions. SDK Runs continue through the existing SDK runner. A CLI process exit code is not proof that every MCP tool succeeded.
- **Session compatibility repair** — read legacy Copilot permission events during history synchronization and safely upgrade them before Resume, with an atomic backup and active-process protection. Periodic reads never rewrite Copilot history.
- **Portable results** — every Work, Experiment, terminal-resume, and Automation run writes `result.md`, `transcript.jsonl`, `diff.patch`, `run.json`, `stdout.log`, and `stderr.log`.
- **Background system notifications** — receive host OS notifications for successful, failed, or timed-out Work and Automation Runs even when every browser tab is closed. Windows toasts use the Work Board name and green icon, with a compact status/name/metrics layout. Select one to open its Work; standalone Automations open their Run. Experiments notify once and link to their Work. Configure or test notifications in Settings.
- **Archive without deleting** — completed Work and Automations can be archived and restored while keeping directories, sessions, and history.
- **Missing-directory auto-archive** — a confirmed missing Work root on this host moves its card to Archived on list load or within the 30-second background scan. The drive/share root must remain accessible. Active Runs, Terminal ownership, access errors, missing child files, unavailable symlink targets, and foreign/unknown hosts are not treated as deleted folders. History is retained and the missing directory is never recreated; restore manually after recovering the folder.
- **Automations** — existing manual, cron, signed GitHub webhook, and token-authenticated API triggers remain compatible.
- **Inline Resources** — select, add, edit, or remove an Automation Resource directly in New Automation; there is no separate Resource workspace to manage.
- **Light and dark themes** — follow the operating system on first use, then persist an explicit theme selected from the navigation bar.

## Tech stack

Next.js 16 (App Router, Turbopack) · React 19 · TypeScript · Tailwind CSS v4 · dnd-kit · Prisma 7 + SQLite · GitHub Copilot CLI + Copilot SDK · Vitest · Auth.js with Microsoft Entra ID.

## Work directory layout

```text
my-work/
├── PROMPT.md
├── project resources...
└── .workboard/
   ├── index.json
   ├── works/<work-id>.json
   ├── attachments/<work-id>/<message-id>/
   │   ├── manifest.json
   │   └── <file-id>-<safe-name>
   ├── outputs/<run-id>/
   │   ├── result.md
   │   ├── transcript.jsonl
   │   ├── diff.patch
   │   ├── run.json
   │   ├── stdout.log
   │   └── stderr.log
   └── variants/<work-id>/<experiment-id>/...
```

`.workboard/` is excluded when Work Board copies a Work, preventing recursive copies. It is otherwise ordinary, inspectable local data and should be included when backing up the Work.

Message attachments remain under the **owning Work**, even when its resumed Run executes in another directory. Prompt and Run/Steering snapshots retain attachment references; managed CLI and SDK sessions receive actual file attachments, not just path text. Accepted files are not automatically deleted, including files saved before a later send failure, so back up the attachment directory together with SQLite and session history. Attachments are excluded from managed Git snapshots and Work/experiment copies with the rest of `.workboard/`; they are not executed, unpacked, installed, or imported as skills.

Conversation attachment links are authenticated and Work-owner scoped. Sniffed PNG/JPEG/GIF/WebP images can display thumbnails and open in a new tab; other formats download without active HTML/SVG execution. The attachment download route handles the full accepted 25 MiB size; the ordinary Work-file preview limit remains 16 MiB. Model support for images/documents varies: transport acceptance is not proof that the selected model understood the file. Terminal-owned and disconnected legacy sessions remain read-only.

**Upgrade and backup:** apply the [attachment metadata migration](prisma/migrations/20261023080000_work_message_attachments/migration.sql) before starting the updated application, then rebuild/restart the serving Release. It adds nullable attachment metadata to Run and Steering history without requiring attachments on older records. Back up the Work directory (including retained attachments), the configured SQLite database and app `data/`, and Copilot session history under `COPILOT_HOME` (default `~/.copilot`). Updating source or enabling an autostart flag alone does not perform this upgrade.

## Getting started

### Prerequisites

- Node.js and npm (Node.js 24 LTS recommended)
- The [GitHub Copilot CLI](https://github.com/github/copilot-cli) (`copilot`) installed and authenticated (interactive `/login`, or a `GH_TOKEN`/`GITHUB_TOKEN` env var with the "Copilot Requests" permission)
- `git` on your `PATH`
- Optional: a Microsoft Entra ID (Azure AD) app registration when sign-in is required — see [Authentication setup](#authentication-setup) below

### Configure the environment

Copy [`.env.example`](.env.example) to `.env` in the application root before using either development or Release commands. Leave both Microsoft Entra credential values empty for login-free local mode, or fill in both credentials and `AUTH_SECRET` to require sign-in.

For [background Release commands](#run-the-release-in-the-background), login autostart defaults to enabled. Set `WORKBOARD_AUTOSTART="false"` before starting if you do not want a persistent login entry; this does not prevent manual startup.

### Run in dev mode

```bash
npm install
npm run quickstart   # generates the Prisma client, applies migrations, then starts `next dev`
```

Or step by step:

```bash
npm install
npx prisma generate
npx prisma migrate deploy
npm run dev
```

Open [http://localhost:3100](http://localhost:3100).

### Run a Release (production) build

Dev mode rebuilds on every request and isn't meant for long-running/scheduled use. To run the optimized production build instead:

```bash
npx prisma migrate deploy  # only needed if there are new migrations
npm run build              # prebuild generates Prisma Client automatically
npm run start              # runs `next start -p 3100` — serves the build, no hot-reload
```

The `node-cron` scheduler starts automatically in both dev and production mode, as long as the process keeps running — see [Scheduling notes](#scheduling-notes) below.

### Run the Release in the background

The same commands work in PowerShell/Command Prompt on Windows and Terminal on macOS/Linux. The start command generates Prisma, applies migrations, builds the release, then launches Work Board detached from the terminal with output redirected to `data/`.

**Login autostart is enabled by default.** A successful background start/restart also registers startup for the current user on Windows, macOS, or Linux with a working systemd user manager. Set `WORKBOARD_AUTOSTART="false"` in `.env` before starting if you do not want this persistent login entry.

```bash
npm run background:start
```

The terminal can be closed after the command reports that Work Board started. Choose the command by its process and login-registration effects:

| Command | Application process | Login registration |
| --- | --- | --- |
| `npm run background:start` | Prepare and start the Release when stopped; reuse a healthy managed instance if already running | Reconcile with `WORKBOARD_AUTOSTART` after readiness |
| `npm run background:restart` | Stop, prepare, and start the updated Release | Reconcile after the new process is ready |
| `npm run background:start:fast` | Start the existing prepared Release without generation, migration, or build | Reconcile after readiness |
| `npm run background:restart:fast` | Stop and start the existing Release without rebuilding | Reconcile after readiness |
| `npm run background:stop` | Stop the managed process, if running | Remove the owned entry, even if already stopped |
| `npm run background:status` | Inspect managed PID and HTTP readiness | Report registration and configured intent |
| `npm run background:logs` | Read server and bootstrap diagnostics; leave the process running | No change |

Use the full `background:restart` after pulling code, changing dependencies, or adding migrations. Preparation generates Prisma, applies pending migrations, and builds the Release; the fast commands require those steps to have been completed already.

**After upgrading Node.js:** SQLite's native binary must match the new Node ABI. If startup reports `ERR_DLOPEN_FAILED` or a `NODE_MODULE_VERSION` mismatch, wait for active Runs to finish and stop the managed server, then run `npm rebuild better-sqlite3 --foreground-scripts` and a full `npm run background:restart`. If npm reports that the install script was blocked, review the installed package and run `npm install-scripts approve better-sqlite3` before rebuilding. npm 12 records a version-pinned `allowScripts` entry in `package.json`; approve only the required package, not all scripts. A successful rebuild message does not confirm repair if npm also reports that the package's script was blocked.

Background startup and status require HTTP 200 from `/api/health`. This uncached, public endpoint returns only `{"status":"ok"}` in both login-free local and Entra modes; it checks HTTP serving, not database or external-service availability. Authentication endpoints remain disabled (HTTP 404) in local mode and are not used for readiness.

### Start automatically after login

After registration, the current user's next login starts the prepared Release without opening a terminal or browser. Login startup never installs dependencies, rebuilds, migrates the database, or submits a new Copilot instruction.

Login startup allows up to **120 seconds** for HTTP readiness, giving cold module loading and startup recovery time to finish while the machine is busy signing in. Manual start/restart retains its 15-second readiness deadline. Console `Ready` output alone is not sufficient: the server must return HTTP 200 from `/api/health`. A failed login launch is stopped and reported in the bootstrap log; registration remains available for the next login.

Configure the policy in the application-root `.env`:

```dotenv
WORKBOARD_AUTOSTART="true"
```

**Default-enabled does not mean registered on checkout.** Create the login entry through a successful background start/restart or `autostart:sync`. Plain `start`, `dev`, `quickstart`, `build`, and dependency installation do not register login startup.

- **Start/restart:** reconcile login registration after the process is HTTP-ready, including when the exact same managed checkout is already running.
- **Stop:** `npm run background:stop` stops the managed process **and removes its owned login entry**, even if the process is already stopped or its PID state is stale. It does not change `.env`. A later successful background start/restart can register it again.
- **Disable:** set `WORKBOARD_AUTOSTART="false"`. An existing login launcher rereads the checkout's `.env` and skips startup on the next login. To remove registration immediately without stopping a running server, use `npm run autostart:sync`.
- **Re-enable:** set the flag to `true`, then use a background start/restart or `npm run autostart:sync`. Changing the file alone cannot recreate an entry previously removed by stop/remove.
- **No watchdog:** intentional stops and process exits are not immediately restarted. There is no KeepAlive/Restart policy.

Inspect or manage login registration separately from application process state. These commands **do not start, stop, or restart the web application**:

| Command | Effect |
| --- | --- |
| `npm run autostart:status` | Show configured intent, actual registration, checkout ownership, and entry/log paths |
| `npm run autostart:sync` | Apply the policy: register for true/default, or remove registration for false |
| `npm run autostart:remove` | Remove owned registration regardless of the flag, including an invalid value |

Missing or empty `WORKBOARD_AUTOSTART` means `true`; `true`/`false` are case-insensitive and whitespace is ignored. Other values are errors, but cannot prevent explicit stop/remove. The app-root `.env` takes precedence over an inherited value for this flag; other runtime variables retain normal environment-over-dotenv precedence. There is no configuration watcher, and changing the flag does not kill the running server.

Registration and process success are reported separately. If the server starts but registration fails, it stays running and the command reports an error; fix the cause and retry `autostart:sync` rather than rebuilding. If stop cannot remove registration or stop its managed process, it attempts both operations and reports the partial failure. Never force-kill an unrelated listener or reuse a PID belonging to a different process.

After reboot, Windows can assign the previously recorded Work Board PID to an unrelated process. Login/manual start and status compare process creation identities: when this checkout's recorded instance is provably gone, they discard only its stale PID record, never signal or adopt the PID's new owner, and check that the port is free before starting the prepared Release. Missing creation evidence, changed checkout ownership, and process-inspection failures still fail explicitly. Explicit stop and identity changes during readiness checks retain their stricter refusal behavior. A bootstrap error containing `PID ... is not this checkout's managed process instance` on older scripts can be this stale-record bug, not a missing login entry; update the scripts and invoke the existing login launcher or `background:start:fast`. No build, migration, credential reset, or system-process termination is needed for this recovery.

On older script versions, `Cannot inspect the current-user Work Board Run entry` can be a Windows PowerShell 5.1 serialization defect rather than an access denial: a missing Run value becomes `$null`, and `ConvertTo-Json` emits no text for a bare null. Updated scripts use a validated object envelope so a missing entry is reported as **absent** while permissions, execution failures and malformed responses still fail explicitly. Read-only `autostart:status` does not create the entry. Updating these scripts needs no application restart; only run `autostart:sync` when you intend to change this checkout's current-user registration, after addressing any remaining WSH/ACL/policy errors.

#### Platform requirements and recovery

- **Windows:** a checkout-specific `workboard-<id>` value under `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run` invokes an owned JScript launcher through Windows Script Host with its window hidden. No administrator rights or VBScript are needed. WSH must be enabled by policy; the Run command must fit its 260-character limit, and the launcher location cannot contain `%`. Windows may delay login items. The helper and `bootstrap.log` live under `%LOCALAPPDATA%\WorkBoard\autostart\workboard-<id>`.
- **macOS:** a current-user `com.workboard.<id>.plist` in `~/Library/LaunchAgents` starts in the GUI login session, without KeepAlive, and ends at logout. `launchctl` must be available in that user's GUI session. Bootstrap logs live under `~/Library/Application Support/WorkBoard/autostart/workboard-<id>`.
- **Linux:** a `workboard-<id>.service` in `${XDG_CONFIG_HOME:-~/.config}/systemd/user` is enabled for the user manager, with no Restart policy. A working `systemctl --user` session is required; non-systemd environments, containers without a user manager, and WSL-specific startup are not supported. Linger is not changed: an already enabled linger policy can start the user manager at boot rather than first login. Inspect pre-Node failures with `journalctl --user -u workboard-<id>.service`; additional metadata/diagnostics live under `${XDG_STATE_HOME:-~/.local/state}/workboard/autostart/workboard-<id>`.

Native definitions contain absolute executable/checkout paths and a non-secret executable search path, not copies of tokens, database credentials, or the complete shell environment. Keep the checkout and recorded Node/tool paths available; after moving the checkout or changing Node installations, remove the old registration and reconcile from the new location. Registration refuses redirected, foreign, or externally changed owned files rather than overwriting them.

If Node or the checkout was removed and application commands cannot run, use the native entry location/ID printed by `autostart:status` to disable/remove **only that checkout's entry**. On Windows inspect the helper's `bootstrap.log`; on macOS inspect its bootstrap log/LaunchAgent; on Linux inspect the user journal/unit. Do not remove other login items or system-wide services.

System notifications are emitted by this background process, not by the browser. Closing every browser tab does not stop Run execution or notification dispatch, but does not answer pending SDK approvals/questions either; reopen the page when a Run needs human input. Notifications appear on the machine running Work Board and require notifications enabled in Settings, an interactive desktop session and OS notification permission; Do Not Disturb/Focus settings may hide the toast. Successful, failed and timed-out Runs are eligible; cancelled Runs do not send a completion notification. Stopping the server or suspending/shutting down the machine prevents live dispatch. Delivery is at-most-once: a claimed notification is never repeated after restart.

On Windows, the first notification prepares a current-user, installation-specific Work Board identity and Start menu notification shortcut. It needs no administrator rights and does not create a login/startup entry. Keep `scripts/workboard-notify.ps1`, `scripts/notification-shortcut.cs`, and the two `public/workboard-notification` icon assets with the installed application. Identity metadata lives under `%LOCALAPPDATA%\WorkBoard\Notifications\WorkBoard.Desktop.<id>`; only matching owned metadata/shortcuts can be updated or removed. If setup is denied or these artifacts were changed externally, the failure is reported rather than falling back to SnoreToast branding.

Windows controls the native notification frame, fonts, and light/dark appearance; the web site's CSS cannot override them. Work Board supplies its app name, green icon, bounded Work name, and accurate short metrics. The notification itself carries an HTTP(S) link, so selecting it works after the sender helper exits; it does not require an open browser tab or start a new Run. A Work-linked Automation or Experiment opens the corresponding Work; a standalone Automation opens its Run. The test notification opens Settings. Links use the `AUTH_URL` origin, defaulting to `http://localhost:3100`; configure a browser-reachable HTTP(S) root URL without credentials, query, or fragment. If the server is stopped or sign-in is needed, normal browser/authentication behavior applies.

“Submitted” means Windows accepted the notification, not that the user saw a banner. Focus Assist, Do Not Disturb, and per-app OS policy may suppress it. Settings exposes native setup/submission errors; notifications already claimed are not silently replayed. Previously issued SnoreToast notifications are not updated retroactively. macOS/Linux retain their existing notification adapters and platform requirements; Windows branding/activation behavior is not a cross-platform guarantee.

## Authentication setup

Work Board chooses its authentication mode from the two Microsoft Entra environment variables:

- **Login-free local mode:** leave both `AUTH_MICROSOFT_ENTRA_ID_ID` and `AUTH_MICROSOFT_ENTRA_ID_SECRET` empty. All Next.js entrypoints bind to `127.0.0.1`, requests must use a loopback host, and data is owned by a persistent `workboard-local-user` database record. `AUTH_SECRET` is not required.
- **Microsoft Entra mode:** set both variables and `AUTH_SECRET`. The existing Microsoft sign-in and per-user ownership behavior remains enabled. Setting only one Entra variable is rejected at startup.

Local and Entra users have different owner IDs, so switching modes does not merge or expose one mode's Works, Automations, tokens, or settings in the other mode.

To configure Microsoft Entra mode:

1. **Create the app registration** (supports both work/school and personal Microsoft accounts):
   ```bash
   az ad app create --display-name "Work Board" \
     --sign-in-audience AzureADandPersonalMicrosoftAccount \
     --web-redirect-uris "http://localhost:3100/api/auth/callback/microsoft-entra-id" \
     --enable-id-token-issuance true
   ```
2. **Create a client secret** for the app you just created (use its `appId` from the previous step's output):
   ```bash
   az ad app credential reset --id <appId> --display-name "workboard-nextauth" --years 2
   ```
3. **Create a service principal** so consent/sign-in works:
   ```bash
   az ad sp create --id <appId>
   ```
4. **Add the env vars** to `.env` (see the table below) using the `appId` and secret from steps 1–2, plus a freshly generated `AUTH_SECRET`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
5. For a non-localhost deployment, add its callback URL (`https://<your-domain>/api/auth/callback/microsoft-entra-id`) as an additional `--web-redirect-uris` entry on the app registration, and set `AUTH_URL` to that domain.

No `AUTH_MICROSOFT_ENTRA_ID_ISSUER` is set intentionally — omitting it makes Auth.js default to the `common` endpoint, which is required for personal Microsoft accounts (not just organizational ones) to be able to sign in.

### MCP company-account authentication

**Known authentication limitations:** the runtime split is not an MCP authentication fix. Native `copilot -p` uses CLI-owned authentication; real testing observed a successful protected MCP call in a new session and `requires authentication` during `--resume`. SDK still needs an approved host registration for built-in Entra sign-in/renewal, and Terminal-cache reuse is not guaranteed. Native tool errors remain visible even when the process exits 0. Configuration lists, loaded tool names and process exit codes do not prove protected MCP access.

#### SDK without approved host registration: Terminal diagnostic fallback

The following panel and fallback steps apply only to SDK Runs. Native CLI Runs have no SDK MCP panel; inspect their native history/logs and use Terminal when an interactive CLI flow is required. No App registration or SDK-specific Client ID is injected into native CLI execution.

1. Open a local Terminal in the same Work directory and run `copilot`. Do not replay or resume a task solely to authenticate.
2. Use `/mcp`, select the affected server and complete Microsoft sign-in with the company account. Confirm the connection in Terminal.
3. Return to the active SDK Work's runtime panel and select **Reload native MCP**.
4. If the server becomes **connected**, use **Verify tools** to check actual App access. Terminal credentials may not be reusable by the App host. If it still needs authentication, continue using that MCP in Terminal; do not assume login succeeded in the App.

Without an approved host registration, the SDK panel uses Terminal-only authentication for every third-party `needs-auth` server from the first response. It does not first display Sign in or require a failed OAuth attempt. The backend rejects unsupported login requests before OAuth; connected tools retain Verify tools. Native CLI Run requests are rejected by the SDK-control API rather than attaching a hidden bridge. This does not bypass tenant policy, consent, user permissions or network restrictions.

#### Optional SDK configuration: an approved native host registration

This is separate from signing in to the Work Board website above. Local loopback mode can remain enabled while MCP servers authenticate the user's company account. An account identifies the user; an Entra Application (client) ID identifies Work Board, the application requesting access. Do not copy Copilot's, Azure CLI's, VS Code's or another application's client ID.

1. Obtain an approved **Work Board public-client application registration** in the appropriate company tenant. Register it as a mobile/desktop application, not a confidential web client. Do not create a client secret for this flow or grant broad permissions as a shortcut. Tenant policy may require an administrator to approve registration or the specific resource consent.
2. Configure the registration for the native authentication flow. Windows WAM requires `ms-appx-web://microsoft.aad.brokerplugin/{client_id}` in the application registration; see [Microsoft's WAM registration guidance](https://learn.microsoft.com/en-us/entra/msal/dotnet/acquiring-tokens/desktop-mobile/wam#redirect-uri). If using a browser-based native fallback, configure its required loopback redirect as documented for that flow rather than the website's Auth.js callback.
3. Set the **public** Application (client) ID in the server's `.env`, or its environment:
   ```dotenv
   WORKBOARD_COPILOT_ENTRA_CLIENT_ID="<your-work-board-public-client-application-id>"
   ```
   The environment takes precedence over `.env`. Whitespace is trimmed; malformed IDs fail before an SDK runtime opens, not native CLI execution. Leaving the setting empty does not enable SDK Entra host authentication or change website login mode.
4. Build updated code and restart Work Board. Later ID changes require restarting the server and opening a new managed runtime; reloading MCP alone cannot change an already-connected host's registration.
5. In an active managed Work's runtime panel, select **Sign in** for the MCP server requiring authentication, then complete the native Microsoft sign-in/consent using the company account. Work Board does not collect the account password, client secret or tokens. The native runtime chooses the requested resource from the MCP service, not from this application ID.
6. Confirm the MCP becomes **connected**, then use **Verify tools** to perform a real `tools/list`. A completed login RPC, accepted configuration handshake or cached browser session alone is not proof of authenticated MCP access. Tenant policy, missing consent or a cancelled/busy Microsoft sign-in may still prevent access.

This uses the supported [`CopilotClientOptions.entra` contract in SDK 1.0.27](https://github.com/github/copilot-sdk/blob/v1.0.27/nodejs/src/types.ts), which sends the registration in the runtime connection handshake. No private RPC methods or modifications to the SDK/runtime are required. Registration creation and tenant/admin consent are never automatic.

## Scheduling notes

Scheduled tasks are driven entirely by the Node.js server process (`instrumentation.ts` → `node-cron`), not by the browser — a task will still fire on schedule even if no browser tab is open. What _does_ matter is keeping the server process itself alive continuously:

- Don't let the machine sleep/hibernate while relying on schedules (suspends all timers). While the server is running, Work Board automatically manages idle-sleep prevention on Windows (via Win32 `PowerCreateRequest` / `SetThreadExecutionState`) and macOS (via `caffeinate`). On Windows Modern Standby (S0) devices, display + execution keep-awake is automatically elevated only while one or more Runs are actively executing (with an automatic `<= 15%` low-battery release on DC power) and cleared as soon as all Runs finish so the display and system can sleep normally while idle; configure `CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS` (`true` | `ac-only` | `false`) or set `CODEBOARD_PREVENT_SLEEP=false` to disable sleep prevention entirely. On Linux, configure sleep inhibition at the OS/service level.
- Use the background commands for terminal-independent operation and default current-user login startup. This is not a crash-restart supervisor or a system service: it does not start before login (except existing Linux linger behavior), and explicit background stop removes login registration.
- There's currently no "catch up on missed runs" — if the process was down when a scheduled time passed, that run is simply skipped.

### Run concurrency

`RUN_CONCURRENCY="5"` in `.env` allows at most **five queued Runs to execute simultaneously in one Work Board server process**; additional Runs wait. Work and Automation execution share this queue. Same-key jobs stay serialized, and an exclusive "wait for previous Runs" job can reduce actual concurrency.

There is currently **no hard-coded upper limit or strict input validation**. Use a positive integer only: zero, negative or non-numeric values can prevent the queue from starting jobs. A value such as `8` raises the cap to eight; it does not guarantee that the host or Copilot/MCP services can sustain that load. The default is `5`; adjust it according to CPU, memory, token usage and service throttling. This setting does not cap subagents/tool requests within a Run or Copilot sessions opened manually in Terminal.

Restart Work Board after editing the value:

```powershell
npm run background:restart
```

## Configuration

| Env var                           | Purpose                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| `RUN_CONCURRENCY`                 | Maximum concurrent queued Runs per server process; default `5`. Use a positive integer and restart after changing it. |
| `DATABASE_URL`                    | SQLite connection string, defaults to `file:./dev.db` (see `.env`)                            |
| `GH_TOKEN` / `GITHUB_TOKEN`       | Optional PAT for headless Copilot CLI auth (needs "Copilot Requests" permission)              |
| `WORKBOARD_COPILOT_ENTRA_CLIENT_ID` | Work Board's own Entra public-client Application ID for native MCP company-account sign-in and renewal. No secret required; separate from website login. Restart to apply. |
| `SUPPORTIQ_TSE_USERNAME`          | Optional preferred TSE UPN when multiple TSE accounts are signed into Windows Account Manager for `scripts/supportiq-mcp-bridge.mjs`. |
| `AUTH_MICROSOFT_ENTRA_ID_ID`      | Optional client ID; leave this and the client secret empty for loopback-only local mode       |
| `AUTH_MICROSOFT_ENTRA_ID_SECRET`  | Optional client secret; must be set together with the client ID                               |
| `AUTH_SECRET`                     | Random Auth.js session secret; required when Microsoft Entra mode is enabled                  |
| `AUTH_URL`                        | Browser-reachable deployment root (e.g. `http://localhost:3100`), used for OAuth callbacks and native notification links; notification targets use its HTTP(S) origin. |
| `AUTH_TRUST_HOST`                 | Set to `true` when running behind a reverse proxy or on a non-standard host/port              |
| `CODEBOARD_PREVENT_SLEEP`         | Set to `false` to disable automatic Windows/macOS idle-sleep prevention                       |
| `CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS` | Windows Modern Standby display-awake policy during active Runs: `true` (default, auto-releases at ≤15% battery), `ac-only`, or `false` |
| `WORKBOARD_AUTOSTART`             | Default `true`; register current-user login startup on successful background start/restart. Explicit background stop removes registration; `false` permits manual startup without login registration. |
| `WORKBOARD_SHOW_SKILL_COMPARISON`  | Default `false`; set to `true` and restart to show the Skill comparison creation UI on non-archived Works. Hides only the builder and its initial Skill scan, not results or APIs. |
| `WORKBOARD_ENABLE_LOCAL_TERMINAL` | Allow a trusted non-localhost request to open Windows Terminal on the server; default `false` |
| `WORKBOARD_ALLOWED_GIT_HOSTS`     | Optional comma-separated allowlist of remote Git hostnames (e.g. `github.com,.azure.com`) enforced when cloning/detecting `GIT_URL` repositories |
| `WORKBOARD_ALLOW_PRIVATE_GIT_REMOTES` | Set to `true` to allow private/loopback `GIT_URL` remotes and HTTP redirects (disabled by default for SSRF protection) |
| `WORKBOARD_ALLOW_INSECURE_HTTP_GIT` | Set to `true` to allow plain `http://` Git remotes (disabled by default; `https:` and `ssh:` only) |
| `WORKBOARD_ALLOW_UNC_PATHS`       | Set to `true` to permit UNC network paths (`\\server\share`) for local Works/Repos (disabled by default) |

Application-local state — SQLite (at the configured `DATABASE_URL`), compatibility logs, terminal launch metadata and auto-cloned Resources — lives with the app, normally in `dev.db` and `data/`. Work prompts, experiment copies, results and retained message attachments live in each Work directory. Copilot conversation history is separate, under `COPILOT_HOME` (default `~/.copilot`); preserve all of these locations when backing up.

## Operational boundaries

- Work Board is designed for one trusted machine and one Next.js server instance. Queue state is recovered after restart, but there is no distributed lock for multiple application replicas.
- Running two agents directly in the same directory is allowed and clearly marked unsafe: file changes and diffs may be mixed. Use the numbered-copy option or Skill variants when result attribution matters.
- Full copies can be large because they intentionally include dependencies, build output, hidden files, and Git metadata. Check available disk space before large comparisons.
- Windows Terminal resume is only offered for sessions created on the same host. Remote deployments should leave local terminal launch disabled.
- Minute history sync requires the Work Board server to remain running on the same host. It tracks registered Terminal Runs, not every session in a directory. Completed Run history is frozen; resume through Work Board to register another Run. The VS Code button currently opens the directory only, without native Chat session handoff or a new Run.
- Apply new migrations before starting the updated server. Stop the previous server first: periodic history sync replaces callback token/expiry columns in `TerminalLaunch`. Existing Runs and launch records are preserved. A running session launched by an older script can still be recovered from its saved exit code/history, even though its old callback no longer exists.
- Work processes receive an environment allowlist. Auth.js, Entra, and database secrets are not forwarded to Copilot.
