import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const root = path.resolve(import.meta.dirname, '..');

async function bundle(contents, format) {
  const result = await build({
    stdin: { contents, loader: 'tsx', resolveDir: root },
    bundle: true,
    write: false,
    format,
    globalName: 'harness',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
    alias: { '@': path.join(root, 'src') },
    loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

const env = (name, defaultOpusModel, extra = {}) => ({
  name, defaultOpusModel, baseUrl: '', limitWriteTools: false, ...extra,
});
const environments = [
  env('relay', 'gpt-6'),
  env('Copilot', 'claude-opus-5', { defaultHaikuModel: 'gpt-mini' }),
  env('glm', 'glm-5.3'),
  env('Fable East', 'claude-fable-5'),
  env('Fable West', 'claude-fable-5'),
  env('CPA', 'gpt-5.6'),
  env('Moon', 'kimi-k3'),
  env('Moon direct', 'k3'),
];

const source = await bundle(`export * from './src/components/workspace/environmentGroups';`, 'esm');
const { filterEnvironments, groupEnvironments, modelDisplayName } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);

test('model families sit together, in configured order', () => {
  const groups = groupEnvironments(environments);
  assert.deepEqual(groups.map((group) => group.model), [
    'gpt-6', 'gpt-5.6', 'claude-opus-5', 'claude-fable-5', 'glm-5.3', 'kimi-k3', 'k3',
  ]);
  assert.deepEqual(groups.map((group) => group.family), [
    'gpt', 'gpt', 'claude', 'claude', 'glm', 'kimi', 'kimi',
  ]);
});

test('model IDs read as names, qualifiers become tags', () => {
  const shown = (model) => {
    const { name, tags } = modelDisplayName(model);
    return [name, ...tags].join(' | ');
  };
  assert.equal(shown('claude-opus-4-6-thinking'), 'Opus 4.6 Thinking');
  assert.equal(shown('claude-sonnet-4-5-20250929'), 'Sonnet 4.5 | 20250929');
  assert.equal(shown('gpt-5.6-sol(xhigh)'), 'GPT 5.6 Sol | xhigh');
  assert.equal(shown('deepseek-v4-pro[1m]'), 'DeepSeek V4 Pro | 1M');
  assert.equal(shown('gemma4:26b'), 'Gemma 4 | 26B');
  assert.equal(shown('vendor/glm-5.3'), 'GLM 5.3');
  assert.equal(shown('k3'), 'K3');
  assert.equal(shown('claude'), 'Claude');
  assert.equal(shown('[1m]'), '[1m]', 'never blank');
});

test('search matches env names and every model tier, all words required', () => {
  const names = (query) => filterEnvironments(environments, query).map((item) => item.name);
  assert.deepEqual(names('COPILOT'), ['Copilot']);
  assert.deepEqual(names('mini'), ['Copilot']);
  assert.deepEqual(names('fable west'), ['Fable West']);
  assert.deepEqual(names('gpt'), ['relay', 'CPA'], 'a hidden tier never joins visible matches');
  assert.deepEqual(names('opus 5'), ['Copilot'], 'the shown name is searchable too');
  assert.deepEqual(names('nope'), []);
  assert.equal(names('  ').length, environments.length);
});

test('picking, previewing and searching in the real composer menu', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost',
  });
  const { window } = dom;
  window.IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null };
      this.port2 = { postMessage: (data) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  };
  window.PointerEvent = window.MouseEvent;
  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.Element.prototype.scrollIntoView = () => {};
  window.Element.prototype.hasPointerCapture = () => false;
  window.picked = [];
  window.environments = environments;
  window.eval(`${await bundle(`
    import { act } from 'react';
    import { createRoot } from 'react-dom/client';
    import { TooltipProvider } from './src/components/ui/tooltip';
    import { ComposerControls } from './src/components/workspace/ComposerControls';
    import { LocaleProvider } from './src/locales';
    export { act };
    export const mount = (props) => {
      const root = createRoot(document.getElementById('root'));
      root.render(
        <LocaleProvider><TooltipProvider>
          <ComposerControls
            provider="claude" envName="relay" permMode="dev" effort="high"
            environments={window.environments}
            onEnvChange={(name) => window.picked.push(name)}
            onPermModeChange={() => {}} onEffortChange={() => {}} {...props}
          />
        </TooltipProvider></LocaleProvider>,
      );
      return root;
    };
  `, 'iife')}\nwindow.harness = harness;`);
  const { act, mount } = window.harness;
  const { document } = window;
  const settle = (ms = 40) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  const key = (target, name) => act(async () => {
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  const rows = () => [...document.querySelectorAll('[data-env-group-row]')];
  const row = (model) => rows().find((item) => item.dataset.envGroupRow === model);
  const panel = () => document.querySelector('[data-env-panel]');
  const field = () => document.querySelector('[role="menu"] input');
  const type = (value) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field(), value);
    field().dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const open = async () => {
    await act(async () => {
      document.querySelector('[data-testid="composer-model-effort-trigger"]').dispatchEvent(
        new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    await settle();
  };

  let app;
  await act(async () => { app = mount(); });
  await open();
  assert.equal(document.activeElement, field(), 'ready to type on open');
  assert.equal(panel(), null);

  // One mark per family; travelling lights that family without stealing focus.
  const marks = () => [...document.querySelectorAll('[data-dock-family]')];
  assert.deepEqual(marks().map((mark) => mark.dataset.dockFamily), ['gpt', 'claude', 'glm', 'kimi']);
  const dimmed = () => [...document.querySelectorAll('[data-env-family]')]
    .filter((section) => /opacity-25/.test(section.className)).map((section) => section.dataset.envFamily);
  await act(async () => marks()[2].click());
  assert.deepEqual(dimmed(), ['gpt', 'claude', 'kimi']);
  assert.equal(document.activeElement, field());
  await key(field(), 'ArrowRight');
  assert.deepEqual(dimmed(), ['gpt', 'claude', 'glm'], 'arrows step through families');
  await settle(1000);
  assert.deepEqual(dimmed(), []);

  // Hovering keeps one panel node and swaps its content.
  await act(async () => row('claude-opus-5').focus());
  const node = panel();
  assert.match(node.textContent, /Copilot/);
  await act(async () => row('claude-fable-5').focus());
  await settle(120);
  assert.equal(panel(), node, 'same container slides between models');
  assert.match(panel().textContent, /Fable East.*Fable West/);

  // Radix re-attaches the menu ref when focus returns from the search field;
  // the panel must still find its place instead of staying hidden.
  await act(async () => field().focus());
  assert.equal(panel(), null);
  await act(async () => row('claude-opus-5').focus());
  assert.doesNotMatch(panel().className, /invisible/);

  // A model with several environments opens the panel instead of guessing.
  await act(async () => row('claude-fable-5').click());
  assert.deepEqual(window.picked, []);
  await act(async () => panel().querySelectorAll('[role="menuitem"]')[1].click());
  assert.deepEqual(window.picked, ['Fable West']);
  await settle();
  assert.equal(field(), null, 'menu closed');

  // A model with one environment is a single click.
  await open();
  await act(async () => row('gpt-5.6').click());
  assert.deepEqual(window.picked, ['Fable West', 'CPA']);
  await settle();

  // Search: typing from a row, Escape clears then closes, Enter picks.
  await open();
  await act(async () => row('gpt-6').focus());
  await key(row('gpt-6'), 'c');
  assert.equal(document.activeElement, field());
  await type('copilot');
  assert.deepEqual(rows().map((item) => item.dataset.envGroupRow), ['claude-opus-5']);
  await key(field(), 'Escape');
  assert.ok(field(), 'first Escape only clears');
  assert.equal(rows().length, 7);
  await type('copilot');
  await key(field(), 'Enter');
  assert.deepEqual(window.picked, ['Fable West', 'CPA', 'Copilot']);
  await settle();
  await open();
  assert.equal(field().value, '');
  await key(field(), 'Escape');
  await settle();
  assert.equal(field(), null, 'Escape on an empty search closes');

  // Locked: nothing in the list can change the environment.
  await act(async () => app.unmount());
  await act(async () => { app = mount({ environmentLocked: true }); });
  await open();
  assert.equal(field(), null);
  await act(async () => row('gpt-5.6').click());
  await act(async () => panel().querySelector('[role="menuitem"]').click());
  assert.equal(window.picked.length, 3);
  await act(async () => app.unmount());
  window.close();
});
