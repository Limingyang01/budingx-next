# budingx

On macOS, grant Accessibility and Screen Recording to the app running budingx. Input may also require permission to post events. A title wait can inspect the selected background window without activating it. Only a uniquely identified, registered and authorized app can be started in the foreground. The release helper supports Apple silicon and Intel Macs running macOS 15 or later.

This README describes budingx **0.13.5**. Computer Use supports Windows and macOS 15+ with the same CLI commands, permission panel and tools, so users do not need to know which platform is being controlled. Windows uses the locally maintained engine built from a source port of dsh-computer-use-win 0.6.11; macOS uses a private helper compiled from the locally vendored Peekaboo automation core source snapshot. Neither backend needs an external upstream package, repository checkout, Python, Swift or compiler at runtime. See src/computer/macos/engine/PROVENANCE.md, dist/computer/engine/PROVENANCE.md and the accompanying licenses. Computer Use is exposed as ordinary tools (`Computer` plus `computer_*` native tools when the engine is ready and an application is authorized), not as a hidden turn selected by keywords. The model decides from the user request and tool descriptions whether to call them and can combine them with other tools in the same conversation. Use /computer-permissions to enable access to an application; /computer <task> remains an optional convenience command. Tool results, screenshots and UI trees are ordinary conversation context and follow the session's normal history rules. The permissions page lists all recognized apps with allowed apps first. Use the arrow keys or PageUp/PageDown to navigate, Space or Enter to toggle access, p to enter a local application path (.exe on Windows, .app on macOS) and g to toggle Computer Use. Interactive first use asks before granting access. The built-in engine supports turn-only grants too. Computer observe can locate one authorized application, activate it if needed, and return a snapshot in a single call. Ambiguous matches require selection. The status line shows model request progress and elapsed time. Prefer element IDs. Use coordinateSpace=image for points on the latest screenshot or screen coordinates for OCR (physical pixels on Windows, logical points on macOS). An omitted vision flag uses the screenshot channel default; explicitly disabling vision also disables screenshots. Clipboard paste keeps the reference single-call unverified receipt; there is no extra OCR or second model readback request. Treat an unconfirmed receipt as "observe the application before deciding the next action", not as a failed or globally locked operation. An action with a confirmed refusal before dispatch (BUDINGX_COMPUTER_015) can be corrected after re-observing. The same tool-call id cannot be replayed; independent repeated actions need fresh observation, and the next write after an unconfirmed or partial action requires a fresh observation. Moving, closing or opening a dialog ends the old observation and may return the action receipt with reselectionRequired. Old legacy ~/.budingx/computer/unconfirmed.json markers are ignored and never read, changed or auto-deleted; /computer resolve only explains this. New sessions and tasks are independent. The built-in engine captures only window surfaces. Batch execution is unavailable. Computer observe can start a uniquely identified, authorized app using its registered entry without model-specified paths or arguments. Computer tool spans keep metadata-only tracing with model outcome, execution receipts and stop source; ordinary chat tracing follows existing settings. Ordinary mouse movement or unrelated keys never stop the task; Esc, the stop button, revocation and host cancellation do. Desktop tool calls stay in ordinary history, so a later message such as "再发一条，主要介绍一下你自己" naturally sees the previous goal, recipient and result without a keyword whitelist or hidden continuation. Clear, resume and other session operations follow the normal history rules. The desktop must stay unlocked; macOS also requires Screen Recording and Accessibility permission for the terminal or editor that runs budingx (and Event Synthesizing for some input routes). On macOS, use the on-screen stop button or /computer stop to interrupt desktop actions. Validation status and limitations are recorded in the repository SP013 test reports. Use /browser for isolated Chromium tasks and /team for background coding agents.

Set `BUDINGX_BROWSER_EXECUTABLE` for a nonstandard browser installation. Screenshots, downloads, and their manifest live under `~/.budingx/browser/`. Use `/browser diagnostics` to inspect page errors. Leaving full auto mode closes browser sessions.

