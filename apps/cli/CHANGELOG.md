# ccem

## 2.141.0

### Minor Changes

- feat(desktop): archive whole projects and multi-selections from the sidebar
- feat(cli): report usage for the last N local days

### Patch Changes

- fix(cli): exclude future dates from today and week-to-date usage

## 2.140.0

### Minor Changes

- fix(desktop): make inline code in transcripts read as part of the text
- fix(deps): move ws onto 8.23.4 (GHSA-25QV-J4H4-X525, GHSA-8862-65X6-997W, GHSA-RX28-C24H-X234, GHSA-W7P6-25GG-JPPR)

## 2.139.0

### Minor Changes

- Add `--since` and `--until` to `ccem usage` so the report covers an inclusive range of local dates, and label the total row with that range instead of `All Time`.

### Patch Changes

- Give the desktop black cat all four paws when it waves or yawns, so the raised paw no longer hides the leg it belongs to.

## 2.138.0

### Minor Changes

- Add `--here` to `ccem cron list` so it shows only the tasks whose working directory is the current directory, combinable with `--name` and `--status`.
- Name tasks and show past traces on the desktop cron timeline: one track covering twelve hours either side of now, the last five days' runs under the same time of day, and a light on live runs.
- Rework the desktop scheduled tasks page: show schedules in plain language, group tasks by the day they run next, put run-now and on/off on every row, and show a failed run's last error line in the list.

## 2.137.0

### Minor Changes

- Show bot sessions and custom avatars on the desktop remote control page, split it into a session list and a read-only transcript, and open a handed-off session in Workspace from its header.

## 2.136.0

### Minor Changes

- Let the lead choose how many swarm workers run at once.
- Rebuild the desktop cat natively on macOS, paint the desktop pets, and let a pet change its looks.
- Rebuild the menu bar panel natively and give Windows the new tray panel.
- Make the team task list say what came of each task.

### Patch Changes

- Let the launch word finish before revealing the app.
- Offer and name Windows folders in the lead's project picker, and match sessions in Windows subfolders to the lead's project.

## 2.135.0

### Minor Changes

- fix(cli): refresh cached usage estimates when model prices change

## 2.134.0

### Minor Changes

- perf(desktop): drop the window blur nobody could see

## 2.133.0

### Minor Changes

- fix(desktop): keep the team card at the bottom and its dots round when zoomed

## 2.132.0

### Minor Changes

- feat(desktop): let any Claude or Antigravity session lead a team or a swarm of other sessions
- feat(desktop): show teams and swarms as a live dot matrix in the conversation
- feat(cli): add `ccem desktop team` and `ccem desktop swarm`
- feat(desktop): introduce the app to new users through a dot matrix they can play with

## 2.131.0

### Minor Changes

- feat(desktop): grow the window for the redesigned side panel and leave one close button on it
- feat(desktop): close a page from its own browser tab
- feat(cli): support offline price lookup for usage reports
- perf(desktop): stop waiting for the login shell at startup
- fix(desktop): keep the reading position when history expands
- fix(desktop): release the old layer when a transcript outgrows one surface or scrolls with the mouse wheel
- fix(desktop): stop cutting off the workspace card and chip shadows

## 2.130.0

### Minor Changes

- feat(desktop): redraw the effort slider as a living thought waveform
- feat(desktop): make the environment list searchable and pick an environment in one click
- feat(desktop): travel the environment list with a brand dock
- feat(desktop): polish desktop pet bubbles and drop its boot splash
- feat(cli): report daily usage by model
- feat(cli): show one cron task by exact name or id
- fix(deps): move es-toolkit onto 1.53.1 (GHSA-mc5p-3gj7-h877)

## 2.129.0

### Minor Changes

- feat(desktop): pick the Codex model and per-model effort from the composer, and give lead follow-ups their own popover that a direct reply can settle
- feat(cli): filter cron tasks by partial name
- fix(desktop): harden desktop-pet rendering, click-through, recovery epochs and drag/resize handling
- fix(deps): move hast-util-raw and hast-util-from-html onto parse5 8.1.1 (GHSA-wp8c-jm64-5g84)

## 2.128.0

### Minor Changes

- fix(cli): normalize token counts in Claude usage logs and cached history

## 2.127.0

### Minor Changes

- feat(desktop): share workspace memory across native agents with instant session/page navigation and faster long-session replay

## 2.126.0

### Minor Changes

- fix(desktop): stop the Lead from parroting a stock report opener

## 2.125.0

### Minor Changes

