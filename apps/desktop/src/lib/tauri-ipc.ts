import type { CronHermesNotification, CronHermesDelivery } from '@/lib/hermes-ipc';
/**
 * Tauri IPC 类型映射
 *
 * 这个文件定义了前端与 Rust 后端之间的 IPC 契约。
 * 每个命令都有明确的输入和输出类型。
 *
 * 格式：[输入类型, 输出类型]
 */

import type { Environment, Session } from '@/store';
import type { AgyRuntimeStatus } from '@/lib/agy-runtime';
import type { ClaudeRuntimeSource, ClaudeRuntimeStatus } from '@/lib/claude-runtime';
import type {
  BrowserSurfaceAcquireRequest,
  BrowserSurfaceClosePopupRequest,
  BrowserSurfaceControlRequest,
  BrowserSurfaceLease,
  BrowserSurfaceNavigationActionRequest,
  BrowserSurfaceNavigateRequest,
  BrowserSurfaceReleaseRequest,
  BrowserSurfaceSyncRequest,
  BrowserSurfaceSnapshotMutationResponse,
} from '@/lib/browserSurfaceIpc';
import type { UsageStats as AnalyticsUsageStats } from '@/types/analytics';
import type {
  RouterConfig,
  RouterLaunchDraft,
  RouterStatus,
  SessionRouterState,
  UpdateSessionRouterRequest,
} from '@ccem/core/browser';

// ============================================
// Environment Commands
// ============================================

export type SharedMemoryRef = { id: number; revision: number };

export interface TauriCommands extends RelayCommands {
  get_agent_profiles: [void, AgentProfileStatus[]];
  set_codex_isolation: [{ isolated: boolean }, AgentProfileStatus[]];
  login_agent_profile: [{ provider: 'claude' | 'codex' | 'agy' }, void];
  get_agy_runtime_status: [void, AgyRuntimeStatus];
  set_agy_custom_path: [{ path: string | null }, AgyRuntimeStatus];
  get_claude_runtime_status: [{ refresh?: boolean } | void, ClaudeRuntimeStatus];
  set_claude_runtime_source: [{ source: ClaudeRuntimeSource }, ClaudeRuntimeStatus];
  set_claude_runtime_registry: [{ registryUrl: string }, ClaudeRuntimeStatus];
  install_claude_runtime: [void, ClaudeRuntimeStatus];
  cancel_claude_runtime_install: [void, ClaudeRuntimeStatus];
  // 环境管理
  get_environments: [void, Record<string, Environment>];
  get_current_env: [void, string | null];
  set_current_env: [{ name: string }, void];
  add_environment: [
    {
      name: string;
      baseUrl: string;
      authToken?: string;
      defaultOpusModel: string;
      defaultSonnetModel?: string;
      defaultHaikuModel?: string;
      runtimeModel?: string;
      subagentModel?: string;
      limitWriteTools: boolean;
    },
    void
  ];
  update_environment: [
    {
      oldName: string;
      name: string;
      baseUrl: string;
      authToken?: string;
      defaultOpusModel: string;
      defaultSonnetModel?: string;
      defaultHaikuModel?: string;
      runtimeModel?: string;
      subagentModel?: string;
      limitWriteTools: boolean;
    },
    void
  ];
  delete_environment: [{ name: string }, void];
  // 权威引用清单：全局 rules/profiles + active/recoverable session 对某环境的引用
  get_environment_router_references: [{ name: string }, string[]];

  // 应用配置
  get_app_config: [void, AppConfig];
  get_app_version: [void, string];
  check_app_update: [void, AppUpdateMetadata | null];
  install_app_update: [void, void];
  restart_app: [{ force?: boolean | null } | void, void];
  quit_app: [{ force?: boolean | null } | void, void];
  add_favorite: [{ path: string; name: string }, void];
  remove_favorite: [{ path: string }, void];
  add_recent: [{ path: string }, void];
  save_settings: [{ settings: DesktopSettings }, void];
  save_language: [{ language: 'zh' | 'en' }, void];
  save_enabled_environments: [{ names: string[] | null }, void];
  get_pet_notification_read_state: [void, PetNotificationReadState];
  mark_pet_notification_read: [{ notificationId: string }, PetNotificationReadState];
  open_pet_notification: [{ request: PetOpenSessionRequest }, void];
  open_tray_cockpit: [{ x?: number | null; y?: number | null }, void];
  get_tray_runtime_snapshot: [void, TrayRuntimeSnapshot];
  get_tray_usage_stats: [void, AnalyticsUsageStats | null];
  resize_tray_cockpit: [{ panelHeight: number }, void];
  get_telegram_settings: [void, TelegramSettings];
  save_telegram_settings: [{ settings: TelegramSettings }, void];
  get_telegram_bridge_status: [void, TelegramBridgeStatus];
  start_telegram_bridge: [void, TelegramBridgeStatus];
  stop_telegram_bridge: [void, TelegramBridgeStatus];
  get_wecom_settings: [void, WecomSettings];
  get_wecom_task_binding_defaults: [void, WecomTaskBindingDefault[]];
  get_wecom_task_binding_options: [void, WecomTaskBindingOption[]];
  save_wecom_settings: [{ settings: WecomSettings }, void];
  get_wecom_bridge_status: [void, WecomBridgeStatus];
  start_wecom_bridge: [void, WecomBridgeStatus];
  stop_wecom_bridge: [void, WecomBridgeStatus];
  get_weixin_settings: [void, WeixinSettings];
  save_weixin_settings: [{ settings: WeixinSettings }, void];
  get_weixin_bridge_status: [void, WeixinBridgeStatus];
  start_weixin_bridge: [void, WeixinBridgeStatus];
  stop_weixin_bridge: [void, WeixinBridgeStatus];
  start_weixin_login: [void, WeixinLoginSession];
  poll_weixin_login: [{ sessionKey: string }, WeixinLoginSession];
  get_telegram_forum_topics: [void, TelegramForumTopic[]];
  bind_telegram_topic: [
    {
      projectDir: string;
      envName?: string | null;
      permMode?: string | null;
      threadId?: number | null;
      createNewTopic: boolean;
    },
    TelegramTopicBinding
  ];
  get_proxy_debug_state: [void, ProxyDebugState];
  set_proxy_debug_enabled: [{ enabled: boolean }, ProxyDebugState];
  update_proxy_debug_config: [
    { codexUpstreamBaseUrl: string; recordMode?: string | null },
    ProxyDebugState
  ];
  list_proxy_traffic: [{ limit: number; cursor?: string | null }, ProxyTrafficPage];
  get_proxy_traffic_detail: [{ id: string }, ProxyTrafficDetail];
  clear_proxy_traffic: [void, void];
  // 路由器 (CCEM Router) — 全局配置与每会话路由表
  get_router_settings: [void, RouterConfig];
  update_router_settings: [{ settings: RouterConfig }, RouterStatus];
  router_status: [void, RouterStatus];
  get_session_router: [{ runtimeId: string }, SessionRouterState];
  update_session_router: [{ request: UpdateSessionRouterRequest }, SessionRouterState];
  restart_native_session_direct: [{ runtimeId: string }, SessionRouterState];
  generate_workspace_session_title: [{ titleInput: string; envName?: string; workingDir?: string }, string | null];
  open_text_in_vscode: [{ content: string; suggestedName?: string | null }, string];
  browser_surface_acquire: [BrowserSurfaceAcquireRequest, BrowserSurfaceLease];
  browser_surface_sync: [BrowserSurfaceSyncRequest, void];
  browser_surface_release: [BrowserSurfaceReleaseRequest, void];
  browser_surface_navigate: [BrowserSurfaceNavigateRequest, void];
  browser_surface_navigation_action: [
    BrowserSurfaceNavigationActionRequest,
    BrowserSurfaceSnapshotMutationResponse,
  ];
  browser_surface_control: [BrowserSurfaceControlRequest, BrowserSurfaceSnapshotMutationResponse];
  browser_surface_close_popup: [
    BrowserSurfaceClosePopupRequest,
    BrowserSurfaceSnapshotMutationResponse
  ];
  search_workspace_files: [
    {
      workingDir: string;
      query?: string | null;
      limit?: number | null;
    },
    WorkspaceFileSuggestion[]
  ];
  list_workspace_dir: [
    {
      workingDir: string;
      relativeDir?: string | null;
    },
    WorkspaceFileSuggestion[]
  ];
  get_workspace_git_snapshot: [{ workingDir: string }, WorkspaceGitSnapshot];
  get_workspace_file_diff: [{ workingDir: string; filePath: string; committed?: boolean | null }, WorkspaceFileDiff];
  get_workspace_file_preview: [{ workingDir: string; filePath: string }, WorkspaceFilePreview];
  get_workspace_media_preview: [
    { workingDir: string; filePath: string },
    WorkspaceMediaPreview,
  ];
  window_control: [
    {
      action: 'close' | 'minimize' | 'toggle-fullscreen' | 'exit-fullscreen';
    },
    void
  ];

