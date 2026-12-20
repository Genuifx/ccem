import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function importPetInteraction() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-pet-interaction-test-'));
  for (const name of ['petNotifications', 'petInteraction']) {
    const sourcePath = path.join(desktopDir, 'src', 'lib', `${name}.ts`);
    const source = (await fs.readFile(sourcePath, 'utf8')).replace(
      /from '\.\/petNotifications'/g,
      "from './petNotifications.mjs'",
    );
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        isolatedModules: true,
      },
    });
    await fs.writeFile(path.join(tempDir, `${name}.mjs`), output.outputText, 'utf8');
  }
  return import(pathToFileURL(path.join(tempDir, 'petInteraction.mjs')).href);
}

test('hitTestPetOverlay rejects transparent margins above bubbles and rounded corners outside cat ellipse', async () => {
  const { hitTestPetOverlay } = await importPetInteraction();

  const catRect = {
    left: 200,
    right: 286,
    top: 142.36,
    bottom: 250.36,
    width: 86,
    height: 108,
  };
  const bubbleRects = [
    { left: 12, right: 196, top: 132, bottom: 168, width: 184, height: 36 },
  ];
  const dismissRects = [
    { left: 6, right: 26, top: 126, bottom: 146, width: 20, height: 20 },
  ];

  // Transparent pixel 4px above the first bubble (away from dismiss button) MUST stay click-through.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 30, y: 128 }, catRect, bubbleRects, dismissRects, isDragging: false }),
    { hoveringCat: false, hoveringInteractive: false },
  );

  // Transparent top-left corner of cat bounding box outside border-radius:999px ellipse MUST stay click-through.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 201, y: 145 }, catRect, bubbleRects, dismissRects, isDragging: false }),
    { hoveringCat: false, hoveringInteractive: false },
  );

  // Center of cat body MUST capture cursor and raise fur.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 243, y: 196 }, catRect, bubbleRects, dismissRects, isDragging: false }),
    { hoveringCat: true, hoveringInteractive: true },
  );

  // Inside bubble body MUST capture cursor without raising cat fur.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 100, y: 150 }, catRect, bubbleRects, dismissRects, isDragging: false }),
    { hoveringCat: false, hoveringInteractive: true },
  );

  // Inside actual dismiss X button rect MUST capture cursor.
  assert.deepEqual(
    hitTestPetOverlay({ point: { x: 10, y: 130 }, catRect, bubbleRects, dismissRects, isDragging: false }),
    { hoveringCat: false, hoveringInteractive: true },
  );
});

test('didWindowMove distinguishes click-in-place and drag failures from actual user displacement', async () => {
  const { didWindowMove } = await importPetInteraction();

  assert.equal(didWindowMove({ x: 3008, y: 1552 }, { x: 3008, y: 1552 }), false);
  assert.equal(didWindowMove({ x: 3008, y: 1552 }, { x: 3009, y: 1552 }), false);
  assert.equal(didWindowMove({ x: 3008, y: 1552 }, { x: 3012, y: 1552 }), true);
  assert.equal(didWindowMove(null, { x: 3012, y: 1552 }), false);
  assert.equal(didWindowMove({ x: 3008, y: 1552 }, null), false);
});

test('hydrateNativeSessionDisplayWithGuard aborts summary fallback when disabled mid-preview', async () => {
  const { hydrateNativeSessionDisplayWithGuard } = await importPetInteraction();

  let enabled = true;
  let summaryCalls = 0;
  const displayCache = new Map();
  const baseSession = {
    runtime_id: 'rt-1',
    provider: 'codex',
    transport: 'native_sdk',
    provider_session_id: 'p-1',
    display_title: null,
    initial_user_prompt: null,
    project_dir: '/tmp/demo',
    env_name: 'official',
    perm_mode: 'dev',
    runtime_perm_mode: null,
    effort: null,
    status: 'running',
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:01:00Z',
    is_active: true,
    last_event_seq: 10,
    can_handoff_to_terminal: true,
    last_error: null,
  };

  await hydrateNativeSessionDisplayWithGuard({
    session: baseSession,
    displayCache,
    shouldContinue: () => enabled,
    fetchPreview: async () => {
      // Simulate user turning off desktopPetEnabled while preview RPC is in flight.
      enabled = false;
      return { events: [] };
    },
    fetchSummary: async () => {
      summaryCalls += 1;
      return { ...baseSession, initial_user_prompt: 'should not be fetched' };
    },
  });

  assert.equal(summaryCalls, 0);
  assert.equal(displayCache.size, 0);

  // When still enabled and preview has no title, summary fallback runs once and caches.
  enabled = true;
  const hydrated = await hydrateNativeSessionDisplayWithGuard({
    session: baseSession,
    displayCache,
    shouldContinue: () => enabled,
    fetchPreview: async () => ({ events: [] }),
    fetchSummary: async () => {
      summaryCalls += 1;
      return { ...baseSession, initial_user_prompt: 'Restored title' };
    },
  });

  assert.equal(summaryCalls, 1);
  assert.equal(hydrated.title, 'Restored title');
  assert.equal(displayCache.size, 1);
});