- feat(relay): self-hosted relay with an end-to-end encrypted phone web app, Web Push and proxy support

## 2.124.0

### Minor Changes

- feat(desktop): add Lead (主理人) sessions that dispatch work and ask the user

## 2.123.0

### Minor Changes

- feat(desktop): wake the creating session with turn receipts via --report-to

## 2.122.0

### Minor Changes

- feat(desktop): message queue and mid-turn steer for AGY provider

## 2.121.0

### Minor Changes

- feat(cli): Antigravity desktop session creation with runtime stability fixes

## 2.120.0

### Minor Changes

- feat(desktop): resume AGY sessions after quota reset

## 2.119.0

### Minor Changes

- feat(desktop): rework tray cockpit into a fast, focused glance panel

## 2.118.0

### Minor Changes

- Desktop zoom refinement: atomic transition freeze, perceptual steps, zoom HUD, and root rem scaling for crisp layout.

## 2.117.0

### Minor Changes

- 桌面端 Hermes 体验优化：已授权操作跳过确认弹窗直接执行，机器人在界面中展示头像、名称与 handle，并提供聊天入口链接。

## 2.116.0

### Minor Changes

- Release v2.116.0

## 2.115.0

### Minor Changes

- Release v2.115.0

## 2.114.0

### Minor Changes

- Release v2.114.0: live agy model and effort switching with model catalog backend and Workspace Composer selector, accurate agy usage with segmented turn speed and TTFT analytics, plus agy settings, config merge, and catalog hardening.

## 2.113.0

### Minor Changes

- Release v2.113.0: native Antigravity (agy) history, subagents, and token analytics with subagent drawer, history list scan performance improvement, and Cargo 1.100 dev launcher fix.

## 2.112.0

### Minor Changes

- Release v2.112.0: Antigravity (agy) ACP provider integration across helper runtime, desktop backend, and UI.

## 2.111.0

### Minor Changes

- Release v2.111.0: isolated cron profile validation and recovery fixes.

## 2.110.0

### Minor Changes

- Release v2.110.0: Hermes runtime extra-file tolerance fixes.

## 2.109.0

### Minor Changes

- Managed Claude Code runtime with registry selection, workspace poll-replay loop fix, and fsmonitor freeze guard.

## 2.108.0

### Minor Changes

- 修复生产依赖审计阻断：range-scoped override 将 decode-uri-component 固定到 0.5.1（GHSA-QR28-FPJM-WQ7F）。同时包含 workspace 消息回溯、Doctor 瞬时 CPU 与忙碌归因、状态栏窄窗适配、侧栏流式会话记忆化、KimiCodePlan k3.1-pro 预设刷新与跨实例 cron 结果安全恢复。

## 2.107.0

### Minor Changes

- Release v2.107.0

## 2.106.0

### Minor Changes

- Release v2.106.0

## 2.105.0

### Minor Changes

- Release v2.105.0

## 2.104.0

### Minor Changes

- Improve live session responsiveness on slower Macs by avoiding duplicate transcript polling and unnecessary sidebar and composer updates. Add display visibility and macOS system pressure details to diagnostic exports.

## 2.103.0

### Minor Changes

- Minor release.

## 2.102.0

### Minor Changes

- Release v2.102.0.

## 2.101.0

### Minor Changes

- d4693d2: 修复生产依赖审计阻断：升级 body-parser 与 Zod 到安全版本，移除未使用的终端图片依赖，并同步桌面运行时 helper 的依赖产物。

## 2.100.0

### Minor Changes

- Release v2.100.0.

## 2.99.0

### Minor Changes

- Release v2.99.0.

## 2.98.0

### Minor Changes

- fix(desktop): restore multi-node annotation selections

## 2.97.0

### Minor Changes

- Add annotation highlight styles and a color palette, responsive sidebar controls, breadcrumb navigation, and a unified Changes view with worktree-aware diffs. Aggregate Claude usage across isolated profiles, improve analytics interaction recovery and workspace performance, and keep linked marketplace metadata private. Correct Windows symlink-target assertions in the release test suite.

## 2.96.0

### Minor Changes

- Automatically import newly installed official Claude plugins into CCEM and share plugin code through symlinks while retaining independent configuration, login, history, memory, enablement, and standard plugin data. Preserve CCEM disables and uninstalls, retain existing conversation IDs, and refresh shared plugin changes before the next idle prompt without replacing the active session.

## 2.95.0

### Minor Changes

- Release v2.95.0

## 2.94.0

### Minor Changes