  // 会话管理
  launch_claude_code: [
    {
      envName: string;
      permMode?: string;
      workingDir?: string;
      resumeSessionId?: string;
      client?: 'claude' | 'codex' | 'opencode' | 'agy' | null;
      codexIsolated?: boolean | null;
    },
    Session
  ];
  create_interactive_session: [
    {
      envName: string;
      permMode?: string | null;
      workingDir?: string | null;
      resumeSessionId?: string | null;
      client?: 'claude' | 'codex' | 'opencode' | 'agy' | null;
      codexIsolated?: boolean | null;
      launchTraceId?: string | null;
    },
    Session
  ];
  record_session_launch_trace: [
    {
      event: string;
      details?: Record<string, unknown> | null;
    },
    void
  ];
  get_session_launch_log_path: [void, string];
  list_interactive_sessions: [void, Session[]];
  list_runtime_recovery_candidates: [void, RuntimeRecoveryCandidate[]];
  dismiss_runtime_recovery_candidate: [{ runtimeId: string }, void];
  stop_interactive_session: [{ sessionId: string }, void];
  focus_interactive_session: [{ sessionId: string }, void];
  open_interactive_session_in_terminal: [
    { sessionId: string; terminalType?: TmuxAttachTerminalType | null },
    void
  ];
  close_interactive_session: [{ sessionId: string }, void];
  minimize_interactive_session: [{ sessionId: string }, void];
  write_interactive_input: [{ sessionId: string; data: string }, void];
  get_interactive_session_output: [
    { sessionId: string; sinceSeq?: number | null },
    InteractiveReplayBatch
  ];
  get_interactive_session_events: [
    { sessionId: string; sinceSeq?: number | null },
    ReplayBatch
  ];
  list_unified_sessions: [void, UnifiedSessionInfo[]];
  get_session_events: [
    { runtimeId: string; sinceSeq?: number | null },
    ReplayBatch
  ];
  send_session_input: [
    { runtimeId: string; input: RuntimeInput },
    void
  ];
  stop_unified_session: [{ runtimeId: string }, void];
  attach_channel: [{ runtimeId: string; channel: ChannelKind }, void];
  detach_channel: [{ runtimeId: string; channel: ChannelKind }, void];
  bind_session_to_bot: [{ request: BindSessionToBotRequest }, BotBindingInfo];
  list_session_bot_bindings: [{ runtimeId?: string | null }, BotBindingInfo[]];
  get_session_bot_binding_outbox: [{ bindingId?: string | null }, BotBindingOutboxFrame[]];
  send_bot_bound_session_input: [{ request: BotBindingInboundRequest }, void];
  process_bot_binding_requests: [void, BotBindingInfo[]];
  debug_compare_sessions: [void, UnifiedSessionDebugComparison];
  resize_interactive_session: [{ sessionId: string; cols: number; rows: number }, void];
  create_managed_session: [
    {
      envName: string;
      permMode?: string | null;
      workingDir?: string | null;
      resumeSessionId?: string | null;
      initialPrompt?: string | null;
    },
    ManagedSessionSummary
  ];
  create_headless_session: [
    {
      envName: string;
      permMode?: string | null;
      workingDir?: string | null;
      resumeSessionId?: string | null;
      initialPrompt?: string | null;
    },
    HeadlessSessionSummary
  ];
  list_managed_sessions: [void, ManagedSessionSummary[]];
  list_headless_sessions: [void, HeadlessSessionSummary[]];
  send_to_managed_session: [
    {
      runtimeId: string;
      text: string;
    },
    void
  ];
  send_to_headless_session: [
    {
      runtimeId: string;
      text: string;
    },
    void
  ];
  get_managed_session_events: [
    {
      runtimeId: string;
      sinceSeq?: number | null;
    },
    ReplayBatch
  ];
  get_headless_session_events: [
    {
      runtimeId: string;
      sinceSeq?: number | null;
    },
    ReplayBatch
  ];
  stop_managed_session: [
    {
      runtimeId: string;
    },
    void
  ];
  remove_managed_session: [
    {
      runtimeId: string;
    },
    void
  ];
  stop_headless_session: [
    {
      runtimeId: string;
    },
    void
  ];
  respond_headless_permission: [
    {
      requestId: string;
      approved: boolean;
      responder?: string | null;
    },
    void
  ];
  remove_headless_session: [
    {
      runtimeId: string;
    },
    void
  ];
  preflight_codex_model_migration: [
    {
      envName: string;
      workingDir: string;
      codexIsolated?: boolean | null;
    },
    CodexModelMigrationPreflightResult
  ];
  create_native_session: [
    {
      provider: 'claude' | 'codex' | 'agy';
      envName: string;
      permMode?: string | null;
      runtimePermMode?: string | null;
      workingDir?: string | null;
      initialPrompt: string;
      initialDisplayPrompt?: string | null;
      sharedMemories?: Array<SharedMemoryRef>;
      initialImages?: NativePromptImageInput[] | null;
      initialAnnotations?: SessionPromptAnnotation[] | null;
      providerSessionId?: string | null;
      effort?: string | null;
      model?: string | null;
      seedBoundaryMessageCount?: number | null;
      /** Claude only: fork the parent transcript up to and including this message uuid. */
      forkFromMessageId?: string | null;
      /**
       * Per-Composer Dynamic Routing opt-in snapshot (null/omitted = legacy
       * direct launch). Core-owned wire type shared with the Rust backend.
       */
      routerLaunchDraft?: RouterLaunchDraft | null;
      resumeRouterFromRuntimeId?: string | null;
      codexMigrationProofToken?: string | null;
      codexIsolated?: boolean | null;
    },
    NativeSessionSummary
  ];
  list_native_sessions: [void, NativeSessionSummary[]];
  list_workspace_session_references: [{ workingDir: string; currentRuntimeId?: string | null }, WorkspaceSessionReference[]];
  read_workspace_session_reference: [{ workingDir: string; runtimeId: string }, WorkspaceSessionReferenceContent];
  send_workspace_session_handoff: [{ workingDir: string; sourceRuntimeId: string; targetRuntimeId: string; text: string; clientMessageId: string }, void];
  send_native_session_input: [
    {
      runtimeId: string;
      text: string;
      clientMessageId?: string | null;
      displayText?: string | null;
      images?: NativePromptImageInput[] | null;
      annotations?: SessionPromptAnnotation[] | null;
    },
    void
  ];
  flush_native_session_input_queue: [{ runtimeId: string }, void];
  steer_native_session_input_queue: [
    { runtimeId: string; expectedCommandId: string },
    'injected' | 'fallback' | 'unchanged'
  ];
  get_native_quota_resume: [{ runtimeId: string }, NativeQuotaResume | null];
  set_native_quota_resume: [{ runtimeId: string; incidentSeq: number; enabled: boolean }, NativeQuotaResume | null];
  get_native_session_input_queue: [{ runtimeId: string }, NativeQueuedInputSnapshotItem[]];
  cancel_native_session_queued_input: [
    { runtimeId: string; clientMessageId: string },
    number
  ];
  respond_native_session_permission: [
    {
      runtimeId: string;
      requestId: string;
      approved: boolean;
    },
    void
  ];
  respond_native_session_prompt: [
    {
      runtimeId: string;
      toolUseId: string;
      expectedAttentionSeq: number;
      promptType: 'ask_user_question' | 'plan_exit';
      displayText?: string | null;
      answers: Record<string, string>;
      annotations?: Record<string, InteractivePromptAnnotation> | null;
      promptAnnotations?: SessionPromptAnnotation[] | null;
    },
    void
  ];
  rewind_native_session_files: [
    {
      runtimeId: string;
      checkpointId: string;
    },
    void
  ];
  query_native_session_usage: [
    {
      runtimeId: string;
    },
    void
  ];
  get_native_session_events: [
    {
      runtimeId: string;
      sinceSeq?: number | null;
      limit?: number | null;
      preview?: boolean;
    },
    ReplayBatch
  ];
  get_native_session_event_page: [
    {
      runtimeId: string;
      afterSeq?: number | null;
      snapshotNewestSeq?: number | null;
      limit: number;
      foldTextThroughSeq?: number;
    },
    NativeEventReplayPage
  ];
  read_prompt_image_attachment: [
    {
      storagePath: string;
      mediaType: string;
    },
    string
  ];
  stop_native_session: [
    {
      runtimeId: string;
      source?: string | null;
      expectedCommandId?: string | null;
    },
    void
  ];
  stop_native_background_task: [
    {
      runtimeId: string;
      taskId: string;
    },
    void
  ];
  update_native_session_settings: [
    {
      runtimeId: string;
      envName?: string | null;
      permMode?: string | null;
      effort?: string | null;
      model?: string | null;
      forceRestart?: boolean | null;
    },
    void
  ];
  set_native_session_runtime_perm_mode: [
    {
      runtimeId: string;
      runtimePermMode?: string | null;
      attentionId?: string | null;
      expectedAttentionSeq?: number | null;
    },
    void
  ];
  handoff_native_session_to_terminal: [
    {
      runtimeId: string;
      terminalType?: NativeTerminalType | null;
      allowBackgroundTaskTermination?: boolean | null;
    },
    NativeHandoffResult
  ];
  launch_opencode_web: [
    {
      workingDir?: string | null;
      envName?: string | null;
    },
    void
  ];
  list_sessions: [void, Session[]];
  stop_session: [{ sessionId: string }, void];  // 修正：后端参数是 session_id
  remove_session: [{ id: string }, void];
  focus_session: [{ id: string }, void];
  close_session: [{ id: string }, void];
  minimize_session: [{ id: string }, void];
  arrange_sessions: [{ layout: string }, void];
  check_arrange_support: [void, boolean];

