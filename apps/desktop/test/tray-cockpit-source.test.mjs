import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const sourceDir = path.join(desktopDir, 'src');
const tauriSrcDir = path.join(desktopDir, 'src-tauri', 'src');

test('tray cockpit owns left-click while preserving the native context menu', async () => {
  const [
    traySource,
    mainSource,
    entrySource,
    appSource,
    capabilitySource,
    cssSource,
    cockpitSource,
    analyticsSource,
    zhLocaleSource,
    enLocaleSource,
    packageSource,
  ] =
    await Promise.all([
      fs.readFile(path.join(tauriSrcDir, 'tray.rs'), 'utf8'),
      fs.readFile(path.join(tauriSrcDir, 'lib.rs'), 'utf8'),
      fs.readFile(path.join(sourceDir, 'main.tsx'), 'utf8'),
      fs.readFile(path.join(sourceDir, 'App.tsx'), 'utf8'),
      fs.readFile(path.join(desktopDir, 'src-tauri', 'capabilities', 'default.json'), 'utf8'),
      fs.readFile(path.join(sourceDir, 'index.css'), 'utf8'),
      fs.readFile(path.join(sourceDir, 'pages', 'TrayCockpit.tsx'), 'utf8'),
      fs.readFile(path.join(tauriSrcDir, 'analytics.rs'), 'utf8'),
      fs.readFile(path.join(sourceDir, 'locales', 'zh.json'), 'utf8'),
      fs.readFile(path.join(sourceDir, 'locales', 'en.json'), 'utf8'),
      fs.readFile(path.join(desktopDir, 'package.json'), 'utf8'),
    ]);

  const capabilities = JSON.parse(capabilitySource);
  const packageJson = JSON.parse(packageSource);
  const trayPanelCss = cssSource.match(/\.tray-cockpit-panel \{[\s\S]*?\n\}/)?.[0];
  assert.ok(trayPanelCss, 'tray cockpit panel CSS block should exist');

  assert.match(traySource, /pub const TRAY_COCKPIT_LABEL: &str = "tray-cockpit"/);
  assert.match(traySource, /\.show_menu_on_left_click\(false\)/);
  assert.match(
    traySource,
    /on_tray_icon_event[\s\S]*MouseButton::Left[\s\S]*MouseButtonState::Up[\s\S]*rect[\s\S]*TrayCockpitAnchor::icon_rect[\s\S]*toggle_tray_cockpit/,
  );
  assert.match(traySource, /WebviewWindowBuilder::new[\s\S]*TRAY_COCKPIT_LABEL[\s\S]*index\.html\?window=tray-cockpit/);
  assert.match(traySource, /const TRAY_COCKPIT_PANEL_WIDTH: f64 = 390\.0/);
  assert.match(traySource, /const TRAY_COCKPIT_SHADOW_MARGIN_X: f64 = 32\.0/);
  assert.match(traySource, /const TRAY_COCKPIT_SHADOW_MARGIN_TOP: f64 = 8\.0/);
  assert.match(traySource, /const TRAY_COCKPIT_SHADOW_MARGIN_BOTTOM: f64 = 48\.0/);
  assert.match(traySource, /const TRAY_COCKPIT_WIDTH: f64 = TRAY_COCKPIT_PANEL_WIDTH \+ TRAY_COCKPIT_SHADOW_MARGIN_X \* 2\.0/);
  assert.match(traySource, /panel_x - TRAY_COCKPIT_SHADOW_MARGIN_X/);
  assert.match(traySource, /panel_y - TRAY_COCKPIT_SHADOW_MARGIN_TOP/);
  assert.match(traySource, /#\[tauri::command\][\s\S]*pub fn open_tray_cockpit/);
  assert.match(traySource, /pub async fn get_tray_runtime_snapshot/);
  assert.match(traySource, /fn schedule_tray_cockpit_build/);
  assert.match(traySource, /tauri::async_runtime::spawn_blocking/);
  // Plan 024: the startup prewarm is gone — the cockpit webview builds lazily
  // on first open via schedule_tray_cockpit_build.
  assert.doesNotMatch(traySource, /pub fn prepare_tray_cockpit/);

  // First open stays hidden until the frontend painted real content.
  assert.match(traySource, /const TRAY_COCKPIT_READY_EVENT: &str = "tray-cockpit-ready"/);
  assert.match(traySource, /app\.once\(TRAY_COCKPIT_READY_EVENT[\s\S]*recv_timeout\(TRAY_COCKPIT_READY_TIMEOUT\)[\s\S]*show_tray_cockpit_window/);
  // Window chrome is configured once at build, never on the per-open click path.
  const showFn = traySource.match(/fn show_tray_cockpit_window\([\s\S]*?\n\}/)?.[0];
  assert.ok(showFn, 'show_tray_cockpit_window should exist');
  assert.doesNotMatch(showFn, /configure_tray_cockpit_window|set_size|set_decorations/);
  assert.match(traySource, /configure_tray_cockpit_window\(&window\)\?;\s*Ok\(window\)/);
  // The window hugs the measured panel height.
  assert.match(traySource, /pub fn resize_tray_cockpit\(app: AppHandle, panel_height: f64\)/);
  assert.match(traySource, /inner_size\(\s*TRAY_COCKPIT_WIDTH,\s*tray_cockpit_window_height\(tray_cockpit_panel_height\(\)\)/);
  // Popover semantics: blur hides, and the icon click that caused the blur
  // must not immediately reopen it.
  assert.match(traySource, /pub fn hide_tray_cockpit_on_blur/);
  assert.match(traySource, /TRAY_COCKPIT_REOPEN_GUARD_MS/);
  assert.match(mainSource, /WindowEvent::Focused\(false\) => \{\s*tray::hide_tray_cockpit_on_blur/);
  // "In progress" lists live workspace sessions, and scheduled tasks carry
  // their next run instead of a raw cron expression.
  assert.match(traySource, /native_sessions: tray_native_sessions\(&native_manager\)/);
  assert.match(traySource, /fn tray_session_is_relevant[\s\S]*TRAY_IDLE_SESSION_MAX_AGE_HOURS/);
  assert.match(traySource, /truncate\(TRAY_NATIVE_SESSION_LIMIT\);[\s\S]*enrich_initial_user_prompts/);
  assert.match(traySource, /cron::get_cron_next_runs\(task\.cron_expression\.clone\(\), Some\(1\)\)/);

  assert.match(mainSource, /use tray::\{create_tray, TRAY_COCKPIT_LABEL\}/);
  for (const command of [
    'tray::open_tray_cockpit',
    'tray::get_tray_runtime_snapshot',
    'tray::resize_tray_cockpit',
    'analytics::get_tray_usage_stats',
  ]) {
    assert.ok(mainSource.includes(command), `${command} must be registered`);
  }
  assert.doesNotMatch(mainSource, /tray::prepare_tray_cockpit/);
  const trayUsageCommand = analyticsSource.match(
    /pub async fn get_tray_usage_stats\(\)[\s\S]*?\n\}/,
  )?.[0];
  assert.ok(trayUsageCommand, 'lightweight tray usage command should exist');
  assert.match(trayUsageCommand, /read_tray_usage_stats/);
  assert.doesNotMatch(trayUsageCommand, /refresh_usage_cache/);
  assert.match(analyticsSource, /fn read_tray_usage_stats[\s\S]*?compact_tray_usage_stats/);
  assert.match(mainSource, /window\.label\(\) == TRAY_COCKPIT_LABEL[\s\S]*api\.prevent_close\(\)[\s\S]*hide_tray_cockpit/);

  // Each webview loads only its own root; the tray never parses App.
  assert.match(entrySource, /resolveDesktopWindowRoot\(requestedWindow, nativeWindowLabel\)/);
  assert.match(entrySource, /case 'tray-cockpit':\s*return import\('\.\/pages\/TrayCockpit'\)/);
  assert.doesNotMatch(entrySource, /^import App from/m);
  assert.doesNotMatch(entrySource, /^import \{ TrayCockpit \}/m);
  assert.match(appSource, /listen<TrayOpenTabRequest>\('tray-open-tab'[\s\S]*navigateToTab\(event\.payload\.tab\)/);
  assert.deepEqual(capabilities.webviews, ['main', 'desktop-pet', 'tray-cockpit']);
  for (const permission of [
    'core:window:allow-hide',
    'core:window:allow-set-focus',
    'core:window:allow-show',
    'core:window:allow-unminimize',
  ]) {
    assert.ok(capabilities.permissions.includes(permission), `${permission} is required for tray dock actions`);
  }

  assert.match(cssSource, /html\[data-window='tray-cockpit'\]/);
  assert.match(cssSource, /--tray-bg: #141416/);
  assert.match(cssSource, /html\.light\[data-window='tray-cockpit'\][\s\S]*--tray-bg: #f6f8fb/);
  assert.match(trayPanelCss, /background-color: var\(--tray-bg\)/);
  assert.doesNotMatch(trayPanelCss, /backdrop-filter|will-change/);
  assert.doesNotMatch(cssSource, /\.tray-cockpit-body > \*/);

  assert.match(cockpitSource, /px-\[32px\] pt-2/);
  assert.match(cockpitSource, /rounded-\[14px\]/);
  // No entrance timelines: popovers appear instantly, like native menu extras.
  assert.doesNotMatch(cockpitSource, /from 'gsap'/);
  assert.doesNotMatch(cockpitSource, /function HealthRow|function ModelTypeSplit|function StatStrip/);
  assert.match(cockpitSource, /emit\('tray-cockpit-ready'\)/);
  assert.match(cockpitSource, /invoke\('resize_tray_cockpit', \{ panelHeight: height \}\)/);
  assert.match(cockpitSource, /new ResizeObserver/);
  // Env / permission pickers were dropped from the tray on purpose.
  assert.doesNotMatch(cockpitSource, /switch_tray_env|switch_tray_perm|DropdownMenu/);
  assert.match(cockpitSource, /emit\('pet-open-session', request\)/);
  assert.match(cockpitSource, /function formatNextRun/);
  assert.doesNotMatch(cockpitSource, /requestAnimationFrame\(/);
  assert.match(cockpitSource, /USAGE_STALE_MS/);
  assert.match(cockpitSource, /usage\.hourlyHistory/);
  assert.match(cockpitSource, /previewTheme === 'dark' \|\| previewTheme === 'light'/);
  assert.match(cockpitSource, /src="\/logo_preview\.png"/);
  assert.match(cockpitSource, /createTrayRefreshGate/);
  assert.match(cockpitSource, /invoke<UsageStats \| null>\('get_tray_usage_stats'\)/);
  assert.match(cockpitSource, /invoke<TrayRuntimeSnapshot>\('get_tray_runtime_snapshot'\)/);
  assert.match(cockpitSource, /invoke<UsageStats>\('get_usage_stats', \{ force: true \}\)/);
  assert.doesNotMatch(cockpitSource, /window\.setInterval/);
  assert.doesNotMatch(cockpitSource, /invoke<CronTask\[]>\('list_cron_tasks'\)/);
  assert.doesNotMatch(cockpitSource, /get_platform_capabilities|get_telegram_bridge_status|get_app_version/);
  assert.doesNotMatch(zhLocaleSource, /实时驾驶舱|预览数据/);
  assert.doesNotMatch(enLocaleSource, /Live cockpit|Preview data/);
  assert.match(cockpitSource, /WebviewWindow\.getByLabel\('main'\)/);
  assert.match(cockpitSource, /emit\('tray-open-tab'/);
  void packageSource;
});