- Release v2.94.0.

## 2.93.0

### Minor Changes

- Release v2.93.0.

## 2.92.0

### Minor Changes

- Integrate live React overlays above native browsers; improve session transcript recovery, asynchronous subagent updates, file detection and preview links; refine Hermes pairing and capability guidance; update production dependency security pins; and restore cross-platform release verification.

## 2.91.1

### Patch Changes

- Repair Hermes installation in published Desktop builds by pinning an independently signed GitHub Release component and validating its availability before producing Desktop release packages.

## 2.91.0

### Minor Changes

- Integrate managed Hermes bots and native conversations into the desktop app: multi-channel QR onboarding for WeCom and Feishu, native workspace session handoff and scheduled task delivery, a redesigned connection experience with channel brand icons, and a hardened remote bridge with scoped approvals and unsafe-path gating.

## 2.90.0

### Minor Changes

- Desktop: fix macOS composer file drop hit testing with AppKit logical coordinates and the acknowledged WebView zoom, make tab navigation urgent so transcript polling cannot starve tab switches on long sessions, remove a redundant browser release return, and refine the context composition panel rhythm with the usage panel title divider dropped.

## 2.89.0

### Minor Changes

- Desktop: add context composition view to the session usage panel, unify dialog surfaces and scroll areas with theme tokens, and refine compact-mode composer controls.

## 2.88.0

### Minor Changes

- Workspace side panel: move review details into the side panel, link session file previews, and shorten file preview guidance.

## 2.87.0

### Minor Changes

- Desktop: recover stalled transcript reads and merge the read-recovery repair.

## 2.86.0

### Minor Changes

- Desktop: unblock native terminal handoff and merge the terminal handoff repair.

## 2.85.0

### Minor Changes

- Desktop: stabilize embedded browser startup, handoff, and session recovery; harden composer with double-Esc interrupt confirmation, file-drop references, and attachment summary chips; scope transcript annotations per turn and stabilize late-content scrolling; emit turn_completed with assistant uuid in FullLifecycle mode and auto-activate browser control for native sessions; drop the unnecessary DSH unavailable banner from Analytics.

## 2.84.0

### Minor Changes

- Desktop fixes: hide embedded browser surfaces when the frontend reboots and reserve composer space for regular attention panels; dependency update bundling @xmldom/xmldom 0.9.12 via plist 3.1.1.

## 2.83.0

### Minor Changes

- Desktop composer effort slider and environment model menu redesign; CLI usage dedup by response ID; dependency security fix bundling @xmldom/xmldom 0.9.12 via plist 3.1.1.

## 2.82.0

### Minor Changes

- feat(desktop): support task-level Codex model selection

## 2.81.1

### Patch Changes

- Release v2.81.1: re-deliver the v2.81.0 changes on top of the fixed pre-tag readiness gate (exact-source dispatch readiness acceptance).

## 2.81.0

### Minor Changes

- Release ccem 2.81.0

## 2.80.0

### Minor Changes

- Release v2.80.0: minor version bump for the fixes and preset refresh accumulated since v2.79.0.

## 2.79.0

### Minor Changes

- Desktop inbox and draft lifecycle hardening, recently-active session promotion, and GLM preset refresh to glm-5.3.

## 2.78.2

### Patch Changes

- 678f432: Fix Desktop release publishing by canonicalizing macOS DMG and Windows installer asset names before GitHub upload.

## 2.78.1

### Patch Changes

- 37e0071: Repair release publishing identities, add exact-source pre-tag readiness gates, restore fail-closed legacy unsigned Desktop publishing when platform signing is wholly absent, and bind Desktop upgrade verification to the latest published release.

## 2.78.0

### Minor Changes

- Release desktop native queued prompt lifecycle improvements.

## 2.77.0

### Minor Changes

- Ship the embedded Mode 2 browser as the only workspace browser: agent-default browser control, one embedded browser per conversation, hardened session persistence, and simplified navigation workflow.

## 2.76.0

### Minor Changes

- Coordinate native session lifecycle and queue handling.

## 2.75.0

### Minor Changes

- Release v2.75.0: restore desktop Claude turn readiness; build @ccem/core before CLI release tests in CI.

## 2.74.0

### Minor Changes

- Desktop workspace stability: stabilize native transcript replay, force active session environment switches, and preserve restored session display titles.

## 2.73.3

### Patch Changes

- Stabilize the cross-platform signal handling test used by the CLI release gate.

## 2.73.2

### Patch Changes