  // 使用统计
  get_usage_stats: [
    void | {
      source?: 'claude' | 'codex' | 'opencode' | 'agy' | null;
      force?: boolean;
    },
    AnalyticsUsageStats
  ];
  get_usage_history: [{ days: number }, UsageHistoryEntry[]];
  get_continuous_usage_days: [void, number];
  check_ccem_installed: [void, boolean];
  check_claude_installed: [void, boolean];
  check_codex_installed: [void, boolean];
  check_agy_installed: [void, boolean];
  check_opencode_installed: [void, boolean];
  check_tmux_installed: [void, boolean];
  get_platform_capabilities: [void, PlatformCapabilities];
  collect_doctor_report: [void, unknown];

  // 历史记录
  get_conversation_history: [void, ConversationHistoryEntry[]];
  get_conversation_messages: [{ projectId: string }, ConversationMessage[]];
  get_conversation_segments: [
    { projectId: string },
    ConversationSegment[]
  ];

  // Skills
  search_skills_stream: [{ query: string }, void];
  list_installed_skills: [void, InstalledSkill[]];
  list_workspace_skills: [
    { workingDir?: string | null; provider?: string | null; codexIsolated?: boolean | null },
    InstalledSkill[]
  ];
  list_workspace_commands: [
    { workingDir?: string | null; provider?: string | null; codexIsolated?: boolean | null },
    WorkspaceCommand[]
  ];
  read_skill_files: [{ skillFiles: string[] }, SelectedSkillContent[]];
  get_ccem_agent_skill_status: [void, CcemAgentSkillStatus];
  install_ccem_agent_skill: [void, CcemAgentSkillStatus];
  install_skill: [{ packageId: string; global: boolean }, void];  // 修正：后端参数是 package_id + global
  uninstall_skill: [{ name: string; global: boolean; path?: string }, void];

  // Cron 任务
  list_cron_tasks: [void, CronTask[]];
  add_cron_task: [
    {
      name: string;
      cronExpression: string;
      prompt: string;
      workingDir: string;
      envName?: string | null;
      executionProfile?: 'conservative' | 'standard' | 'autonomous' | null;
      maxBudgetUsd?: number | null;
      allowedTools?: string[] | null;
      disallowedTools?: string[] | null;
      requiredSkills?: string[] | null;
      timeoutSecs?: number;
      templateId?: string | null;
      wecomNotification?: CronWecomNotification | null;
  hermesNotification?: CronHermesNotification | null;
    },
    CronTask
  ];
  update_cron_task: [
    {
      id: string;
      name?: string;
      cronExpression?: string;
      prompt?: string;
      workingDir?: string;
      envName?: string | null;
      executionProfile?: 'conservative' | 'standard' | 'autonomous' | null;
      maxBudgetUsd?: number | null;
      allowedTools?: string[] | null;
      disallowedTools?: string[] | null;
      requiredSkills?: string[] | null;
      timeoutSecs?: number;
      wecomNotification?: CronWecomNotification | null;
  hermesNotification?: CronHermesNotification | null;
      clearHermesNotification?: boolean;
    },
    CronTask
  ];
  delete_cron_task: [{ id: string }, void];
  toggle_cron_task: [{ id: string }, void];
  get_cron_task_runs: [{ taskId: string }, CronTaskRun[]];
  retry_cron_task: [{ id: string }, void];
  get_cron_run_detail: [{ runId: string }, CronRunDetail];
  list_cron_templates: [void, CronTemplate[]];
  get_cron_next_runs: [{ schedule: string; count: number }, string[]];
  generate_cron_task_stream: [{ prompt: string }, void];

