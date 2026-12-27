import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const petAssetDir = path.join(desktopDir, 'src', 'assets', 'pet');

async function readPngDimensions(filePath) {
  const bytes = await fs.readFile(filePath);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

test('desktop pet cat uses the image generated state sprite', async () => {
  const [overlaySource, catSource, cssSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'pages', 'PetOverlay.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'pet-overlay', 'PetOverlayCat.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8'),
  ]);

  assert.match(overlaySource, /<PetOverlayCat[\s\S]*notification=\{notifications\[0\]/);
  assert.match(catSource, /aria-label="桌面猫"/);
  assert.match(catSource, /golden-cat-imagegen-states\.png/);
  assert.match(catSource, /golden-cat-hover-rise\.png/);
  assert.match(catSource, /golden-cat-hover-puffed\.png/);
  assert.doesNotMatch(catSource, /cursorPosition/);
  assert.match(catSource, /CAT_CANVAS_CSS_SIZE = 256/);
  assert.match(catSource, /resizeCatCanvasForPixelRatio/);
  assert.match(catSource, /window\.devicePixelRatio/);
  assert.match(catSource, /CAT_SOURCE_FRAME_CSS_SIZE = 256/);
  assert.match(catSource, /CAT_LEGACY_CANVAS_SIZE = 320/);
  assert.match(catSource, /CAT_LEGACY_VISUAL_SCALE = CAT_CANVAS_CSS_SIZE \/ CAT_LEGACY_CANVAS_SIZE/);
  assert.match(catSource, /frame\.canvas\.width \/ CAT_SOURCE_FRAME_CSS_SIZE/);
  assert.match(catSource, /0\.66 \* CAT_LEGACY_VISUAL_SCALE/);
  assert.match(catSource, /24 \* CAT_LEGACY_VISUAL_SCALE/);
  assert.match(catSource, /h-\[256px\] w-\[256px\]/);
  assert.match(catSource, /-ml-\[72px\]/);
  assert.match(catSource, /pointer-events-none/);
  assert.match(catSource, /pet-overlay-cat__hit-area/);
  assert.match(catSource, /data-pet-cat-hit-area/);
  assert.match(catSource, /onPointerEnter=\{\(\) => setIsPointerHovering\(true\)\}/);
  assert.match(catSource, /onPointerLeave=\{\(\) => setIsPointerHovering\(false\)\}/);
  assert.match(catSource, /onPointerDown=\{handlePointerDown\}/);
  assert.match(catSource, /data-fur-raised=\{isFurRaised \? 'true' : 'false'\}/);
  assert.doesNotMatch(catSource, /drop-shadow|filter:\s*drop-shadow/);
  assert.match(catSource, /<canvas/);
  assert.match(catSource, /pet-overlay-cat__hover-fur/);
  assert.match(catSource, /pet-overlay-cat__hover-frame-rise/);
  assert.match(catSource, /pet-overlay-cat__hover-frame-puffed/);
  assert.match(catSource, /requestAnimationFrame/);
  assert.match(catSource, /findLargestAlphaComponent/);
  assert.match(catSource, /tone === 'failed'/);
  assert.match(catSource, /const THINKING_MESSAGE = '正在思考'/);
  assert.match(catSource, /notification\.message === THINKING_MESSAGE/);
  assert.doesNotMatch(catSource, /pet-overlay-cat__open-eye/);
  assert.doesNotMatch(catSource, /pet-overlay-cat__spark/);
  assert.doesNotMatch(cssSource, /pet-overlay-cat__spark/);
  assert.doesNotMatch(cssSource, /@keyframes pet-cat-spark-pulse/);
  assert.doesNotMatch(cssSource, /pet-cat-open-eye-blink/);
  assert.match(cssSource, /pet-overlay-cat__base/);
  assert.match(cssSource, /pet-overlay-cat__hover-fur/);
  assert.match(cssSource, /pet-overlay-cat__hit-area/);
  assert.match(cssSource, /--pet-cat-hit-left:\s*76px/);
  assert.match(cssSource, /--pet-cat-hit-top:\s*132px/);
  assert.match(cssSource, /--pet-cat-hit-width:\s*86px/);
  assert.match(cssSource, /--pet-cat-hit-height:\s*108px/);
  assert.doesNotMatch(cssSource, /--pet-cat-hit-width:\s*128px/);
  assert.match(cssSource, /--pet-cat-hover-frame-size/);
  assert.doesNotMatch(cssSource, /\.pet-overlay-cat:hover/);
  assert.match(cssSource, /\.pet-overlay-cat\[data-fur-raised='true'\]/);
  assert.match(cssSource, /@keyframes pet-cat-hover-fur-rise/);
  assert.match(cssSource, /@keyframes pet-cat-hover-fur-puffed/);
  assert.match(cssSource, /@keyframes pet-cat-hover-base-out/);

  const [stateSprite, hoverRise, hoverPuffed] = await Promise.all([
    readPngDimensions(path.join(petAssetDir, 'golden-cat-imagegen-states.png')),
    readPngDimensions(path.join(petAssetDir, 'golden-cat-hover-rise.png')),
    readPngDimensions(path.join(petAssetDir, 'golden-cat-hover-puffed.png')),
  ]);
  assert.deepEqual(stateSprite, { width: 1536, height: 1024 });
  assert.deepEqual(hoverRise, { width: 512, height: 512 });
  assert.deepEqual(hoverPuffed, { width: 512, height: 512 });
});

test('desktop pet overlay resizes its native window to visible content', async () => {
  const overlaySource = await fs.readFile(
    path.join(desktopDir, 'src', 'pages', 'PetOverlay.tsx'),
    'utf8',
  );

  assert.match(overlaySource, /ResizeObserver/);
  assert.match(overlaySource, /resize_pet_window/);
  assert.match(overlaySource, /preservePosition/);
  assert.match(overlaySource, /petOverlayContentRef/);
  assert.match(overlaySource, /lastPetWindowSizeRef\.current = null/);
  assert.match(overlaySource, /mark_pet_notification_read/);
  assert.match(overlaySource, /onDismiss=\{dismissNotification\}/);
  assert.match(overlaySource, /optimisticallyMarkNotificationRead/);
});

test('desktop pet status ignores provider history sessions', async () => {
  const overlaySource = await fs.readFile(
    path.join(desktopDir, 'src', 'pages', 'PetOverlay.tsx'),
    'utf8',
  );

  assert.doesNotMatch(overlaySource, /fetchHistorySessions\('codex'\)/);
  assert.doesNotMatch(overlaySource, /get_conversation_messages/);
  assert.doesNotMatch(overlaySource, /hydrateCodexHistorySession/);
  assert.doesNotMatch(overlaySource, /CODEX_HISTORY_RECENCY_MS/);
  assert.match(overlaySource, /displayCacheRef/);
  assert.match(overlaySource, /createSingleFlightRefreshRunner/);
  assert.match(overlaySource, /refreshRunnerRef/);
});

test('workspace selection marks live pet bubbles as read without external Codex history fallbacks', async () => {
  const workspaceSource = await fs.readFile(
    path.join(desktopDir, 'src', 'pages', 'Workspace.tsx'),
    'utf8',
  );

  assert.match(workspaceSource, /buildPetNotificationId\(provider, runtimeId, status\)/);
  assert.doesNotMatch(workspaceSource, /buildPetNotificationId\('codex', session\.id, 'running'\)/);
  assert.doesNotMatch(workspaceSource, /buildPetNotificationId\('codex', session\.id, 'stopped'\)/);
  assert.match(workspaceSource, /const refreshedSessions = await refreshWorkspaceData/);
  assert.match(workspaceSource, /const refreshedMatchingSession = refreshedSessions\?\.find/);
  assert.match(workspaceSource, /await handleSelect\(refreshedMatchingSession\)/);
});

test('desktop pet keeps the three-bubble stack close to the cat without clipping', async () => {
  const [overlaySource, bubbleSource, bubbleCss, petWindowSource, petWindowStateSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'pages', 'PetOverlay.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'pet-overlay', 'PetBubble.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'pet-overlay', 'pet-bubble.css'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'pet_window.rs'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'pet_window_state.rs'), 'utf8'),
  ]);
  const combinedPetRust = `${petWindowSource}\n${petWindowStateSource}`;

  assert.doesNotMatch(overlaySource, /max-h-\[/);
  assert.doesNotMatch(overlaySource, /overflow-hidden/);
  assert.match(overlaySource, /gap-0/);
  assert.match(overlaySource, /min-h-\[136px\] flex-col gap-1\.5/);
  assert.doesNotMatch(overlaySource, /flex-col-reverse/);
  assert.match(overlaySource, /pb-5/);

  assert.match(bubbleSource, /aria-label="关闭气泡"/);
  assert.match(bubbleSource, /onDismiss\(item\)/);
  assert.doesNotMatch(bubbleSource, /item\.statusLabel/);
  assert.doesNotMatch(bubbleSource, /animate-spin/);
  assert.match(bubbleCss, /\.pet-bubble \{[^}]*width: 208px;\s*height: 44px;/);
  assert.match(bubbleCss, /\.light \.pet-bubble \{/);
  assert.doesNotMatch(bubbleCss, /box-shadow|backdrop-filter|drop-shadow/);
  // Rust hit-tests the outer box, so only the inner surface may be transformed.
  assert.doesNotMatch(bubbleCss.match(/\.pet-bubble \{[^}]*\}/)[0], /transform|animation|overflow/);

  assert.match(combinedPetRust, /PET_WINDOW_INITIAL_WIDTH: f64 = 72\.0/);
  assert.match(combinedPetRust, /PET_WINDOW_INITIAL_HEIGHT: f64 = 72\.0/);
  assert.match(combinedPetRust, /PET_WINDOW_MAX_WIDTH: f64 = 520\.0/);
  assert.match(combinedPetRust, /PET_WINDOW_MAX_HEIGHT: f64 = 360\.0/);
  assert.doesNotMatch(combinedPetRust, /set_activation_policy|ActivationPolicy::Accessory/);
});