- 361268f: Scope CLI release validation to the CLI and its workspace dependencies.
- 61a7f46: Publish updater manifests with stable tag-based download URLs.

## 2.73.1

### Patch Changes

- Harden desktop release publishing to prevent concurrent updater manifest uploads.

## 2.73.0

### Minor Changes

- Release v2.73.0

## 2.72.2

### Patch Changes

- c5129e9: Restore live Workspace transcript updates for newly started and continued Desktop sessions so replies appear without restarting the app, and keep clean cross-platform release gates green by building the shared core package before Desktop tests.

## 2.72.1

### Patch Changes

- Fix live Workspace transcript updates for new and continued Desktop sessions so replies appear without restarting the app.

## 2.72.0

### Minor Changes

- Workspace: fork a Claude session from any model-output turn, with recent folders in the compose directory picker. Desktop: bounded live transcript pipeline for smoother large transcripts, redesigned background-task attention row with dismiss, and preserved Claude plan prompts across task notifications.

## 2.71.0

### Minor Changes

- Release v2.71.0: native runtime stability and workspace performance improvements — ownership-aware sidecar shutdown with orphan reaping, incremental attention summaries and single-flight analytics parsing, lazy tray cockpit, workspace selection annotation stabilization, and bounded live transcript pipeline.

## 2.70.0

### Minor Changes

- Add native subagent environment routing (CCEM Router): dynamic routing composer, environments router panel redesign, Shift+~ route shortcut with history route restore, and binding-key naming spec. Fix routed usage analytics including transcript usage dedup by message.id (2-3.5x inflation), subagent transcript counting with corrupt traffic line tolerance, usage aperture freezing with independent sub-route ledger, and Claude background task lifecycle tracking.

## 2.69.0

### Minor Changes

- Add a composer usage panel with active SDK session usage query (helper `usage_query` command plus desktop session usage event channel), and a project tree sort toggle with a time-bucketed recent view.

## 2.68.0

### Minor Changes

- Add a copy-transcript-as-image action to the desktop workspace transcript, and satisfy the Codex migration clippy gate.

## 2.67.0

### Minor Changes

- Warn before retiring Codex model launches

## 2.66.0

### Minor Changes

- Remove duplicate workspace selection highlight in the desktop app.

## 2.65.0

### Minor Changes

- Suppress false yolo permission warnings on desktop, restore tmux 3.6+ session target parsing, and resolve production audit advisories in fast-uri and ip-address.

## 2.64.0

### Minor Changes

- Stabilize Desktop session launches and Chinese IME input, upgrade the Claude runtime, refresh OpenRouter Claude 5 presets, optimize tray analytics startup, and harden cross-platform release validation.

## 2.63.0

### Minor Changes

- Restore new and prompted Terminal launches, native session handoff, and release CI portability.

## 2.62.0

### Minor Changes

- Minor release: expose composer environment overflow on desktop and align CLI/Desktop release surfaces for the next minor cycle.

## 2.61.0

### Minor Changes

- Hugeicons migration, CLI permission rule rendering fix, incomplete Claude response guard, and fast-uri security fix.

## 2.60.0

### Minor Changes

- Respect user collapse intent for active workspace projects and guard incomplete Claude responses.

## 2.59.0

### Minor Changes

- Release v2.59.0: bundle desktop session-environment fix as a minor bump.

## 2.58.0

### Minor Changes

- Minor release covering workspace session visibility, composer auto-grow, provider preset refresh, and i18n type alignment fixes since v2.57.0.

## 2.57.0

### Minor Changes

- Minor release: cron run session history, responsive cron page, workspace selection polish.

## 2.56.0

### Minor Changes

- Stabilize workspace annotation markers and desktop fixes.

## 2.55.0

### Minor Changes

- Release v2.55.0: workspace todo persistence, native runtime helper refresh, and interactive workspace review improvements

## 2.54.0

### Minor Changes

- Minor release: desktop workspace sidebar resize, preview browser diagnostics and session management, red-box and coding plan provider preset refresh, bundled cron skill alignment.

## 2.53.0

### Minor Changes

- Release v2.53.0: environment copy/enablement feature, provider history hardening, and file-size exemption updates.

## 2.52.1

### Patch Changes

- Align Desktop release versions and validate them before publishing updater manifests.

## 2.50.0

### Minor Changes

- Dialog enter animations, cron page motion jitter fix, workspace env capsule alignment, media preview in workspace review, and browser tools CSP fix.

## 2.49.0

### Minor Changes

- Release v2.49.0 — fix desktop browser URL panic