  // 终端
  detect_terminals: [void, TerminalInfo[]];
  list_tmux_attach_terminals: [void, TmuxAttachTerminalInfo[]];
  get_preferred_terminal: [void, string | null];
  set_preferred_terminal: [{ terminalType: string }, void];

  // IDE 同步
  sync_vscode_projects: [void, VSCodeProject[]];
  sync_jetbrains_projects: [void, JetBrainsProject[]];
  open_directory_dialog: [void, string | null];
  open_files_dialog: [{ defaultDir?: string | null } | void, string[]];
  save_file_dialog: [{ content: string; defaultName: string }, boolean];

  // 远程加载
  load_from_remote: [
    { url: string; key: string; secret: string },
    LoadResult
  ];

  // 其他
  get_default_working_dir: [void, string | null];
}

// ============================================
// 类型定义
// ============================================

export interface AppConfig {
  favorites: FavoriteProject[];
  recent: RecentProject[];
  vscodeProjects: VSCodeProject[];
  jetbrainsProjects: JetBrainsProject[];
  defaultWorkingDir?: string;
}

export interface AppUpdateMetadata {
  version: string;
  currentVersion: string;
  channel: 'beta' | 'stable';
  releaseTag: string;
  releaseUrl: string;
  date?: string | null;
  body?: string | null;
}

export interface AppUpdateProgressEvent {
  phase: 'download-started' | 'download-progress' | 'download-finished' | 'installed';
  version: string;
  downloaded: number;
  total?: number | null;
}

export interface FavoriteProject {
  path: string;
  name: string;
}

export interface RecentProject {
  path: string;
  lastUsed: string;
}

export interface VSCodeProject {
  path: string;
  syncedAt: string;
}

export interface JetBrainsProject {
  path: string;
  ide: string;
  syncedAt: string;
}

export interface DesktopSettings {
  theme: string;
  language?: 'zh' | 'en';
  autoStart: boolean;
  startMinimized: boolean;
  closeToTray: boolean;
  desktopPetEnabled?: boolean;
  desktopNotificationsEnabled?: boolean;
  notifyOnTaskCompleted?: boolean;
  notifyOnTaskFailed?: boolean;
  notifyOnActionRequired?: boolean;
  defaultMode?: string;
  performanceMode?: 'auto' | 'reduced' | 'default';
  aiEnhanced?: boolean;
  aiEnvName?: string | null;
  /** null/undefined = legacy all-enabled; string[] = explicit enable list */
  enabledEnvironments?: string[] | null;
  proxyDebugEnabled?: boolean;
  proxyDebugCodexUpstreamBaseUrl?: string;
  proxyDebugLogMaxBytes?: number;
  proxyDebugRecordMode?: string;
  agyPath?: string | null;
}

export interface PetNotificationReadState {
  readNotificationIds: string[];
}

export interface PetOpenSessionRequest {
  notificationId: string;
  runtimeId: string;
  providerSessionId?: string | null;
  provider?: string | null;
  status: string;
  markRead: boolean;
}

export interface TelegramSettings {
  enabled: boolean;
  botToken?: string | null;
  allowedUserIds?: number[];
  allowedChatId?: number | null;
  notificationsChatId?: number | null;
  notificationsThreadId?: number | null;
  defaultEnvName?: string | null;
  defaultPermMode?: string | null;
  defaultWorkingDir?: string | null;
  topicBindings?: TelegramTopicBinding[];
  useChannelMonitor?: boolean;
  preferences?: TelegramBridgePreferences;
}

export interface TelegramTopicBinding {
  threadId: number;
  projectDir: string;
  preferredEnv?: string | null;
  preferredPermMode?: string | null;
  activeRuntimeId?: string | null;
  lastClaudeSessionId?: string | null;
  createdAt: string;
}

export interface TelegramBridgePreferences {
  showToolCalls: boolean;
  showLowRiskTools: boolean;
  flushIntervalMs: number;
}

export interface TelegramBridgeStatus {
  configured: boolean;
  running: boolean;
  botUsername?: string | null;
  lastError?: string | null;
  allowedChatId?: number | null;
}

export interface TelegramForumTopic {
  threadId: number;
  name: string;
  iconColor?: number | null;
  isBound: boolean;
  boundProject?: string | null;
}

export interface WeixinSettings {
  enabled: boolean;
  apiBaseUrl: string;
  botToken?: string | null;
  botAccountId?: string | null;
  allowedPeerIds?: string[];
  defaultEnvName?: string | null;
  defaultPermMode?: string | null;
  defaultWorkingDir?: string | null;
  flushIntervalMs: number;
}

export interface WeixinBridgeStatus {
  configured: boolean;
  running: boolean;
  botAccountId?: string | null;
  lastError?: string | null;
}

export interface WeixinLoginSession {
  sessionKey: string;
  status: 'pending' | 'scanned' | 'confirmed' | 'expired' | 'failed' | string;
  qrCodeUrl?: string | null;
  message: string;
  botAccountId?: string | null;
  expiresAt?: string | null;
}

export interface WecomSettings {
  enabled: boolean;
  bots: WecomBotConfig[];
}

export type WecomTaskBindingTargetType = 'user' | 'group';

export interface WecomBotConfig {
  id: string;
  name?: string;
  botId: string;
  secret?: string | null;
  enabled: boolean;
  workspaceDir: string;
  adminUserIds: string[];
  allowedUserIds: string[];
  allowedGroupChatIds: string[];
  allowedIntents: string[];
  userAccessPolicy: string;
  requireMention: boolean;
  mentionPatterns: string[];
  adminPermMode: string;
  userPermMode: string;
  defaultEnvName?: string | null;
  taskBindingDefaultTargetType?: WecomTaskBindingTargetType | null;
  taskBindingDefaultPeerId?: string | null;
  taskBindingAutoSendCard?: boolean;
  wsUrl: string;
}

export interface WecomTaskBindingDefault {
  botId: string;
  targetType: WecomTaskBindingTargetType;
  peerId: string;
  autoSendCard: boolean;
}

export interface WecomTaskBindingTargetOption {
  targetType: WecomTaskBindingTargetType;
  peerId: string;
  label: string;
  isDefault: boolean;
}

export interface WecomTaskBindingOption {
  botId: string;
  name: string;
  autoSendCard: boolean;
  targets: WecomTaskBindingTargetOption[];
}

