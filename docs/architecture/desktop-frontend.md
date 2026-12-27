# Desktop Frontend (React + TypeScript)

Source: `apps/desktop/src/`

## Entry Flow

```
main.tsx → App.tsx (LocaleProvider + TooltipProvider + AppLayout + Suspense)
```

Tab-based routing (no React Router). `activeTab` state in `App.tsx`. Non-dashboard pages are `lazy()`-loaded. `useTransition` wraps tab switches. Prefetching on hover/keyboard via `prefetchTab()`.

## Pages

Dashboard, Sessions, Environments, Analytics, Skills, History, CronTasks, ChatApp, ProxyDebug, Settings

Leads (主理人) have no page: `components/lead/LeadRows.tsx` draws one fixed row per lead atop the Workspace sidebar, each with its cartoon avatar (`LeadAvatar.tsx`, catalog in `leadAvatars.ts`) and a settings popover (`LeadPanel.tsx`); double-clicking a row renames the lead in place. The popover's focus-project list is `LeadProjectList.tsx` (offers favorites, then recent projects; helpers in `leadProjects.ts`); the implementer and reviewer model lists are `LeadWorkerModels.tsx`, one `AgentChoiceEditor.tsx` row per model, with Codex models from the `lead_codex_models` command. `leadSidebar.ts` keeps sessions run in any lead's notebook out of the session tree.

Teams and swarms have no page either: `components/team/TeamBadge.tsx` sits on the lead's row (session tree and `LeadRows`) and opens `TeamBoard.tsx` in a popover. In the conversation, `TeamFlow.tsx` is a transcript item (`type: 'team'`) placed by `teamPlacement.ts` right after the command that formed the team, or by its creation time when that output is not there. It is live while the team runs and stays as its record afterwards; the desktop keeps the last 50 teams. `TeamScene.tsx` draws it, in the board too: the number of tasks done beside one `TaskDot` per task, grouped by member for a team and as a matrix for a swarm. Shapes are states: dashed ring or speck = waiting, turning arc = running, filled = done, small red = failed, small amber = needs an approval. Only what is being worked on moves; polls arrive in batches, so dots that changed together land one by one, and text comes into focus instead of jumping. Entrances play only for a team formed seconds ago, because far transcript rows unmount. `TeamDraftControls.tsx` adds 组个团队 / 开个蜂群 to the composer's "+" menu; `teamRequest.ts` sends the lead's instructions inside the `<selected_skills>` wrapper, so bubbles, history and titles show only the user's words. The composer and the transcript get these components from `TeamsContext`, never by import: the phone bundles both without the desktop store. `teamModel.ts` nests members under their lead and keeps swarm workers out of the tree unless one is open. `conversation/teamMessageParser.ts` reads the messages `src-tauri/src/team/text.rs` writes: change both together.

## State Management

Single Zustand store (`src/store/index.ts`) owns the active desktop state. Equality-guarded setters for environments and sessions prevent spurious re-renders.

Per-domain loading flags: `isLoadingEnvs`, `isLoadingSessions`, `isLoadingStats`, `isLoadingSkills`, `isLoadingSettings`

## IPC Bridge

`src/hooks/useTauriCommands.ts` (~1,079 lines) — the entire IPC layer. Wraps every `invoke()` call with:
- snake_case → camelCase response mapping
- Zustand store updates
- Error handling

Returns ~75 functions. Every mutation does a full re-fetch (no optimistic updates, no caching).

## Startup Data Flow

1. `refreshCriticalData()` — parallel: `loadEnvironments()` + `loadCurrentEnv()`
2. `scheduleAfterFirstPaint()` (220ms delay, 1200ms timeout) — `refreshDeferredData()`: `loadAppConfig()` + `loadSessions()` + `get_usage_stats`
3. On window `focus` (throttled 5s, 180ms debounce, `requestIdleCallback`): re-syncs envs + sessions

## Hook Layer

| Hook | Purpose |
|------|---------|
| `useTauriCommands` | All Tauri IPC calls |
| `useTauriEvents` | Backend → frontend event listeners |
| `useKeyboardShortcuts` | Global/page keyboard shortcut registry |
| `useCountUp` | `requestAnimationFrame` count-up animation |
| `useLongPress` | Long-press gesture detection |

## Keyboard Shortcuts

Global (App.tsx): Cmd+1–6 tabs, Cmd+Enter/N launch, Cmd+, settings
Page-specific: added via `useKeyboardShortcuts` in individual pages

## Component Organization

```
components/
  layout/        AppLayout, PageHeader, SideRail (72px nav)
  dashboard/     HeroMetricCard, LaunchStrip, LiveSessions, etc.
  sessions/      Embedded terminal panel, headless panel, recovery, etc.
  environments/  EnvList
  analytics/     TokenChart, HeatmapCalendar, DailyTokenBar, SharePosterDialog
  history/       MarkdownRenderer, MessageBubble, ModelIcon
  skills/        DiscoverTab, InstalledTab, SkillCard, InstallDialog
  cron/          CronTimeline, CronTaskRow, CronRecentRuns, CronRunDrawer, CronTaskDialog, CronEditor, AiCronPanel
  chat-app/      FeishuPanel, TelegramPanel, WeixinPanel
  projects/      ProjectList
  ui/            Primitive UI components (shadcn/ui pattern)
```

## UI State Patterns

- **Loading**: Per-domain skeleton components in `skeleton-states.tsx` (never spinners)
- **Empty**: Shared `EmptyState` component (muted icon + text + optional action)
- **Error**: Shared `ErrorBanner` component (inline banner with retry, `role="alert"`)
- **FTUE**: localStorage flags (`ccem-ftue-*`) drive amber dots and ghost cards

## i18n

`src/locales/index.tsx` — `LocaleProvider` + `useLocale()` hook. JSON files: `zh.json`, `en.json`. Default: Chinese. The provider hydrates from the backend-owned `DesktopSettings.language` and serializes user changes through the dedicated `save_language` command; generic `save_settings` never owns language. When an upgraded settings file has no language field, the provider migrates the legacy `ccem-locale` value once and removes that compatibility key only after the backend save succeeds. All strings go through `t('namespace.key')`.

## Lib Utilities

| File | Purpose |
|------|---------|
| `tauri-ipc.ts` | TypeScript types for all IPC types |
| `utils.ts` | `cn()` (clsx + tailwind-merge) |
| `idle.ts` | `scheduleAfterFirstPaint()` via `requestIdleCallback` |
| `performance.ts` | Dev-mode performance logging |
| `mockAnalytics.ts` | Mock data for dev mode |