On Windows, Computer Use can follow a verified foreground dialog and return to its owner in the same authorized process. A window change invalidates previous coordinates. If a window changes during capture, the tool can retry the observation once. Clicks and keystrokes are never replayed automatically.

With Computer Use enabled in full auto mode, a single chat or `/browser` request can combine browser work with authorized desktop applications. Request a visible browser for desktop interaction. Use `expectDownload: true` on the export click or keypress. Only the authorized isolated browser can return a matching download receipt. Check `/browser downloads` for the current tab and use the verified path from this call. Dynamic Blob exports and ordinary XLSX workbooks are supported. Direct HTTP downloads omit cookies by default. Use `useSession: true` for a same-origin link that requires the isolated session's login.

Teams are discovered from the user-wide `~/.budingx/teams` directory, including from another workspace. The agent can list existing teams and reuse a matching team by ID. Deleting a team previews member and review worktrees before confirmation. If the team is open, confirm closing it first. A local team whose owner process has exited can be closed without restarting its members.

`/team` manages background team members, shared tasks with leases, worktrees, and reviews. Use `/branch` to fork a session, `/rename` to title it, and `/resume` to search saved conversations. `/export --format markdown` includes attributable file changes. Ctrl+S stashes the current draft. Ctrl+O opens the transcript and Ctrl+E expands it. `/tasks` manages this session's background processes and subagents, `/worktree` manages its linked checkout, and `/mcp` manages stdio and remote connections. Agent completion summaries scroll with their tool results. Token counts use K/M abbreviations. `/compact` shows progress and clears the old context percentage on success. The next model-reported prompt usage refreshes it. Markdown tables align their columns, wrap long cells and stack fields when the terminal is too narrow.

New original contributions are source-available under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). Existing MIT contributions and third-party components retain their own terms.