## 2.47.0

### Minor Changes

- ### Desktop UI fixes

  - Auto-scroll thinking panels during streaming in the workspace transcript view.
  - Hide env text below 880px width to keep the header readable on small screens.
  - Optimize status strip layout for narrow viewports.
  - Align the restore-point dialog with the glass design system.

## 2.46.0

### Minor Changes

- Stabilize ProjectTree session ordering and decoration polling performance.

## 2.45.0

### Minor Changes

- Release v2.45.0

  - feat(desktop): add tray analytics controls
  - fix(desktop): reduce workspace composer typing work
  - fix(desktop): make tray cockpit panel opaque
  - docs: rewrite README with landing-page structure and feature documentation

## 2.44.0

### Minor Changes

- Add tray cockpit UI with GSAP motion, anchor to status item, surface pending permission approvals, and polish tray cockpit status surface.

## 2.43.0

### Minor Changes

- Restore project-backed Workspace history sessions and titles after sidebar performance optimization.

## 2.42.0

### Minor Changes

- Aggregate release shipping GSAP-driven motion prototypes and stabilizing WeCom bot binding progress streaming.

  - **feat(desktop):** add GSAP motion prototypes
  - **fix(desktop):** stabilize WeCom binding progress stream

## 2.41.0

### Minor Changes

- Stabilize live workspace transcript rendering by keeping streaming message and tool rows eagerly painted, preventing browser estimated-height corrections from making active sessions flicker or jump.

## 2.40.1

### Patch Changes

- Improve WeCom bot binding output relay and route handling.

## 2.40.0

### Minor Changes

- Aggregate release covering desktop stability and diagnostics work since v2.39.1:

  - **feat(desktop):** add Doctor perf smoke diagnostics
  - **fix(desktop):** prevent concurrent app instances
  - **fix(desktop):** stabilize tmux session target healthcheck
  - **chore(desktop):** satisfy rust clippy gate, add session launch diagnostics
  - **docs(desktop):** add external control research

## 2.39.1

### Patch Changes

- Fix desktop Sessions page new session launch so the top-level New Session button always starts the Claude runtime instead of inheriting an unrelated workspace client selection.

## 2.39.0

### Minor Changes

- Workspace performance and native handoff stabilization: squeezed workspace hot paths, stabilized native workspace handoff, and hardened project tree refresh.

## 2.38.0

### Minor Changes

- Bug fixes since v2.37.0: i18n relative time strings, workspace composer input persistence, external terminal working_dir quoting, workspace terminal permission handoff, and composer editor clear-after-send.

## 2.37.0

### Minor Changes

- Minor release v2.37.0 — checkpoint restore UI, security hardening, and session history improvements.

  - feat(desktop): add Claude file checkpoint restore UI
  - fix(desktop): harden checkpoint restore flow
  - fix(desktop): load workspace history from native events
  - fix(desktop): stabilize composer trailing newline caret
  - fix(desktop): encrypt weixin bot token storage
  - fix(desktop): redact telegram transport tokens
  - fix(desktop): hide opencode config from terminal command
  - fix(desktop): avoid remote load credential argv
  - fix(desktop): harden opencode secret env file creation
  - fix(desktop): cfg-gate opencode secret env file helpers
  - fix(desktop): reject invalid cron expressions

## 2.36.0

### Minor Changes

- Minor release with workspace usage stats refresh on streak capsule click, session count relocation, dark mode visual polish, and native claude runtime retention while idle.

## 2.34.0

### Minor Changes

- v2.34.0 release

  Highlights since v2.33.0:

  - fix(desktop): harden session persistence with atomic save and cleanup

## 2.33.0

### Minor Changes

- v2.33.0 release

  Highlights since v2.32.0:

  - fix(core): fail closed on malformed v2 ciphertext
  - fix(desktop): fail closed on install key IO errors
  - fix(server): make trust proxy explicit for remote config

## 2.32.0

### Minor Changes

- v2.32.0 release

  Highlights since v2.31.0:

  - feat(workspace): hide project session count by default, reveal on hover
  - feat(desktop): craft workspace sidebar buttons
  - fix(desktop): wire About buttons to Tauri shell open
  - fix(server): include remote config in workspace gates
  - fix(server): harden remote config auth
  - fix(desktop): fail closed on local decrypt errors
  - fix(desktop): preserve runtime permission on native handoff
  - refactor(desktop): split sessions page actions

## 2.31.0

### Minor Changes

