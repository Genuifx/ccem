// Real Composer browser smoke; native events are injected via Tauri's event API.
// This does not prove Finder-to-WebView delivery. Run against a Vite dev server
// (CCEM_TEST_URL, e.g. the port printed by `pnpm tauri:dev`), with Playwright
// available directly or via PLAYWRIGHT_MODULE. Skips cleanly when Playwright
// is not installed so `pnpm test:file-drop-e2e` stays runnable everywhere.
import assert from 'node:assert/strict';
import { exerciseComposerFileDrop } from './helpers/composer-file-drop.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright'));
} catch {
  console.log(JSON.stringify({
    skipped: true,
    reason: 'playwright not installed; install it (or set PLAYWRIGHT_MODULE) to run the composer file-drop browser smoke',
  }));
  process.exit(0);
}
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const base = process.env.CCEM_TEST_URL || 'http://127.0.0.1:18379';
const artifactDir = process.env.CCEM_TEST_ARTIFACT_DIR || '../../.artifacts/composer-file-drop';
try {
  await page.goto(`${base}/test/fixtures/session-reference-composer.html`);
  const results = await exerciseComposerFileDrop(page, async () => {
    await fs.mkdir(artifactDir, { recursive: true });
    await page.screenshot({ path: `${artifactDir}/references.png`, fullPage: true });
  });
  assert.deepEqual(errors, []);
  await fs.writeFile(`${artifactDir}/browser-behavior.json`, JSON.stringify({ results, errors, nativeEvents: 'injected through Tauri event API', submissions: 2 }, null, 2));
  console.log(JSON.stringify({ results, errors }, null, 2));
} finally { await browser.close(); }