An independent terminal agent for OpenAI-compatible APIs. **0.9.1 (SP009 patch)**: the interactive loop no longer stops at a fixed turn count (headless gains an optional `--max-turns`), the context window is resolved per model with a custom field for custom models, auto-compaction is on by default and summarizes with the model, subagents have no default token budget and render their terminal notification as a system message, and skills gain user/project/bundled levels plus `/skillify` and `/reload-skills`. **0.9.0 (SP009)** was published via [GitHub Actions run #45100998785](https://github.com/Limingyang01/budingx-next/actions/runs/45100998785) from source `aecd8b7`. 0.9.0 adds distribution and release engineering: a triggering skill no longer echoes its prompt into the conversation (the body reaches the model as a `<skill>` context block, the session shows only `/<skill>` and a one-line notice), `/export` lets you pick which saved session to export (picker in the interactive TUI, `--session <id>` elsewhere), full auto (full access) is no longer blocked by the workspace boundary while the read-only and allow-edits modes keep it and the data-root/credential floors still hold, and the maintainer tooling gains a testable publishing state machine, channel/failure classification, an upload-result resolver, version consistency checking and real npm install/upgrade/uninstall/rollback gates. It builds on 0.8.0 (SP008), which added a `budingx serve` host entry with in-process / stdio / WebSocket transports, a versioned NDJSON host contract, single-writer session ownership with takeover recovery, concurrent-safe shared config and history, and MCP/hooks shared with the interactive TUI in the same process. It builds on 0.7.0 (SP007, published via [run #27](https://github.com/Limingyang01/budingx-next/actions/runs/44921288352) from source `a8628b5`), which added subagent execution (Agent/TaskOutput/TaskStop, /agents, agent cards), multimodal context (image paste on alt+v/ctrl+v, path attachments, the terminal-independent `/image` command, PNG downscaling, image cache, capability-gated rejection), an Anthropic Messages adapter, tool search with deferred loading, runtime diagnostics (/status, /stats, /doctor) and an evaluation-regression runner under scripts/eval/. It builds on 0.6.0: the four-zone terminal layout with frame-diff rendering, a keybinding system, a configurable status line, project instructions, skill discovery, MCP tools, controlled hooks, web fetch, and a headless CLI (text/json/stream-json), plus a command registry with `/init`, `/btw`, `/worktree`, `/tasks`, `/mcp`, `/skills` and `/export`. It keeps session transcripts and recovery, context compaction, project and session memory, approval previews, and session undo.

## Install

Requires **Node.js >=22.18** and npm. Bun and a running desktop app are not required.

```powershell
npm install -g budingx
budingx --help
```

Upgrading (`npm install -g budingx@latest`) replaces the program files only; the configuration, credentials, sessions and memory under `~/.budingx` stay untouched and remain readable, and an outdated configuration is migrated in place with a backup while unknown fields are preserved. Uninstalling (`npm uninstall -g budingx`) removes the program and keeps `~/.budingx`; remove that directory yourself if you want the data gone. A previous release can be installed again (`npm install -g budingx@0.8.0`); Node.js >= 22.18 is still required and the data format stays forward compatible.

## Configure and run

For local source testing only, the repository's `npm run start` reads the optional root `.env.e2e.local` through Node's native env-file flag. Existing process variables take precedence. It does not persist profiles or print keys. The installed `budingx` command and build/release flows do not auto-load this file; configure real environments explicitly. E2E budget/request fields do not limit interactive chat usage.

In PowerShell, set your own API endpoint, model and key. Use a trusted HTTPS endpoint; HTTP is permitted only for explicit localhost/loopback development endpoints.

```powershell
$env:BUDINGX_BASE_URL = "https://api.openai.com/v1"
$env:BUDINGX_MODEL = "YOUR_MODEL_NAME"
$env:BUDINGX_API_KEY = "YOUR_API_KEY"
budingx
```

These are placeholders. Never commit real keys or place them in command arguments. Only BUDINGX\_\* variables are read; the client does not discover keys or configuration from other tools.

```powershell
budingx --model YOUR_MODEL_NAME --base-url https://YOUR_PROVIDER/v1
budingx --prompt "Hello" --timeout 120000
```

The base URL is the provider API prefix; the client appends /chat/completions. The provider must return text/event-stream SSE and a [DONE] terminator.

Configuration priority is **CLI arguments > BUDINGX\_\* environment > stored profile**. The 0.1.1 environment and flag usage stays intact.

## Model profiles

Run `/models` to open the manager. The cursor selects a row; Enter switches profiles and S sets the startup default without switching. The header shows the active model and any CLI or environment override. An override marks a saved row only if its model, endpoint and protocol match uniquely. A display match never selects credentials.

Use N for a new profile, E to edit, D to delete, or A to add another model with the selected profile's saved endpoint and key. T sends a real chat probe and, when enabled, a tool-call probe; these may incur usage charges. O appears only for unused keys and requires confirmation before cleanup.

Choose a provider template, paste an API key into the hidden field, and press Enter to load model IDs. Custom accepts a compatible base URL and a manually entered or discovered model ID. Save retains the profile. Save and use also selects it for the conversation. In 0.3.2, use Space to mark several discovered models before pressing Enter. They share one saved endpoint and key. Use A on an existing model to add another under its saved configuration. Editing a shared endpoint or key affects its group; deleting a model keeps the key until the last group member is removed. `/provider` has been removed in 0.3.1.

In piped input, `/models` lists profiles and `/model NAME` selects one. Interactive changes to profiles are available in the manager. See the repository's PRODUCT.md for examples and permissions.

## Teams

Type `/t` at the interactive prompt and select `/team` with the arrow keys. Press Enter to open the team list. Use `/help` to find the team command. The menu completes command names. Enter subcommands and their arguments directly.

In `/team`, press N to create a team and E to edit its name, member limit, concurrency limit, and optional token cap. A blank cap leaves the team budget unlimited. Use Enter to view members and tasks, U to use the selected team for this session, R to resume, C to close, and D to delete a closed team.

In the team overview, select a member and press S to stop it, W to reclaim its worktree, or V to reclaim its review checkout. Select a task and press X to cancel it or M to merge its verified result. Review the confirmation and press Y to proceed, or N or Esc to return. To explicitly discard pending changes during worktree removal, use `/team remove <member> --discard` or `/team remove-review <member> --discard` and confirm the preview.

List team tasks before delegating. Reuse an existing task ID for the same work, give distinct scopes their own titles, and have the assigned member claim the task before editing. The task board rejects duplicate active titles within a team after normalizing case, Unicode and whitespace.

## Commands

- /help — list commands, including /team. /bashes is an alias for /tasks and /quit is an alias for /exit.
- /config — show endpoint, model, key state (masked) and the configuration source
- /models — open the model manager (list profiles in a pipe)
- /model NAME — switch the model; the conversation is kept and the switch applies from the next turn
- /clear or /reset — clear the current conversation without changing its identity (input history and pending prompts remain)
- /new — start an independent session when idle; resume saved sessions with /resume (0.13.6 feature branch, not released)
- On the 0.13.6 feature branch, the footer shows the active model before reasoning effort. The manager distinguishes it from the startup default when command-line or environment settings override the profile.
- Windows turns combine actions with observations and guard against replaying unconfirmed text. BudingX ships the MIT-licensed DeepSeek CUA object API (Zod 4.6.6) and screenshot coordinate mapping. No DeepSeek Harness installation, account, CLI or service is required for desktop execution.
- /computer --auto <task> or --dry-run <task> — prefer verified Windows background edits or preview existing authorized windows without acting. Use -- before literal flags.
- /computer --quick screenshot or --quick scroll up/down — local capture summary or one confirmed Windows scroll on the observed window. No model call.
- /doctor computer — last desktop task metrics. The optional computer.json batchLimit is 2–20 (default 12); each action still counts against the task limit.
- /sessions — list sessions saved in the current workspace with session ID, title, updated time and turn count
- /resume SESSION_ID — restore a saved session from this workspace. Records without a saved workspace identity remain on disk. Unknown tool results are marked for review.
- /effort [low|medium|high] — choose a reasoning level or set it directly for the next request. Set `BUDINGX_CONTEXT_WINDOW` to show usage against the window next to the active level.
- /context — show context usage and budget: used tokens, limit, reserved output, compaction threshold and per-message cost
- /effort [low|medium|high] — show or set the reasoning effort (also shown in the status bar)
- /memory — show project and session memory entries; /memory PROJECT|SESSION add TITLE:BODY writes one entry
- /exit or /quit — exit

Version 0.3.4 displays user turns, elapsed time and completion time. After a successful reply, press Tab at an empty prompt to fill the suggested follow-up, then edit and press Enter.

Version 0.3.5 distinguishes submitted prompts from Markdown replies and displays completion times as secondary text. The status bar shows a short permission label and omits idle activity.

The active turn indicator sits above the input. Queued prompts appear below it. Tool rows use a pulsing theme dot while pending, a green dot on success, and a red dot on failure. A short result appears below the tool name.

## Keys

- Enter — submit; during a turn the input is queued and injected at the next safe boundary
- Esc — deny the visible approval and continue; otherwise interrupt the turn, recycle idle queued input, or cancel key entry
- Shift+Enter — insert a line break
- Shift+Tab — switch Allow edits and Full auto
- Mouse wheel or PageUp / PageDown — scroll the conversation in full-screen mode
- Ctrl+Home or Ctrl+Up — jump to the top of the full-screen conversation. Ctrl+End returns to the latest message.
- When there is scrollback, the upper input border shows Ctrl+Home at the bottom. The scroll indicator shows both shortcuts in the middle and Ctrl+End at the top.
- Drag over visible user or assistant text in full-screen mode, then press Ctrl+C or right-click to copy the highlighted text. Esc clears the selection. Screen line breaks are preserved.
- Ctrl+O — open or close transcript view with expanded tool results. Press / to search the conversation
- Ctrl+R — search input history and recall a draft
- Home / End or Ctrl+A / Ctrl+E — move to the start or end of the current input line
- Ctrl+C with no selection — interrupt a running turn. At an idle prompt, press twice to exit. If the session has saved messages, the terminal prints `budingx --resume <session ID>` before waiting for background cleanup.
- ↑ / ↓ — recall earlier input, select completions, or scroll a diff
- 1 / 2 / 3 — allow once, remember for this session, or deny a pending tool approval

Supported interactive terminals use the full terminal height and pin the prompt at the bottom. The tab title starts as `budingx` and takes a short label from the first substantive prompt. A filled dot signals an active turn, including when an approval is pending. `/clear` resets the topic. The status bar works even when the terminal suppresses tab titles.

A cancelled turn keeps the text that was already produced. A turn cancelled before any output returns the original request to the prompt. Failed turns leave the conversation unchanged.

## Workspace tools

A tool-enabled model can use `Read`, `Glob`, `Grep`, `Write`, and `Edit` in your working directory. Use `@path#L10-20` for a line range or `@"folder/file name.txt"` for a path with spaces. Tab completes paths.

`WebSearch` uses Bing's public search feed when `BUDINGX_TAVILY_API_KEY` is unset, and uses Tavily when the key is set. A tool-enabled model can request a search. Approval follows the permission mode: full access sends the query without prompting, while workspace-edit and read-only ask each time and can remember the choice for the session. Search returns up to five URLs and snippets. For multiple questions or a multiple-select question, confirm the answer summary with Enter. Press Left or Shift+Tab to return to the questions.

Interactive sessions default to Allow edits. Full auto (full access) also allows reading and writing paths outside the workspace; the read-only and allow-edits modes keep the workspace boundary. The `~/.budingx` data root and credential-shaped files stay off-limits in every mode, and writing inside `.git` still needs confirmation. Ordinary workspace writes run directly, and sensitive targets require approval. Use `/permission edit|full` or Shift+Tab to change modes. For an approval, use Up/Down to review the diff and 1 or 3 to allow once or deny. An approval shows 2 only when session memory is available for that operation. Use `/rules` to manage permission rules and `/denials` to inspect refusals.

Use `/diff` to browse session changes, individual turns, and Git working tree changes when Git is available. Use `/undo` to revert the latest change group or `/undo PATH` to revert the most recent change to one file. Undo stops on a file that changed externally.

## Scope

Workspace tools, command execution, session-local undo, transcript persistence, multi-agent teams, browser automation and Computer Use (Windows and macOS 15+) are available in the TUI. Computer Use requires explicit enablement and application authorization; macOS runtime details and validation limits are documented in SP013. Scheduling remains planned. Desktop, VS Code, remote/H5 access, and IM adapters are outside the current delivery scope.

User data is stored under `~/.budingx` only. Session transcripts live in `~/.budingx/sessions/<session ID>/` and project/session memory in `~/.budingx/memory/`; both are written atomically and only readable and writable by the current user. The program never reads, falls back to or writes `~/.claude`.

The release workflow builds the macOS helper from vendored source, verifies Windows and Linux tests plus real tarball installation, and carries the macOS helper artifact into the published package. The distribution lifecycle gate additionally installs the tarball into an isolated prefix, upgrades over a previous release with real user data, uninstalls it and rolls back to the previous version. macOS runtime behaviour and installation still require maintainer verification on a real Mac.

Source and roadmap: https://github.com/Limingyang01/budingx-next

## Permission mode preference

In an interactive terminal, `/permission edit|full` or Shift+Tab saves your choice to `~/.budingx/permission-mode.json`. Sessions restore Allow edits or Full auto across workspaces. The badges are yellow and red respectively. Invalid or legacy read-only preferences default to Allow edits. Corrupt permission rules start the session with writes locked. Pipe and `--prompt` invocations start in read-only mode.