- Minor release bundling desktop session-launch fixes, CLI skill hardening, and proxy performance work since v2.30.0.

  - fix(desktop): pass tmux environment into session launches
  - fix(desktop): surface duplicate session launches
  - fix(desktop): bound external control socket reads
  - perf(desktop): page proxy debug traffic from index
  - fix(cli): constrain skill removal paths
  - fix(cli): harden skill install commands
  - chore(ci): gate high production advisories

## 2.30.0

### Minor Changes

- External control hardening, authenticated remote envelope, and proxy debug redaction.

  - **external-control**: validate cwd and permission_mode schema; harden CLI/HTTP boundaries; document dev-build descriptor opt-in (`CCEM_DESKTOP_PUBLISH_CONTROL_DESCRIPTOR=1`)
  - **remote**: add authenticated v2 encryption envelope; fail closed on malformed v2 envelope
  - **proxy-debug**: redact sensitive data at all egress points (response body spool, prompt preview, truncated/incomplete responses, error temp files)
  - **workspace**: confine review file opens to project dir; gate unix-only symlink tests for Windows CI
  - **server**: remove tracked remote credentials

## 2.29.0

### Minor Changes

- Minor release with desktop diagnostics and performance improvements:

  - feat(desktop): add perf log capture + export in Settings
  - feat(desktop): add doctor diagnostics export
  - fix(desktop): restore session row context menu behavior
  - chore(desktop): address review (typo, refresh interval, fallback)

## 2.27.0

### Minor Changes

- Minor release v2.27.0 — desktop UX hardening, wecom cron delivery, and token crypto upgrade.

  - feat(crypto): upgrade token encryption to install-bound AES-256-GCM
  - feat(workspace): add collapse button next to Load More in project tree
  - feat(desktop): add cron wecom notification controls
  - feat(desktop): send cron results to wecom
  - fix(desktop): stabilize external actions hover menu and popover flicker
  - fix(desktop): prevent leaked Tauri listeners on fast unmount
  - fix(desktop): relay bound sessions to wecom
  - fix(desktop): stabilize composer image previews
  - fix(remote): separate access key from encryption secret
  - fix(runtime): clean up Codex image temp files after turn end
  - fix(runtime): respect network permission in Codex sandbox policy
  - style(desktop): apply rustfmt to tauri sources

## 2.26.0

### Minor Changes

- Desktop workspace v2.26.0: WeCom task and session bot binding with streamlined external actions, workspace model guidance queue, clickable transcript markdown image lightbox, selected-skill composer attachment fix, macOS traffic light alignment with tightened titlebar fold, narrow-window status strip adaptation, and Windows helper PATH preservation.

## 2.25.0

### Minor Changes

- Desktop workspace UX overhaul: command-palette search, drag-to-reorder pinned sessions, transcript image thumbnails with lightbox, media file preview in workspace review drawer, and a fix to ensure all pinned sessions render without inner scroll.

## 2.24.0

### Minor Changes

- Release v2.24.0: workspace composer image preview, Cmd+K global search, workspace hover actions, skill scanning hardening, and cron session environment fix.

## 2.21.0

### Minor Changes

- Release v2.21.0: add structured cron task commands to the CLI, ship workspace transcript message polish (copy button, timestamp, meta hover), stabilize macOS traffic light positioning, set the workspace font baseline to 14px, and harden the sessions page lifecycle (small-screen fit, launch button state, interactive session cleanup, tmux terminal handoff).

## 2.20.0

### Minor Changes

- - feat(desktop): add collapsed workspace shortcut
  - fix(desktop): detect codex app bundle cli
  - fix(cli): normalize Claude allow tool rules and allowed tools wildcard compatibility

## 2.19.0

### Minor Changes

- Release v2.19.0: subagent personas in review drawer, workspace prompt image rendering, macOS traffic lights alignment fix, workspace cron command fixes.

## 2.18.0

### Minor Changes

- Add workspace cron slash command support and stabilize Codex SDK sessions.

## 2.17.0

### Minor Changes

- Release desktop updates for sub-agent review output, workspace handoff behavior, and WeCom panel flow improvements.

## 2.16.0

### Minor Changes

- Release Windows desktop support, including Windows CI coverage and installer packaging.

## 2.15.0

### Minor Changes

- Stabilize native Claude prompt handoff after ready-state restarts so desktop messages are not dropped while a session is thinking.

## 2.14.0

### Minor Changes

- Release workspace runtime interruption, session history cleanup, and desktop workflow fixes.

## 2.13.0

### Minor Changes

