import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

async function importLayoutModule() {
  const sourcePath = path.join(
    desktopDir,
    'src',
    'components',
    'workspace',
    'browserPanelLayout.ts',
  );
  const source = await fs.readFile(sourcePath, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
  });
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-browser-panel-layout-'));
  const outputPath = path.join(tempDir, 'browserPanelLayout.mjs');
  await fs.writeFile(outputPath, output.outputText, 'utf8');
  return import(pathToFileURL(outputPath).href);
}

test('side panel width keeps the user preference and is capped by its share of the window', async () => {
  const {
    SIDE_PANEL_DEFAULT_WIDTH,
    SIDE_PANEL_MIN_WIDTH,
    normalizeSidePanelWidth,
    resolveSidePanelWidth,
  } = await importLayoutModule();

  assert.equal(normalizeSidePanelWidth(null), SIDE_PANEL_DEFAULT_WIDTH);
  assert.equal(normalizeSidePanelWidth('not-a-width'), SIDE_PANEL_DEFAULT_WIDTH);
  assert.equal(normalizeSidePanelWidth('120'), SIDE_PANEL_MIN_WIDTH);
  assert.equal(normalizeSidePanelWidth('900'), 900);
  assert.equal(resolveSidePanelWidth(900, 1000), 600);
  assert.equal(resolveSidePanelWidth(500, 1000), 500);
  assert.equal(resolveSidePanelWidth(500, 400), SIDE_PANEL_MIN_WIDTH);
  assert.equal(resolveSidePanelWidth(500, 0), 500, 'a hidden layout has no width to cap by');
});

test('side panel resize derives width from the drag point', async () => {
  const { calculateSidePanelWidth } = await importLayoutModule();
  const at = (pointerClientX) => calculateSidePanelWidth({ layoutWidth: 1000, layoutRight: 1000, pointerClientX });

  assert.equal(at(500), 500);
  assert.equal(at(200), 600);
  assert.equal(at(850), 360);
});