export interface WecomBridgeStatus {
  configured: boolean;
  running: boolean;
  activeBotCount: number;
  lastError?: string | null;
  bots: WecomBotStatus[];
}

export interface WecomBotStatus {
  id: string;
  botId: string;
  name: string;
  configured: boolean;
  running: boolean;
  lastError?: string | null;
  connectedAt?: string | null;
}

export interface ProxyDebugState {
  enabled: boolean;
  running: boolean;
  listenPort?: number;
  baseUrl?: string;
  codexUpstreamBaseUrl: string;
  logMaxBytes: number;
  recordMode: string;
  routeCount: number;
  metrics: ProxyMetrics;
}

export interface ProxyMetrics {
  totalRequests: number;
  successRequests: number;
  failedRequests: number;
  routeNotFoundRequests: number;
  avgResponseMs: number;
  activeConnections: number;
}

/**
 * Router service error returned by get/update_session_router and
 * restart_native_session_direct. Re-exported from the pure conflict module so
 * the CAS handling logic and its contract live together and stay unit-tested.
 */
export type { RouterServiceError } from './routerConflict';

/** Payload of the `native-session-router-updated` event. */
export interface SessionRouterUpdatedEvent {
  runtimeId: string;
  router: SessionRouterState;
  reason: string;
}

/**
 * Per-Composer Dynamic Routing opt-in carried by the FIRST
 * `create_native_session` submit. Null/omitted = legacy single-environment
 * (direct) launch; an opted-in draft always carries the full snapshot (there
 * is no partial frontend shape). Owned by @ccem/core (shared wire contract
 * with the Rust backend); re-exported here for the IPC layer's convenience.
 */
export type { RouterLaunchDraft };

export interface ManagedSessionSummary {
  runtime_id: string;
  claude_session_id?: string | null;
  pid?: number | null;
  project_dir: string;
  env_name: string;
  perm_mode: string;
  source: ManagedSessionSource;
  status: string;
  created_at: string;
  is_active: boolean;
  last_event_seq?: number | null;
}

export type NativeProvider = 'claude' | 'codex' | 'agy';

export type CodexModelMigrationPreflightResult =
  | {
      status: 'affected';
      model: 'gpt-5.4';
      replacement: 'gpt-5.6-terra';
      proofToken: string;
    }
  | {
      status: 'affected';
      model: 'gpt-5.4-mini';
      replacement: 'gpt-5.6-luna';
      proofToken: string;
    }
  | {
      status: 'unaffected' | 'unknown';
    };

export interface PlatformCapabilities {
  os: 'windows' | 'macos' | 'linux' | 'unknown';
  isWindows: boolean;
  isMacos: boolean;
  isLinux: boolean;
  tmuxSupported: boolean;
  tmuxInstalled: boolean;
  interactiveTmuxSupported: boolean;
  externalTerminalLaunchSupported: boolean;
  nativeRuntimeSupported: boolean;
  headlessRuntimeSupported: boolean;
  tmuxInstallCommand?: string | null;
}

export type NativeTransport =
  | 'native_sdk'
  | 'interactive_terminal'
  | 'external_web'
  | 'headless';

export type NativeTerminalType = 'terminalapp' | 'iterm2';

export type NativeBackgroundTaskStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'stopping'
  | 'settling'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'interrupted';

export interface NativeBackgroundTaskUsage {
  total_tokens: number;
  tool_uses: number;
  duration_ms: number;
}

export interface NativeBackgroundTask {
  task_id: string;
  tool_use_id?: string | null;
  task_type?: string | null;
  subagent_type?: string | null;
  workflow_name?: string | null;
  description: string;
  status: NativeBackgroundTaskStatus;
  started_at: string;
  updated_at: string;
  progress_summary?: string | null;
  last_tool_name?: string | null;
  usage?: NativeBackgroundTaskUsage | null;
  terminal_summary?: string | null;
  output_file?: string | null;
  error?: string | null;
  skip_transcript?: boolean | null;
  stop_request_id?: string | null;
  stop_failed?: boolean | null;
}

/**
 * One prompt still owned by the backend native input queue: not yet admitted
 * by the helper, so no persisted `user_prompt` event exists for it yet.
 */
export interface NativeQueuedInputSnapshotItem {
  client_message_id: string;
  display_text: string;
  images?: SessionPromptImage[];
  annotations?: SessionPromptAnnotation[];
  delivery_state: 'pending' | 'dispatching' | 'delivery_uncertain';
}

/**
 * Foreground lifecycle projection from the Rust coordinator: ids, states and
 * counts only — never prompt bodies, image paths, env vars or secrets.
 */
export interface NativeLifecycleProjection {
  state_revision: number;
  adapter: 'full_lifecycle' | 'legacy_serial' | string;
  /** Optional fields let newer coordinator snapshots remain additive. */
  helper_incarnation?: number | null;
  protocol_error?: string | null;
  queue_count?: number;
  active_command_id?: string | null;
  active_helper_incarnation?: number | null;
  active_phase?:
    | 'dispatching'
    | 'uncertain'
    | 'helper_admitted'
    | 'sdk_queued'
    | 'sdk_started'
    | string
    | null;
  settings_pending: boolean;
  settings_state?: 'pending' | 'applied' | 'deferred' | 'failed' | string | null;
  delivery_uncertain_count: number;
  query_generation: number;
  conversation_epoch: number;
  capabilities: string[];
}

export interface RuntimeConfigOptionChoice {
  value: string;
  name?: string | null;
  description?: string | null;
}

export interface RuntimeConfigOptionsState {
  current_model?: string | null;
  current_effort?: string | null;
  supports_effort: boolean;
  models: RuntimeConfigOptionChoice[];
  efforts: RuntimeConfigOptionChoice[];
}

export interface NativeQuotaResume {
  incident_seq: number;
  reset_at: string;
  enabled: boolean;
}

export interface NativeSessionSummary {
  /** Workers report to a parent and never request their own prompt suggestions. */
  report_to?: string | null;
  runtime_id: string;
  provider: NativeProvider;
  codex_isolated?: boolean | null;
  transport: NativeTransport;
  provider_session_id?: string | null;
  display_title?: string | null;
  display_title_revision?: number;
  initial_user_prompt?: string | null;
  project_dir: string;
  env_name: string;
  perm_mode: string;
  runtime_perm_mode?: string | null;
  effort?: string | null;
  /** Requested task model; provider acceptance is reported separately. */
  model?: string | null;
  /** Live provider-advertised config options (e.g. Antigravity ACP). */
  config_options?: RuntimeConfigOptionsState | null;
  pending_env_name?: string | null;
  pending_effort?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  is_active: boolean;
  last_event_seq?: number | null;
  seed_boundary_message_count?: number | null;
  can_handoff_to_terminal: boolean;
  background_tasks?: NativeBackgroundTask[];
  last_error?: string | null;
  /** Public router state when this session is routed (mirrors Rust field). */
  router?: SessionRouterState | null;
  /** Coordinator-backed foreground lifecycle projection, when available. */
  lifecycle?: NativeLifecycleProjection | null;
}

export interface NativeHandoffResult {
  status: 'opened' | 'pending';
}