- Add the live session review drawer, workspace audit evidence, and WeCom bot bridge updates.

## 2.12.0

### Minor Changes

- Add the desktop pet companion with session notifications and production hardening.

## 2.11.0

### Minor Changes

- Add a global desktop update status control so update progress is surfaced consistently.

## 2.10.0

### Minor Changes

- Release desktop workspace and analytics improvements, including generated session titles, runtime error visibility, IME submit handling, titlebar alignment, and refined usage summaries.

## 2.9.0

### Minor Changes

- Stabilize native desktop session continuation after completed Claude turns and recover reclaimed native sessions for resume.

## 2.8.1

### Patch Changes

- Recover native session continuation after the runtime helper exits.

## 2.8.0

### Minor Changes

- Enable npm trusted publishing for CLI releases.

## 2.7.0

### Minor Changes

- Align Claude Plan mode tool gating with Claude Agent SDK behavior.

## 2.6.0

### Minor Changes

- Ship desktop workspace polish for native zoom shortcuts, session stability, and project tree session annotations.

## 2.5.0

### Minor Changes

- Refine the desktop glass redesign with responsive analytics summary, compact usage heatmap, and titlebar-aligned session controls.

## 2.4.0

### Minor Changes

- Show live context window usage in desktop workspace sessions.

## 2.3.1

### Patch Changes

- fix(desktop): soften workspace code theme

## 2.3.0

### Minor Changes

- Add fresh session notification dot and fix IME composing check

## 2.2.0

### Minor Changes

- Add workspace skills support and Escape key to abort running sessions

## 2.1.2

### Patch Changes

- a0c42cf: Allow the desktop workspace Terminal action to launch a new session from an empty composer, and avoid passing `ANTHROPIC_API_KEY` when a managed `ANTHROPIC_AUTH_TOKEN` is present.

## 2.1.1

### Patch Changes

- 361776b: Check desktop updates from the signed updater manifest instead of the GitHub Releases API.

## 2.1.0

### Minor Changes

- Ship desktop workspace runtime stability improvements, including Claude plan review controls, non-interactive key handling, safer terminal attach validation, and cold-start workspace session refresh fixes.

## 2.0.0

### Patch Changes

- b8bf1ca: prepare build for next generation
- ea9fc00: Run CI and release workflows on Node 22 for pnpm compatibility.
- ec6e06b: Fix Desktop tmux detection for macOS GUI launches that do not inherit the user's shell PATH.
- f910708: Improve workspace history, session title handling, and desktop dashboard polish.
- 2da23d7: Add a cold-start splash screen and settle native interactive prompt replies.
- b56be3e: Ship the GitHub release backed desktop updater in the next beta.
- f740ecb: Use an Intel macOS runner for desktop x64 release builds.
- 17d40c2: Fix desktop release notes generation in GitHub Actions.
- 75dd7fc: Ship the redesigned workspace native sessions, live tool call rendering fixes, and supporting desktop workflow polish in the next beta release.
- 096b967: Prefer the newest installed Claude CLI when launching desktop native workspace sessions.
- 8386b41: Trigger the next beta release for the latest CLI and Desktop changes.
- dcd99b3: Ship the workspace/history view split and the new minimal workspace transcript in the next beta release.
- ad30d8a: Prepare next beta release for ccem.
- 6597b73: Persist interactive prompt replies and keep workspace transcript order stable.
- c37d7cd: Improve desktop glass rendering stability and overall UI responsiveness on macOS.
- 7824155: Stabilize live workspace transcript ordering, streaming thinking reduction, image prompts, and process duration display.
- 323e4fd: Ship the next beta with OpenCode desktop integration and the latest desktop runtime improvements.
- c0702d8: Fix production desktop native session creation by resolving the packaged native runtime helper resource path.
- 6f6a50e: Fix production desktop native workspace chat handling when helper output arrives as JSONL chunks or reports startup errors.
- fd4d862: Fix production desktop native Claude sessions by passing the user's shell PATH to the native runtime helper.
- 26edd77: Improve desktop performance, reduce unnecessary re-renders, and remove the window blur fallback on focus changes.
- 9dc7194: Publish a clean beta release after fixing the GLM preset test expectation.
- 24ced8a: Update GitHub Actions pnpm setup runtime for Node 24 compatibility.
- 65e42f8: Release the desktop AskUserQuestion parity work, including multi-select answers, inline custom feedback, and structured prompt submission.
- 3c15af8: Add Wechat support though official channel.
- ecd8156: Release the sidebar collapse, window control spacing, and titlebar toggle polish in the next beta.
- 3450b0c: Release the workspace session icon upgrade, loading indicators, provenance tracking, and fullscreen window chrome fixes in the next beta.
- 5a8ab6e: Stabilize native workspace session terminal handling and clean up orphaned CCEM tmux sessions on startup.
- 22a3a4e: Release the workspace scroll, fullscreen chrome alignment, and compose header polish in the next beta.
- d885099: Stabilize workspace transcript rendering and native session replay.