test('desktop pet keeps idle cat visible when enabled, hides bubbles when empty, and guards disabled state', async () => {
  const [overlaySource, bubbleSource, petWindowSource, petWindowStateSource, mainSource, recoverySource, nativeRuntimeSource, libSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'pages', 'PetOverlay.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'pet-overlay', 'PetBubble.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'pet_window.rs'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'pet_window_state.rs'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'main.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'webcontent_recovery.rs'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'native_runtime.rs'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'lib.rs'), 'utf8'),
  ]);
  const combinedPetRust = `${petWindowSource}\n${petWindowStateSource}`;

  // P1-1 & Hardening #1: default disabled until authoritative query, register listeners before initial refresh, guard in-flight refresh
  assert.match(overlaySource, /useState\(false\)/);
  assert.match(overlaySource, /get_pet_window_enabled/);
  assert.match(overlaySource, /notify_pet_window_ready/);
  assert.match(overlaySource, /listenersReady/);
  assert.match(overlaySource, /const hasNotifications = notifications\.length > 0/);
  assert.match(overlaySource, /pet-window-enabled-changed/);
  assert.match(overlaySource, /set_pet_window_content_visible/);
  assert.match(overlaySource, /\{petEnabled \? \(/);
  assert.match(overlaySource, /\{hasNotifications \? \(/);
  assert.match(overlaySource, /className=\{hasNotifications \? '-ml-\[72px\]' : 'ml-0'\}/);
  const listenIdx = overlaySource.indexOf("listen<boolean>('pet-window-enabled-changed'");
  const queryIdx = overlaySource.indexOf("invoke<boolean>('get_pet_window_enabled')");
  assert.ok(listenIdx > 0 && queryIdx > listenIdx, 'must register enabled listener before querying backend state');

  // P1-2: skip full initial-prompt enrichment on list_native_sessions and hydrate only <=3 candidates with preview:true
  assert.match(overlaySource, /includeInitialPrompts:\s*false/);
  assert.match(overlaySource, /preview:\s*true/);
  assert.match(overlaySource, /pruneDisplayCache/);
  assert.match(overlaySource, /candidateNativeSessions/);
  assert.match(libSource, /include_initial_prompts:\s*Option<bool>/);

  // P1-4 & P2-1 & P2-2 & P2-3: native Rust off-main-thread hit-testing + clipped visible rects + document.hidden sync
  assert.match(overlaySource, /set_pet_window_hit_regions/);
  assert.match(overlaySource, /set_pet_window_dragging/);
  assert.match(overlaySource, /set_pet_window_document_hidden/);
  assert.match(overlaySource, /pet-cat-hover-changed/);
  assert.match(overlaySource, /pet-window-user-moved/);
  assert.match(overlaySource, /pet-window-layout-changed/);
  assert.match(overlaySource, /window\.addEventListener\('resize'/);
  assert.match(overlaySource, /collectVisibleInteractiveRect/);
  assert.match(overlaySource, /applyPetEnabledTransition/);
  assert.match(overlaySource, /createGenerationDedupedTrigger/);
  assert.match(overlaySource, /createMountedRafScheduler/);
  assert.match(overlaySource, /mountedRef/);
  assert.match(overlaySource, /onReenableSyncSize/);
  assert.match(overlaySource, /schedulePetWindowSizeSync/);
  assert.match(overlaySource, /listenersReadyRef/);
  assert.match(overlaySource, /refreshGenerationRef/);
  assert.match(overlaySource, /setSessions\(\[\]\)/);
  assert.doesNotMatch(overlaySource, /CURSOR_HIT_TEST_INTERVAL_MS/);
  assert.doesNotMatch(overlaySource, /BUBBLE_HIT_PADDING_PX/);
  assert.match(overlaySource, /data-pet-cat-hit-area/);
  assert.match(overlaySource, /data-pet-interactive="bubble"/);
  assert.match(overlaySource, /data-pet-interactive="bubble-dismiss"/);
  assert.match(bubbleSource, /data-pet-interactive="bubble"/);
  assert.match(bubbleSource, /data-pet-interactive="bubble-dismiss"/);

  // P1-1, P1-2, P1-3, P2-1, P2-2, P2-4 & Hardening #2: epoch-scoped recovery, cancellable main-thread dispatch, atomic show, native hit-test monitor, desktop-pet window events, async GCD refresh, intact NSWindowDelegate, atomic PetDragCoordinator, same-epoch resize_seq & session_id fencing, Windows physical positioning
  assert.match(combinedPetRust, /index\.html\?window=desktop-pet/);
  assert.match(combinedPetRust, /PET_VISIBILITY_EPOCH/);
  assert.match(combinedPetRust, /PET_RESIZE_SEQ/);
  assert.match(combinedPetRust, /should_apply_pet_resize/);
  assert.match(combinedPetRust, /is_pet_resize_current/);
  assert.match(combinedPetRust, /prior_user_moved/);
  assert.match(combinedPetRust, /expected_session_id/);
  assert.match(combinedPetRust, /is_pet_epoch_active/);
  assert.match(combinedPetRust, /in_flight_epoch/);
  assert.match(combinedPetRust, /cancel_in_flight/);
  assert.match(combinedPetRust, /show_pet_window_atomically/);
  assert.match(combinedPetRust, /ensure_pet_hit_test_monitor/);
  assert.match(combinedPetRust, /try_exit_hit_test_monitor/);
  assert.match(combinedPetRust, /hit_test_pet_overlay_regions/);
  assert.match(combinedPetRust, /handle_pet_window_event/);
  assert.match(combinedPetRust, /PetDragCoordinator/);
  assert.match(combinedPetRust, /pet-window-layout-changed/);
  assert.match(combinedPetRust, /PendingPetResize/);
  assert.match(combinedPetRust, /monitor_bottom_right_physical_position/);
  assert.match(combinedPetRust, /PET_USER_MOVED/);
  assert.match(combinedPetRust, /set_pet_window_user_moved/);
  assert.match(combinedPetRust, /handle_main_window_moved/);
  assert.match(libSource, /pet_window::handle_pet_window_event/);
  assert.match(combinedPetRust, /set_pet_window_content_visible/);
  assert.match(combinedPetRust, /let effective_visible = visible && is_pet_enabled\(\)/);
  assert.match(combinedPetRust, /apply_pet_ignore_cursor_events/);
  assert.match(combinedPetRust, /get_pet_window_cursor_position/);
  assert.match(combinedPetRust, /hide pet window content/);
  assert.match(combinedPetRust, /resolve_target_monitor/);
  assert.match(combinedPetRust, /handle_webcontent_terminated/);
  assert.match(combinedPetRust, /handle_page_load/);
  assert.match(combinedPetRust, /notify_pet_window_ready/);

  assert.match(mainSource, /if \(rootName === 'main'\)\s*\{\s*initPerfLog\(\);/);
  assert.match(recoverySource, /crate::pet_window::handle_webcontent_terminated/);
  assert.match(recoverySource, /crate::pet_window::handle_page_load/);
  assert.match(libSource, /pet_window::handle_main_window_moved/);
  assert.match(nativeRuntimeSource, /"native-session-updated"/);
});

test('macOS uses the native cat, whose transparent pixels let clicks through', async () => {
  const petDir = path.join(desktopDir, 'src-tauri', 'native', 'pet');
  const files = (await fs.readdir(petDir)).filter((name) => name.endsWith('.swift'));
  const swift = (await Promise.all(files.map((name) => fs.readFile(path.join(petDir, name), 'utf8')))).join('\n');
  const libSource = await fs.readFile(path.join(desktopDir, 'src-tauri', 'src', 'lib.rs'), 'utf8');

  // AppKit stops passing clicks through by alpha once this is set, even to false.
  assert.doesNotMatch(swift, /\bignoresMouseEvents\s*=/);
  assert.match(libSource, /pet_native::set_enabled/);
});

test('every painted pet ships its pictures', async () => {
  const tauriDir = path.join(desktopDir, 'src-tauri');
  const looks = await fs.readFile(path.join(tauriDir, 'native', 'pet', 'Looks.swift'), 'utf8');
  const config = JSON.parse(await fs.readFile(path.join(tauriDir, 'tauri.conf.json'), 'utf8'));
  const ids = [...looks.matchAll(/id: "(\w+)"/g)].map((match) => match[1]).filter((id) => id !== 'golden');

  assert.ok(ids.length > 0);
  // Without its file a pet silently turns into the ginger cat.
  const files = await fs.readdir(path.join(tauriDir, 'resources', 'pets'));
  assert.deepEqual(files.filter((name) => name.endsWith('.heic')).sort(), ids.map((id) => `${id}.heic`).sort());
  assert.ok(config.bundle.resources.includes('resources/pets/'));
});

test('desktop pet cat uses step-scheduled redraws instead of unconditional 60fps canvas redraws', async () => {
  const catSource = await fs.readFile(
    path.join(desktopDir, 'src', 'components', 'pet-overlay', 'PetOverlayCat.tsx'),
    'utf8',
  );

  assert.match(catSource, /window\.setTimeout/);
  assert.match(catSource, /window\.clearTimeout/);
  assert.match(catSource, /lastDrawnFrame/);
  assert.match(catSource, /document\.hidden/);
});

test('desktop pet cat starts native window dragging', async () => {
  const [overlaySource, catSource, cssSource] = await Promise.all([
    fs.readFile(path.join(desktopDir, 'src', 'pages', 'PetOverlay.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'components', 'pet-overlay', 'PetOverlayCat.tsx'), 'utf8'),
    fs.readFile(path.join(desktopDir, 'src', 'index.css'), 'utf8'),
  ]);

  assert.match(catSource, /getCurrentWindow/);
  assert.match(catSource, /startDragging/);
  assert.match(catSource, /onDragStart/);
  assert.match(catSource, /onDragEnd/);
  assert.match(catSource, /pet-overlay-cat__hit-area/);
  assert.match(cssSource, /\.pet-overlay-cat__hit-area[\s\S]*cursor: grab/);
  assert.match(cssSource, /\.pet-overlay-cat__hit-area:active[\s\S]*cursor: grabbing/);
  assert.match(overlaySource, /handlePetDragStart/);
  assert.match(overlaySource, /handlePetDragEnd/);
  assert.match(overlaySource, /pet-window-user-moved/);
  assert.match(overlaySource, /<PetOverlayCat[\s\S]*onDragStart=\{handlePetDragStart\}[\s\S]*onDragEnd=\{handlePetDragEnd\}/);
});

test('desktop pet window never paints the shared boot splash', async () => {
  const html = await fs.readFile(path.join(desktopDir, 'index.html'), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));

  assert.match(head, /get\('window'\) === 'desktop-pet'/);
  assert.match(head, /html\[data-window='desktop-pet'\] body \{\s*background: transparent;/);
  assert.match(head, /html\[data-window='desktop-pet'\] \.ccem-boot \{\s*display: none;/);
});
