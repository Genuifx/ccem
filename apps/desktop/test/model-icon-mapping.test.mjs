import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'path';
import ts from 'typescript';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');

test('provider variants render directly without bundling unused wordmarks', async () => {
  const result = await build({
    absWorkingDir: desktopDir,
    entryPoints: ['src/components/history/ModelIcon.tsx'],
    alias: { '@': path.join(desktopDir, 'src') },
    bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
    external: ['react', 'react-dom'], metafile: true,
  });
  const module = { exports: {} };
  new Function('module', 'require', result.outputFiles[0].text)(module, createRequire(import.meta.url));
  for (const model of ['claude', 'codex', 'agy', 'grok', 'mimo', 'kimi', 'openai', 'gemini', 'deepseek', 'qwen', 'glm', 'ollama', 'minimax', 'openrouter']) {
    const html = renderToStaticMarkup(createElement(module.exports.ModelIcon, { model }));
    assert.match(html, /<svg\b/, model);
  }
  const [{ inputs }] = Object.values(result.metafile.outputs);
  const wordmarks = Object.entries(inputs).filter(([file, meta]) =>
    file.includes('@lobehub/icons/') && /\/(Text|Combine)\.js$/.test(file) && meta.bytesInOutput > 0);
  assert.deepEqual(wordmarks, []);
});

async function transpilePureSource(source, fileName) {
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
  });
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-model-icon-test-'));
  const outputPath = path.join(tempDir, fileName);
  await fs.writeFile(outputPath, output.outputText, 'utf8');
  return import(pathToFileURL(outputPath).href);
}

async function importResolveIcon() {
  const sourcePath = path.join(desktopDir, 'src', 'components', 'history', 'ModelIcon.tsx');
  const source = await fs.readFile(sourcePath, 'utf8');
  const pureSource = `
    const Antigravity = { title: 'Antigravity' };
    const Grok = { title: 'Grok' };
    const Claude = {};
    const Codex = {};
    const OpenAI = {};
    const DeepSeek = {};
    const Minimax = {};
    const Moonshot = {};
    const Zhipu = {};
    const Gemini = {};
    const Ollama = {};
    const OpenRouterIcon = {};
    const Qwen = {};
    const XiaomiMiMo = {};

    export type IconEntry = {
      icon: any;
      color?: string;
      variant?: 'color' | 'avatar';
      needsContrastBg?: boolean;
    };

    ${source.slice(source.indexOf('/** Map a model ID string'), source.indexOf('export const ModelIcon'))}
  `;
  return transpilePureSource(pureSource, 'resolveIcon.mjs');
}

async function importResolveEnvironmentIconHint() {
  const sourcePath = path.join(
    desktopDir,
    'src',
    'components',
    'workspace',
    'sessionTreeIcons.tsx',
  );
  const source = await fs.readFile(sourcePath, 'utf8');
  const start = source.indexOf('const TIER_MODEL_ALIASES');
  const end = source.indexOf('export function resolveSessionClient');
  const pureSource = `
    type Environment = {
      name?: string;
      baseUrl?: string;
      runtimeModel?: string;
      defaultOpusModel?: string;
      defaultSonnetModel?: string;
      defaultHaikuModel?: string;
    };

    ${source.slice(start, end)}
  `;
  return transpilePureSource(pureSource, 'resolveEnvironmentIconHint.mjs');
}

test('resolveIcon maps grok and xai model ids', async () => {
  const { resolveIcon } = await importResolveIcon();

  const grok = resolveIcon('grok-4');
  assert.ok(grok);
  assert.equal(grok.icon.title, 'Grok');
  assert.equal(grok.needsContrastBg, true);

  const xai = resolveIcon('xai/grok-code-fast-1');
  assert.ok(xai);
  assert.equal(xai.icon.title, 'Grok');

  // Keep Claude tier aliases working and not swallowed by xai/grok checks.
  const claude = resolveIcon('claude-opus-4');
  assert.ok(claude);
  assert.notEqual(claude.icon.title, 'Grok');

  assert.equal(resolveIcon('unknown-model-xyz'), null);
});

test('resolveIcon maps kimi and k3 model ids', async () => {
  const { resolveIcon } = await importResolveIcon();

  const kimi = resolveIcon('kimi-latest');
  assert.ok(kimi);
  assert.equal(kimi.needsContrastBg, true);

  const k3 = resolveIcon('k3');
  assert.ok(k3);
  assert.equal(k3.needsContrastBg, true);

  const k3_256k = resolveIcon('k3-256k');
  assert.ok(k3_256k);
  assert.equal(k3_256k.needsContrastBg, true);

  const moonshot = resolveIcon('moonshot-v1-8k');
  assert.ok(moonshot);
  assert.equal(moonshot.needsContrastBg, true);
});

test('resolveEnvironmentIconHint prefers concrete grok model over tier alias', async () => {
  const { resolveEnvironmentIconHint } = await importResolveEnvironmentIconHint();

  assert.equal(
    resolveEnvironmentIconHint({
      name: 'grok-proxy',
      baseUrl: 'https://api.x.ai',
      runtimeModel: 'opus',
      defaultOpusModel: 'grok-4',
    }),
    'grok-4',
  );

  assert.equal(
    resolveEnvironmentIconHint({
      name: 'xai-env',
      baseUrl: 'https://api.x.ai/v1',
      runtimeModel: 'opus',
      defaultOpusModel: 'opus',
    }),
    'grok',
  );

  assert.equal(
    resolveEnvironmentIconHint({
      name: 'named-grok',
      baseUrl: 'https://proxy.example.com',
      runtimeModel: 'opus',
    }),
    'named-grok',
  );
});

test('resolveIcon maps antigravity and agy ids to Antigravity color icon', async () => {
  const { resolveIcon } = await importResolveIcon();

  const agy = resolveIcon('agy');
  assert.ok(agy);
  assert.equal(agy.icon.title, 'Antigravity');
  assert.equal(agy.variant, 'color');

  const antigravity = resolveIcon('Antigravity');
  assert.ok(antigravity);
  assert.equal(antigravity.icon.title, 'Antigravity');
  assert.equal(antigravity.variant, 'color');
});