## 2.0.0-beta.35

### Patch Changes

- Release the workspace scroll, fullscreen chrome alignment, and compose header polish in the next beta.

## 2.0.0-beta.34

### Patch Changes

- Ship the GitHub release backed desktop updater in the next beta.

## 2.0.0-beta.33

### Patch Changes

- Add a cold-start splash screen and settle native interactive prompt replies.

## 2.0.0-beta.32

### Patch Changes

- Persist interactive prompt replies and keep workspace transcript order stable.

## 2.0.0-beta.31

### Patch Changes

- Stabilize workspace transcript rendering and native session replay.

## 2.0.0-beta.30

### Patch Changes

- Stabilize live workspace transcript ordering, streaming thinking reduction, image prompts, and process duration display.

## 2.0.0-beta.29

### Patch Changes

- Run CI and release workflows on Node 22 for pnpm compatibility.

## 2.0.0-beta.28

### Patch Changes

- Update GitHub Actions pnpm setup runtime for Node 24 compatibility.

## 2.0.0-beta.26

### Patch Changes

- Stabilize native workspace session terminal handling and clean up orphaned CCEM tmux sessions on startup.

## 2.0.0-beta.25

### Patch Changes

- Fix production desktop native Claude sessions by passing the user's shell PATH to the native runtime helper.

## 2.0.0-beta.24

### Patch Changes

- Fix production desktop native workspace chat handling when helper output arrives as JSONL chunks or reports startup errors.

## 2.0.0-beta.23

### Patch Changes

- Use an Intel macOS runner for desktop x64 release builds.

## 2.0.0-beta.22

### Patch Changes

- Prefer the newest installed Claude CLI when launching desktop native workspace sessions.

## 2.0.0-beta.21

### Patch Changes

- Fix production desktop native session creation by resolving the packaged native runtime helper resource path.

## 2.0.0-beta.20

### Patch Changes

- Release the desktop AskUserQuestion parity work, including multi-select answers, inline custom feedback, and structured prompt submission.

## 2.0.0-beta.19

### Patch Changes

- Ship the redesigned workspace native sessions, live tool call rendering fixes, and supporting desktop workflow polish in the next beta release.

## 2.0.0-beta.18

### Patch Changes

- Release the workspace session icon upgrade, loading indicators, provenance tracking, and fullscreen window chrome fixes in the next beta.

## 2.0.0-beta.17

### Patch Changes

- Ship the workspace/history view split and the new minimal workspace transcript in the next beta release.

## 2.0.0-beta.16

### Patch Changes

- Release the sidebar collapse, window control spacing, and titlebar toggle polish in the next beta.

## 2.0.0-beta.15

### Patch Changes

- Ship the next beta with OpenCode desktop integration and the latest desktop runtime improvements.

## 2.0.0-beta.14

### Patch Changes

- Release the desktop analytics parsing, dev startup, and build verification fixes.

## 2.0.0-beta.13

### Patch Changes

- Publish a clean beta release after fixing the GLM preset test expectation.

## 2.0.0-beta.12

### Patch Changes

- Trigger the next beta release for the latest CLI and Desktop changes.

## 2.0.0-beta.11

### Patch Changes

- Fix desktop release notes generation in GitHub Actions.

## 2.0.0-beta.10

### Patch Changes

- Improve workspace history, session title handling, and desktop dashboard polish.

## 2.0.0-beta.9

### Patch Changes

- Improve desktop glass rendering stability and overall UI responsiveness on macOS.

## 2.0.0-beta.8

### Patch Changes

- Add Wechat support though official channel.

## 2.0.0-beta.7

### Patch Changes

- Fix Desktop tmux detection for macOS GUI launches that do not inherit the user's shell PATH.

## 2.0.0-beta.6

### Patch Changes

- Improve desktop performance, reduce unnecessary re-renders, and remove the window blur fallback on focus changes.

## 2.0.0-beta.5

### Patch Changes

- prepare build for next generation

## 2.0.0-beta.4

### Patch Changes

- Prepare next beta release for ccem.
