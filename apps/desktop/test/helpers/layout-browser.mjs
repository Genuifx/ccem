// Build the real desktop CSS (including Tailwind and zoom conversion) and UI.
// Serve only the generated assets in memory, so no dev server, native bridge,
// user profile or outside request is involved.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { build, stop } from 'esbuild';
import postcss from 'postcss';
import postcssConfig from '../../postcss.config.js';

// Keep the production PostCSS pipeline, but release the JS compiler before
// launching Chromium. The production Vite build runs in both platform jobs.
async function compile(root, fixtures) {
  let result;
  try {
    result = await build({
      absWorkingDir: root,
      entryPoints: fixtures.map(name => 'test/fixtures/' + name + '.tsx'),
      outdir: root, write: false, bundle: true, splitting: true, format: 'esm',
      jsx: 'automatic', platform: 'browser', target: 'es2022',
      alias: { '@': path.join(root, 'src') },
      define: {
        'import.meta.env': JSON.stringify({ DEV: false, PROD: true, MODE: 'production', BASE_URL: '/' }),
        'process.env.NODE_ENV': '"production"',
      },
      loader: { '.svg': 'dataurl', '.webp': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl' },
    });
  } finally {
    await stop();
  }
  const assets = new Map();
  const stylesheets = new Map();
  for (const file of result.outputFiles) {
    const key = '/' + path.basename(file.path);
    if (file.path.endsWith('.css')) {
      const css = file.text;
      if (!stylesheets.has(css)) {
        const from = path.join(root, 'src/index.css');
        stylesheets.set(css, (await postcss(postcssConfig.plugins).process(css, { from })).css);
      }
      assets.set(key, { contentType: 'text/css', body: stylesheets.get(css) });
    } else {
      assets.set(key, { contentType: 'text/javascript', body: Buffer.from(file.contents) });
    }
  }
  return assets;
}

export async function layoutBrowser() {
  const root = path.resolve(import.meta.dirname, '../..');
  const fixtures = [
    'attention-layout', 'composer-scroll', 'project-tree-collapse', 'layout-regressions',
    'settings-profile', 'session-reference-composer', 'management-layout', 'analytics-layout',
  ];
  const assets = await compile(root, fixtures);
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  return {
    close: () => browser.close(),
    async open(t, fixture, width = 960, height = 700, deviceScaleFactor = 1) {
      const [name] = fixture.split('?');
      assert.ok(fixtures.includes(name), 'unknown browser fixture ' + name);
      assert.ok(assets.has('/' + name + '.css'), 'each fixture requires the desktop stylesheet');
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', deviceScaleFactor });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      t.after(async () => {
        await page.close();
        assert.deepEqual(errors, [], 'uncaught browser errors');
      });
      page.setDefaultTimeout(8_000);
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://ccem.invalid') return route.abort();
        if (url.pathname === '/' + name) {
          return route.fulfill({
            contentType: 'text/html',
            // Also exercise the app stylesheet without Radix's injected
            // <style> tag. Keep React inline element styles functional.
            headers: url.searchParams.has('externalStylesOnly')
              ? { 'Content-Security-Policy': "style-src-elem 'self'" } : {},
            body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/${name}.css">
              <div id="root"></div><script type="module" src="/${name}.js"></script>`,
          });
        }
        const asset = assets.get(url.pathname);
        if (!asset) return route.abort();
        return route.fulfill(asset);
      });
      await page.goto('https://ccem.invalid/' + fixture);
      await page.locator('#root > *').first().waitFor({ state: 'attached' });
      return page;
    },
  };
}