export type ManagedSessionSource =
  | { type: 'desktop' }
  | { type: 'telegram'; chat_id: number; thread_id: number }
  | { type: 'weixin'; peer_id: string }
  | { type: 'wecom'; bot_id: string; peer_id: string }
  | { type: 'cron'; task_id: string };

export interface RuntimeRecoveryCandidate {
  runtime_id: string;
  runtime_kind: 'interactive' | 'headless';
  claude_session_id: string;
  project_dir: string;
  env_name: string;
  perm_mode: string;
  source: ManagedSessionSource;
  saved_at: string;
}

export interface InteractiveReplayBatch {
  gap_detected: boolean;
  oldest_available_seq?: number | null;
  newest_available_seq?: number | null;
  chunks: InteractiveOutputChunk[];
}

export interface InteractiveOutputChunk {
  session_id: string;
  seq: number;
  occurred_at: string;
  data: string;
}

export type HeadlessSessionSummary = ManagedSessionSummary;

export type ChannelKind =
  | { kind: 'desktop_ui' }
  | { kind: 'telegram'; chat_id: number; thread_id?: number | null }
  | { kind: 'weixin'; peer_id: string }
  | { kind: 'wecom'; bot_id: string; peer_id: string }
  | {
      kind: 'bot_binding';
      binding_id: string;
      platform: 'telegram' | 'weixin' | 'wecom';
      peer_id: string;
      thread_id?: string | null;
      bot_id?: string | null;
    };

export interface AttachedChannelInfo {
  kind: ChannelKind;
  connected_at: string;
  label?: string | null;
}

export type RuntimeInput =
  | { type: 'message'; text: string }
  | { type: 'approval'; approved: boolean; responder?: string | null }
  | { type: 'raw_terminal'; data: string };

export interface BindSessionToBotRequest {
  runtime_id: string;
  platform: 'telegram' | 'weixin' | 'wecom';
  peer_id: string;
  thread_id?: string | null;
  bot_id?: string | null;
  task_title?: string | null;
  task_summary?: string | null;
  send_task_card?: boolean;
}

export interface BotBindingInfo {
  binding_id: string;
  runtime_id: string;
  task_id: string;
  platform: 'telegram' | 'weixin' | 'wecom';
  peer_id: string;
  thread_id?: string | null;
  bot_id?: string | null;
  task_title: string;
  task_summary?: string | null;
  send_task_card?: boolean;
  correlation_marker: string;
  task_card_message_id?: string | null;
  delivery_status: BotBindingDeliveryStatus;
  last_delivery_error?: string | null;
  delivered_at?: string | null;
  connected_at: string;
}

export type BotBindingDeliveryStatus =
  | 'bound_only'
  | 'pending'
  | 'delivered'
  | 'failed';

export type BotBindingOutboxFrameKind =
  | 'task_card'
  | 'event_update'
  | 'interactive_output'
  | 'inbound_command'
  | 'permission_prompt'
  | 'session_completed'
  | 'error';

export interface BotBindingOutboxFrame {
  frame_id: string;
  binding_id: string;
  runtime_id: string;
  task_id: string;
  kind: BotBindingOutboxFrameKind;
  title: string;
  text: string;
  quoted_task_id?: string | null;
  correlation_marker?: string | null;
  delivery_message_id?: string | null;
  occurred_at: string;
}

export interface BotBindingInboundRequest {
  binding_id: string;
  text: string;
  quoted_task_id?: string | null;
  responder?: string | null;
}

export interface UnifiedSessionInfo {
  id: string;
  runtime_kind: 'interactive' | 'headless';
  source: ManagedSessionSource;
  status: string;
  project_dir: string;
  env_name: string;
  perm_mode: string;
  created_at: string;
  is_active: boolean;
  pid?: number | null;
  claude_session_id?: string | null;
  tmux_target?: string | null;
  client?: string | null;
  channels: AttachedChannelInfo[];
}

export interface UnifiedSessionDebugComparison {
  headless_count: number;
  interactive_count: number;
  unified_count: number;
  matched: boolean;
}

export interface WorkspaceFileSuggestion {
  absolute_path: string;
  relative_path: string;
  display_name: string;
  is_dir: boolean;
}

export interface WorkspaceGitChangedFile {
  path: string;
  status: string;
  additions?: number | null;
  deletions?: number | null;
}

export interface WorkspaceGitSnapshot {
  is_repo: boolean;
  root?: string | null;
  branch?: string | null;
  sha?: string | null;
  upstream?: string | null;
  dirty_count: number;
  files: WorkspaceGitChangedFile[];
  error?: string | null;
}

/** Workspace file detected as written/modified at or after a point in time. */
export interface WorkspaceRecentFile {
  /** Path relative to the scanned working dir, forward slashes. */
  path: string;
  modified_ms: number;
  byte_size: number;
}

export type WorkspaceDiffLineKind = 'context' | 'addition' | 'deletion' | 'hunk' | 'meta';

export interface WorkspaceDiffLine {
  kind: WorkspaceDiffLineKind;
  text: string;
  old_line?: number | null;
  new_line?: number | null;
}

export interface WorkspaceFileDiff {
  path: string;
  is_repo: boolean;
  is_binary: boolean;
  is_untracked: boolean;
  additions: number;
  deletions: number;
  lines: WorkspaceDiffLine[];
  truncated: boolean;
  error?: string | null;
  /** Short SHA when the diff was resolved from the file's latest commit. */
  commit?: string | null;
}

export interface WorkspaceFilePreview {
  path: string;
  content: string;
  byte_size: number;
  is_binary: boolean;
  truncated: boolean;
}

export type WorkspaceMediaKind = 'image' | 'audio' | 'video' | 'unsupported';

export interface WorkspaceMediaPreview {
  path: string;
  kind: WorkspaceMediaKind;
  media_type: string;
  data_url?: string | null;
  byte_size: number;
  error?: string | null;
}

export interface ReplayBatch {
  source_available?: boolean;
  gap_detected: boolean;
  truncated?: boolean;
  unloaded_gap_starts?: number[];
  oldest_available_seq?: number | null;
  newest_available_seq?: number | null;
  events: SessionEventRecord[];
}

export interface NativeEventReplayPage {
  source_available: boolean;
  gap_detected: boolean;
  decode_failure_count: number;
  oversized_event_count: number;
  oldest_available_seq?: number | null;
  snapshot_newest_seq?: number | null;
  next_cursor?: number | null;
  has_more: boolean;
  events: SessionEventRecord[];
}

export interface SessionEventRecord {
  runtime_id: string;
  seq: number;
  occurred_at: string;
  /** Historical display pages only. The regular fields name the last delta. */
  delta_start_seq?: number;
  delta_started_at?: string;
  payload: SessionEventPayload;
}

export type UserInputKind = 'question' | 'plan_entry' | 'plan_exit';

export type ToolCategory =
  | { category: 'user_input'; kind: UserInputKind; raw_name: string }
  | { category: 'file_op'; raw_name: string }
  | { category: 'execution'; raw_name: string }
  | { category: 'search'; raw_name: string }
  | { category: 'task_mgmt'; raw_name: string }
  | { category: 'unknown'; raw_name: string };

export interface ToolQuestionOption {
  label: string;
  description?: string | null;
  preview?: string | null;
}

