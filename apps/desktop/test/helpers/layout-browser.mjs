// Build the real desktop CSS (including Tailwind and zoom conversion) and UI.
// Serve only the generated assets in memory, so no dev server, native bridge,
// user profile or outside request is involved.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';

export async function layoutBrowser() {
  const root = path.resolve(import.meta.dirname, '../..');
  const fixtures = [
    'attention-layout', 'composer-scroll', 'project-tree-collapse', 'layout-regressions',
    'settings-profile', 'session-reference-composer',
  ];
  const result = await build({
    root,
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: {
        input: Object.fromEntries(fixtures.map(name => [name, path.join(root, 'test/fixtures', name + '.tsx')])),
        output: { entryFileNames: '[name].js' },
      },
    },
  });
  const assets = new Map(result.output.map(asset => ['/' + asset.fileName, asset]));
  const stylesheet = result.output.find(asset => asset.fileName.endsWith('.css'));
  assert.ok(stylesheet, 'the browser fixtures require the desktop stylesheet');
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  return {
    close: () => browser.close(),
    async open(t, fixture, width = 960, height = 700, deviceScaleFactor = 1) {
      const [name] = fixture.split('?');
      assert.ok(fixtures.includes(name), 'unknown browser fixture ' + name);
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
            body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/${stylesheet.fileName}">
              <div id="root"></div><script type="module" src="/${name}.js"></script>`,
          });
        }
        const asset = assets.get(url.pathname);
        if (!asset) return route.abort();
        return route.fulfill({
          contentType: asset.type === 'chunk' ? 'text/javascript' : 'text/css',
          body: asset.type === 'chunk' ? asset.code : asset.source,
        });
      });
      await page.goto('https://ccem.invalid/' + fixture);
      await page.locator('#root > *').first().waitFor({ state: 'attached' });
      return page;
    },
  };
}