export interface InteractivePromptAnnotation {
  preview?: string;
  notes?: string;
}

export interface ToolQuestionPrompt {
  question: string;
  header?: string | null;
  multiSelect: boolean;
  options: ToolQuestionOption[];
}

export type InteractiveToolPrompt =
  | { prompt_type: 'ask_user_question'; questions: ToolQuestionPrompt[] }
  | { prompt_type: 'plan_entry' }
  | {
      prompt_type: 'plan_exit';
      allowed_prompts?: string[];
      plan_summary?: string | null;
    };

export type TerminalPromptKind = 'permission';

export interface SessionPromptImage {
  mediaType: string;
  base64Data?: string | null;
  storagePath?: string | null;
  sha256?: string | null;
  byteSize?: number | null;
  placeholder?: string | null;
}

export interface NativePromptImageInput {
  mediaType: string;
  base64Data: string;
  placeholder?: string;
}

export interface SessionPromptAnnotation {
  quote: string;
  note: string;
}

export type TodoSnapshotStatusV1 = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface TodoSnapshotItemV1 {
  id: string;
  text: string;
  status: TodoSnapshotStatusV1;
  active_text?: string;
}

export interface TodoSnapshotV1 {
  version: 1;
  provider: 'claude' | 'codex' | 'agy';
  source: 'TodoWrite' | 'TaskCreate' | 'TaskUpdate' | 'TaskList' | 'todo_list' | 'plan';
  revision: number;
  items: TodoSnapshotItemV1[];
}

export type SessionEventPayload =
  | {
      type: 'user_prompt';
      text: string;
      image_count: number;
      client_message_id?: string | null;
      images?: SessionPromptImage[] | null;
      annotations?: SessionPromptAnnotation[] | null;
      canonical_hash?: string | null;
      /** Label of the paired relay device that sent this prompt. */
      origin?: string | null;
    }
  | { type: 'system_message'; message: string }
  | {
      type: 'lifecycle';
      stage: string;
      detail: string;
      assistant_message_uuid?: string | null;
      command_id?: string | null;
      query_generation?: number | null;
    }
  | { type: 'claude_json'; message_type?: string | null; raw_json: string }
  | { type: 'stderr_line'; line: string }
  | { type: 'assistant_chunk'; text: string }
  | {
      type: 'tool_use_started';
      tool_use_id: string;
      category: ToolCategory;
      raw_name: string;
      input_summary: string;
      needs_response: boolean;
      prompt?: InteractiveToolPrompt | null;
      todo_snapshot?: TodoSnapshotV1 | null;
    }
  | {
      type: 'tool_use_completed';
      tool_use_id: string;
      raw_name: string;
      result_summary: string;
      result_content?: string | null;
      success: boolean;
      todo_snapshot?: TodoSnapshotV1 | null;
    }
  | {
      type: 'permission_required';
      request_id: string;
      tool_use_id?: string | null;
      tool_name: string;
      input_summary?: string | null;
      background_task_id?: string | null;
    }
  | {
      type: 'permission_responded';
      request_id: string;
      tool_use_id?: string | null;
      approved: boolean;
      responder: string;
    }
  | {
      type: 'checkpoint_created';
      provider: 'claude';
      checkpoint_id: string;
      provider_session_id?: string | null;
      prompt_summary?: string | null;
      source: 'claude-file-checkpoint';
    }
  | {
      type: 'files_rewound';
      provider: 'claude';
      checkpoint_id: string;
      files_changed: string[];
      insertions?: number | null;
      deletions?: number | null;
    }
  | {
      type: 'file_rewind_failed';
      provider: 'claude';
      checkpoint_id: string;
      error: string;
    }
  | { type: 'terminal_prompt_required'; prompt_kind: TerminalPromptKind; prompt_text: string }
  | { type: 'terminal_prompt_resolved'; prompt_kind: TerminalPromptKind; approved: boolean }
  | { type: 'session_completed'; reason: string; command_id?: string | null }
  | {
      type: 'interactive_response_result';
      tool_use_id: string;
      prompt_type?: 'ask_user_question' | 'plan_exit' | string | null;
      state: 'applied' | 'rejected' | 'stale_no_resolver' | string;
      control_request_id?: string | null;
      query_generation?: number | null;
    }
  | { type: 'gap_notification'; last_seen_seq: number; oldest_available_seq: number }
  | {
      type: 'input_operation';
      operation_id: string;
      client_message_ids: string[];
      provider: 'claude' | 'codex' | 'agy';
      stage: 'started' | 'completed' | 'failed' | 'unknown';
      detail: string;
      command_id?: string;
      provider_turn_id?: string;
    }
  | {
      type: 'turn_metrics';
      operation_id: string;
      provider: 'claude' | 'codex' | 'agy';
      output_tokens: number;
      elapsed_ms: number;
      generation_ms?: number;
      ttft_ms?: number;
    }
  | {
      type: 'turn_progress';
      operation_id: string;
      provider: 'claude' | 'codex' | 'agy';
      output_tokens: number;
      generation_ms?: number;
      ttft_ms?: number;
    }
  | {
      type: 'token_usage';
      operation_id?: string | null;
      provider: string;
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_creation_tokens: number;
      total_cost_usd?: number | null;
      scope?: string | null;
    }
  | {
      /** Router request LEDGER entry (one per forwarded /v1/messages request).
       *  usage is upstream self-reported (observational, not billing) and may
       *  be absent — never render absent usage as zero. */
      type: 'routed_request';
      provider: string;
      request_id: string;
      target_env: string;
      sub_route?: boolean;
      model?: string | null;
      logical_key?: string | null;
      status: number;
      complete: boolean;
      usage?: {
        input_tokens: number;
        output_tokens: number;
        cache_read_tokens: number;
        cache_creation_tokens: number;
      } | null;
    }
  | {
      type: 'context_usage';
      provider: string;
      used_tokens: number;
      max_tokens: number;
      raw_max_tokens?: number | null;
      percentage: number;
      auto_compact_threshold?: number | null;
      is_auto_compact_enabled: boolean;
      model: string;
      categories: Array<{ name: string; tokens: number }>;
    }
  | {
      type: 'session_usage';
      provider: string;
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cache_creation_tokens: number;
      cost_usd?: number | null;
      model_usage: Array<{
        model: string;
        input_tokens: number;
        output_tokens: number;
        cache_read_tokens: number;
        cache_creation_tokens: number;
        cost_usd?: number | null;
      }>;
      subscription_type?: string | null;
      rate_limits_available?: boolean;
      rate_limits?: {
        five_hour?: { utilization: number | null; resets_at: string | null } | null;
        seven_day?: { utilization: number | null; resets_at: string | null } | null;
      } | null;
    }
  | {
      type: 'runtime_settings_changed';
      state: 'deferred' | 'applied' | 'failed' | string;
      request_id?: string | null;
      query_generation?: number | null;
      env_name: string;
      effort?: string | null;
      pending_env_name?: string | null;
      pending_effort?: string | null;
    }
  | { type: 'background_tasks_changed'; tasks: NativeBackgroundTask[] }
  | { type: 'background_task_updated'; task: NativeBackgroundTask }
  | {
      type: 'runtime_config_options_updated';
      provider: string;
      current_model?: string | null;
      current_effort?: string | null;
      supports_effort: boolean;
      models: RuntimeConfigOptionChoice[];
      efforts: RuntimeConfigOptionChoice[];
    };

export interface ProxyTrafficPage {
  items: ProxyTrafficItem[];
  nextCursor?: string;
}

export interface ProxyTrafficItem {
  id: string;
  timestamp: number;
  client: string;
  sessionId: string;
  envName: string;
  method: string;
  path: string;
  query?: string;
  status: number;
  durationMs: number;
  requestBodySize: number;
  responseBodySize: number;
  promptPreview?: string;
  logDropped: boolean;
  responseIncomplete: boolean;
  logPartial: boolean;
  logDroppedBytes: number;
  reduced?: ReducedStreamLog;
}

export interface ProxyTrafficDetail {
  item: ProxyTrafficItem;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
  reduced?: ReducedStreamLog;
}

export interface ReducedStreamLog {
  finalText: string;
  finishReason?: string;
  streamStatus: string;
  firstTokenMs?: number;
  totalStreamMs?: number;
}

export type UsageStats = AnalyticsUsageStats;

export interface UsageHistoryEntry {
  date: string;
  tokens: number;
  cost: number;
}

export interface ConversationHistoryEntry {
  projectId: string;
  projectName: string;
  lastModified: string;
  messageCount: number;
}

export interface ConversationMessage {
  role: string;
  content: string;
  timestamp: string;
}

export interface ConversationSegment {
  index: number;
  startMessage: number;
  endMessage: number;
  messageCount: number;
}

export interface AgentProfileStatus {
  provider: 'claude' | 'codex';
  directory: string;
  initialized: boolean;
  isolated: boolean;
}

export interface InstalledSkill {
  managedByCcem?: boolean;
  id?: string;
  name: string;
  description: string;
  path: string;
  scope: string;
  agents: string[];
  source?: string;
  version?: string;
  provider?: string;
  skillFile?: string;
  displayName?: string;
  invocationLabel?: string;
  pluginName?: string;
  pluginMarketplace?: string;
  disabled?: boolean;
  visibility?: string;
  implicitAllowed?: boolean;
  uiMetadata?: {
    displayName?: string;
    shortDescription?: string;
    brandColor?: string;
    composerIcon?: string;
    logo?: string;
    defaultPrompt?: string;
  } | null;
  diagnostics?: string[];
}

export interface WorkspaceCommand {
  token: string;
  name: string;
  description?: string | null;
  path: string;
  scope: string;
  source: string;
  namespace?: string | null;
  provider: string;
}

export interface SelectedSkillContent {
  skillFile: string;
  directory: string;
  name?: string | null;
  description?: string | null;
  content: string;
  resourceHints: string[];
  diagnostics: string[];
}

export interface CcemAgentSkillTarget {
  agent: string;
  path: string;
  installed: boolean;
  upToDate: boolean;
}

export interface CcemAgentSkillStatus {
  name: string;
  installed: boolean;
  upToDate: boolean;
  targets: CcemAgentSkillTarget[];
}

export interface CronTask {
  id: string;
  name: string;
  cronExpression: string;
  prompt: string;
  workingDir: string;
  envName?: string | null;
  executionProfile: 'conservative' | 'standard' | 'autonomous';
  maxBudgetUsd?: number | null;
  allowedTools?: string[];
  disallowedTools?: string[];
  requiredSkills?: string[];
  enabled: boolean;
  timeoutSecs: number;
  templateId?: string | null;
  wecomNotification?: CronWecomNotification | null;
  hermesNotification?: CronHermesNotification | null;
  triggerType: string;
  parentTaskId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CronWecomNotification {
  botId?: string | null;
  peerId?: string | null;
  enabled?: boolean | null;
}

export interface TrayNativeSession {
  runtimeId: string;
  provider: string;
  providerSessionId?: string | null;
  title?: string | null;
  projectDir: string;
  status: string;
  updatedAt: string;
}

export interface TrayRuntimeSnapshot {
  currentEnv: string;
  permissionMode: string;
  nativeSessions: TrayNativeSession[];
  cronNextRuns: Record<string, string>;
  theme: string;
  sessions: Array<{
    id: string;
    client: string;
    env_name: string;
    perm_mode: string;
    working_dir: string;
    status: string;
    start_time: string;
  }>;
  cronTasks: CronTask[];
}

export interface CronTaskRun {
  hermesNotification?: CronHermesDelivery | null;
  id: string;
  taskId: string;
  startedAt: string;
  finishedAt?: string | null;
  status: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  durationMs?: number | null;
  runtimeId?: string | null;
  runtimeKind?: string | null;
  providerSessionId?: string | null;
  workingDir?: string | null;
}

export interface CronRunDetail {
  id: string;
  taskId: string;
  startTime: string;
  endTime?: string;
  status: string;
  exitCode?: number;
  output: string;
}

export interface CronTemplate {
  name: string;
  description: string;
  schedule: string;
  command: string;
}

export interface TerminalInfo {
  terminalType: string;
  displayName: string;
  available: boolean;
}

export type TmuxAttachTerminalType = 'terminalapp' | 'iterm2' | 'ghostty';

export interface TmuxAttachTerminalInfo {
  terminal_type: TmuxAttachTerminalType;
  name: string;
  installed: boolean;
  preferred: boolean;
}

export interface LoadResult {
  count: number;
  environments: LoadedEnv[];
}

export interface LoadedEnv {
  name: string;
  originalName: string;
  renamed: boolean;
}

export interface WorkspaceSessionReference {
  runtime_id: string;
  title: string;
  provider: 'claude';
  can_send: boolean;
}
export interface WorkspaceSessionReferenceContent {
  runtime_id: string;
  title: string;
  text: string;
  truncated: boolean;
  text_available: boolean;
}

// ============================================
// Self-hosted relay (remote access from phones / browsers)
// ============================================

export type RelayConnectionState =
  | 'unavailable'
  | 'unconfigured'
  | 'disconnected'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'superseded'
  | 'error';

export interface RelayDeviceView {
  deviceId: string;
  label: string;
  createdAt: string;
  lastSeenAt?: string | null;
  online: boolean;
}

export interface RelayRoute { proxyUrl: string; targetIp: string }

export interface RelayStatus {
  state: RelayConnectionState;
  error?: string | null;
  relayUrl?: string | null;
  route?: RelayRoute;
  hostId?: string | null;
  hostLabel: string;
  allowYolo: boolean;
  pairing?: { link: string; expiresAt: number } | null;
  devices: RelayDeviceView[];
}

export interface RelayCommands {
  relay_get_status: [void, RelayStatus];
  relay_configure: [{ relayUrl: string; ownerToken: string; route?: RelayRoute; label?: string | null }, RelayStatus];
  relay_disconnect: [void, RelayStatus];
  relay_create_pairing: [void, RelayStatus];
  relay_cancel_pairing: [void, RelayStatus];
  relay_list_devices: [void, RelayDeviceView[]];
  relay_revoke_device: [{ deviceId: string }, RelayStatus];
  relay_update_preferences: [{ label?: string | null; allowYolo?: boolean | null }, RelayStatus];
}
