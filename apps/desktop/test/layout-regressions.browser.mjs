// Run with the CI browser installed, or PLAYWRIGHT_CHANNEL=chrome for local Chrome.
// pnpm test:browser
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import tauri from '../src-tauri/tauri.conf.json' with { type: 'json' };
import en from '../src/locales/en.json' with { type: 'json' };
import zh from '../src/locales/zh.json' with { type: 'json' };
import { layoutBrowser } from './helpers/layout-browser.mjs';
import { exerciseComposerFileDrop } from './helpers/composer-file-drop.mjs';

let browser;
before(async () => { browser = await layoutBrowser(); });
after(async () => { await browser?.close(); });

const button = (page, name) => page.getByRole('button', { name, exact: true });
const viewport = '[data-radix-scroll-area-viewport]';
const transcript = '.workspace-transcript-scroll ' + viewport;
const paint = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

// Playwright scrolls before clicking. Check the *user's* ability to reach the
// control first, including clipping by ancestors or an overlapping surface.
async function reachable(locator) {
  await locator.waitFor();
  const result = await locator.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return { x, y, width, height, reachable: el.contains(hit) };
  });
  assert.ok(result.reachable, `${locator} is covered or offscreen: ${JSON.stringify(result)}`);
  return result;
}

// Radix mounts the portal before Floating UI positions it. Wait for the
// intended hit point, without scrolling an offscreen panel into view.
async function waitForPopup(page, locator, inset = null) {
  await page.waitForFunction(({ el, inset }) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return width > (inset ?? 0) && height > 0 &&
      el.contains(document.elementFromPoint(x + (inset ?? width / 2), y + height / 2));
  }, { el: await locator.elementHandle(), inset });
}

async function wheelToEdge(page, locator, end) {
  await waitForPopup(page, locator, 10);
  const box = await reachable(locator);
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.wheel(0, end ? 10_000 : -10_000);
  await page.waitForFunction(({ el, end }) => {
    const max = el.scrollHeight - el.clientHeight;
    return max > 0 && Math.abs(el.scrollTop - (end ? max : 0)) < 2;
  }, { el: await locator.elementHandle(), end });
}

test('sidebar survives collapse and distinguishes open from context menu at the pointer', async t => {
  const page = await browser.open(t, 'project-tree-collapse?collapsed', 960, 620);
  const expand = button(page, zh.workspace.expandSidebar);
  const collapse = button(page, zh.workspace.collapseSidebar);
  const project = page.getByRole('button', { name: /^Project 0\b/ });
  const first = page.getByText('Conversation 0', { exact: true });
  const second = page.getByText('Conversation 1', { exact: true });
  const selection = page.getByTestId('selection');
  const menu = page.getByRole('menu');
  await expand.click();
  await reachable(project);
  if (await project.getAttribute('aria-expanded') === 'false') await project.click();
  await first.click();
  await paint(page);
  assert.equal(await selection.textContent(), 'claude:collapse-0');
  assert.equal(await menu.count(), 0);
  await collapse.click();
  await first.waitFor({ state: 'hidden' });
  await expand.click();
  await reachable(project);
  const row = await reachable(second);
  // Offscreen paint skipping can strand a remounted group in WebKit. Check
  // actual computed rules on the reopened row as well as its hit target.
  const lazyAncestor = await second.evaluate(el => {
    for (let node = el; node; node = node.parentElement) {
      if (getComputedStyle(node).contentVisibility === 'auto') return true;
    }
    return false;
  });
  assert.equal(lazyAncestor, false, 'a remounted project must paint eagerly');
  const x = row.x + row.width / 2;
  const y = row.y + row.height / 2;
  await page.mouse.click(x, y, { button: 'right' });
  await paint(page);
  assert.equal(await menu.count(), 1, 'right click opens a single context menu');
  await menu.waitFor();
  const popup = await menu.boundingBox();
  assert.ok(Math.abs(popup.x - x) < 10 && Math.abs(popup.y - y) < 10, 'menu opens next to the pointer');
  assert.equal(await selection.textContent(), 'claude:collapse-0');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await second.click();
  assert.equal(await selection.textContent(), 'claude:collapse-1');
  await project.click();
  await collapse.click();
  await expand.click();
  assert.equal(await project.getAttribute('aria-expanded'), 'false', 'explicit collapse survives a sidebar toggle');
});

test('the desktop pet keeps its visual size and only its body starts a drag', async t => {
  const page = await browser.open(t, 'layout-regressions?pet', 350, 300, 2);
  const cat = page.getByRole('img', { name: '桌面猫' });
  const canvas = cat.locator('canvas');
  await canvas.waitFor();
  await page.waitForFunction(el => {
    const { width, height } = el;
    const data = el.getContext('2d').getImageData(0, 0, width, height).data;
    return data.some((value, i) => i % 4 === 3 && value > 128);
  }, await canvas.elementHandle());
  const pixels = await canvas.evaluate(el => {
    const { width, height } = el;
    const data = el.getContext('2d').getImageData(0, 0, width, height).data;
    let top = height;
    let bottom = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 128) continue;
      const y = Math.floor(i / 4 / width);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    const scale = height / el.clientHeight;
    return { height: (bottom - top + 1) / scale, inset: (height - bottom - 1) / scale };
  });
  // The idle body ends just above the bottom of its 256 CSS pixel canvas.
  assert.ok(pixels.inset >= 15 && pixels.inset <= 22 && pixels.height <= 135,
    'idle sprite must stay inside its drag region ' + JSON.stringify(pixels));
  const { x, y, width, height } = await cat.boundingBox();
  const click = (u, v, button = 'left') => page.mouse.click(x + width * u, y + height * v, { button });
  const actions = () => page.evaluate(() => window.windowActions);
  await click(0.1, 0.1);
  assert.deepEqual(await actions(), [], 'the empty top corner must pass through');
  await click(0.71, 0.73);
  assert.deepEqual(await actions(), [], 'the empty area beside the cat must pass through');
  await click(0.47, 0.73, 'right');
  assert.deepEqual(await actions(), [], 'right click must not start a drag');
  await click(0.47, 0.73);
  assert.deepEqual(await actions(), ['drag'], 'pressing the body starts one native drag');
});

test('each session shows its own permission mode independently of the global default', async t => {
  const page = await browser.open(t, 'management-layout?sessions', 1280, 680);
  const rows = page.getByTestId('session-card');
  await rows.first().waitFor();
  for (const mode of ['readonly', 'safe']) {
    const row = rows.filter({ hasText: mode + '-repo' });
    assert.ok(await row.getByText(mode, { exact: true }).isVisible(), 'missing session mode ' + mode);
  }
});

test('the session close confirmation adapts to light glass and cancel leaves the session running', async t => {
  const page = await browser.open(t, 'management-layout?sessions', 1280, 680);
  const rows = page.getByTestId('session-card');
  await rows.first().getByRole('button').last().click();
  const terminate = button(page, zh.sessions.terminate);
  await reachable(terminate);
  // Light glass uses less red overlay than dark glass. Measure the rendered
  // color rather than depending on a particular CSS class or palette.
  const alpha = () => terminate.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  });
  const dark = await alpha();
  await page.evaluate(() => document.documentElement.classList.add('light'));
  await paint(page);
  const light = await alpha();
  assert.ok(light > 0 && light < dark, 'confirmation background must adapt to light mode');
  await button(page, zh.common.cancel).click();
  await terminate.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('output').innerText(), '0 launches, closed none');
});

test('the sessions toolbar keeps single launch available when narrowing the window', async t => {
  const page = await browser.open(t, 'management-layout?sessions', 1440, 680);
  const multiple = button(page, zh.sessions.multiLaunch);
  await reachable(multiple);
  await page.setViewportSize({ width: 880, height: 680 });
  await paint(page);
  assert.equal(await multiple.isVisible(), false, 'multi-launch must yield to the main action at 880px');
  const launch = page.getByTitle(zh.sessions.newSession, { exact: true });
  await reachable(launch);
  await launch.click();
  assert.equal(await page.locator('output').innerText(), '1 launches, closed none');
});

test('cron tasks and recent runs share a wide window and stack on a narrow one', async t => {
  const page = await browser.open(t, 'management-layout', 1440, 820);
  const task = page.locator('[data-cron-task-id] button[aria-expanded]').filter({ hasText: 'Daily report' });
  const runs = page.getByRole('heading', { name: zh.cron.recentRuns });
  const main = await reachable(task);
  const aside = await reachable(runs);
  assert.ok(aside.x >= main.x + main.width && aside.y < main.y + main.height,
    'on large screens recent runs belong beside the task list');
  await page.setViewportSize({ width: 720, height: 820 });
  await paint(page);
  const stacked = await reachable(task);
  assert.ok((await reachable(runs)).y >= stacked.y + stacked.height);
  await task.click();
  const prompt = page.getByText('Summarize this week', { exact: true });
  await waitForPopup(page, prompt);
  await reachable(prompt);
  assert.equal(await task.getAttribute('aria-expanded'), 'true');
});

test('the English cron editor exposes a named minute picker and keeps the selected schedule', async t => {
  const page = await browser.open(t, 'management-layout?en', 1200, 840);
  await page.locator('[data-cron-task-id] button[aria-expanded]').filter({ hasText: 'Daily report' }).click();
  await button(page, en.common.edit).click();
  const editor = page.locator('[data-cron-editor]');
  await button(editor, en.cron.kind_hourly).click();
  for (const [name, value] of [[en.cron.editHours, '4'], [en.cron.minuteLabel, '15']]) {
    await editor.getByRole('combobox', { name, exact: true }).click();
    const option = page.getByRole('option', { name: value, exact: true });
    await option.click();
  }
  await button(editor, en.cron.kind_custom).click();
  assert.equal(await editor.getByRole('textbox').inputValue(), '15 */4 * * *');
});

test('a completed run updates cron history without fading the existing task again', async t => {
  const page = await browser.open(t, 'management-layout', 1440, 820);
  const task = page.locator('[data-cron-task-id] button[aria-expanded]').filter({ hasText: 'Daily report' });
  await reachable(task);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await paint(page);
  // Record even a short first frame of a second entrance animation.
  await task.evaluate(button => {
    const card = button.closest('[data-cron-motion-card]');
    const observer = new MutationObserver(changes => {
      for (const change of changes) {
        if ([change.oldValue, card.style.cssText].some(value => /opacity:\s*0\./.test(value))) {
          window.faded = true;
        }
      }
    });
    observer.observe(card, { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
    window.finishReport();
  });
  await task.getByText(zh.cron.statusSuccess, { exact: true }).waitFor();
  await page.getByRole('region', { name: zh.cron.recentRuns })
    .getByRole('button', { name: /Daily report/ }).getByText(zh.cron.statusSuccess, { exact: true }).waitFor();
  await paint(page);
  assert.equal(await page.evaluate(() => Boolean(window.faded)), false, 'refresh must keep existing tasks opaque');
  await reachable(task);
});

test('router profiles sit beside default bindings on wide windows and remain editable after resize', async t => {
  const page = await browser.open(t, 'management-layout?router', 1440, 900);
  const defaults = page.getByText(zh.settings.routerDefaultBindingsDesc, { exact: true });
  const profiles = page.getByText(zh.settings.routerProfilesHint, { exact: true });
  const left = await reachable(defaults);
  const right = await reachable(profiles);
  assert.ok(right.x >= left.x + left.width && Math.abs(right.y - left.y) < 24,
    'saved profiles and the current bindings should both be visible at the top');
  await page.setViewportSize({ width: 720, height: 900 });
  await paint(page);
  assert.ok((await profiles.boundingBox()).y > (await defaults.boundingBox()).y + left.height);
  const create = button(page, zh.environments.routerFromTemplate);
  await create.scrollIntoViewIfNeeded();
  const dialog = page.getByRole('dialog', { name: zh.router.templateTitle });
  const binding = dialog.getByRole('combobox', { name: zh.router.templateBindingKey, exact: true });
  // Exercise both the initial edit and a fresh draft after dismissal. The
  // portal can be visible before the draft reset and keyboard focus settle.
  for (let opening = 0; opening < 2; opening++) {
    await reachable(create);
    await create.click();
    await dialog.getByRole('radio', { name: zh.router.templateBudget, checked: true }).waitFor();
    assert.equal(await binding.count(), 0, 'a new draft must start without a specialty binding');
    await dialog.getByText(zh.router.templateSpecialty, { exact: true }).click();
    await binding.waitFor();
    await page.waitForFunction(el => el.contains(document.activeElement), await dialog.elementHandle());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    // The backdrop finishes its exit separately from the dialog.
    await waitForPopup(page, create);
  }
});

test('active temporary tasks scroll with the other project rows and remain selectable', async t => {
  const page = await browser.open(t, 'project-tree-collapse?temporary', 940, 390);
  const list = page.locator(viewport).filter({ hasText: 'Project 0' });
  const background = page.getByRole('button', { name: new RegExp(zh.workspace.backgroundGroups) });
  const temporary = page.getByRole('button', { name: new RegExp(zh.workspace.temporaryProjects) });
  if (await background.getAttribute('aria-expanded') === 'false') await background.click();
  if (await temporary.getAttribute('aria-expanded') === 'false') await temporary.click();
  const task = page.getByText('Temporary task', { exact: true });
  await task.waitFor({ state: 'attached' });
  await list.evaluate(el => { el.scrollTop = 0; });
  await paint(page);
  const before = await task.boundingBox();
  await wheelToEdge(page, list, true);
  const after = await task.boundingBox();
  const moved = await list.evaluate(el => el.scrollTop);
  assert.ok(moved > 0 && Math.abs(before.y - after.y - moved) < 2,
    'the temporary group must travel with the list instead of reserving a separate dock');
  await reachable(task);
  await task.click();
  assert.equal(await page.getByTestId('selection').textContent(), 'claude:temporary');
});

test('all pinned sessions remain reachable without a second scrollbar', async t => {
  const page = await browser.open(t, 'project-tree-collapse?pins', 940, 770);
  await page.getByText(zh.workspace.pinnedSessions, { exact: true }).waitFor();
  const last = page.getByText('Conversation 9', { exact: true });
  await reachable(last);
  await last.click();
  assert.equal(await page.getByTestId('selection').textContent(), 'claude:collapse-9');
});

test('expanding a project paginates sessions and reports progress beside load more', async t => {
  const page = await browser.open(t, 'project-tree-collapse', 960, 740);
  const project = page.getByRole('button', { name: /^Project 0\b/ });
  if (await project.getAttribute('aria-expanded') === 'false') await project.click();
  const list = page.locator('[data-project-children]').filter({ hasText: 'Conversation 0' });
  await list.waitFor();
  assert.ok((await list.innerText()).includes(zh.time.justNow), 'relative times follow the active locale');
  await reachable(list.getByText(zh.time.justNow, { exact: true }));
  await reachable(list.getByText(zh.time.minutes.replace('{n}', '1'), { exact: true }));
  const last = list.getByText('Conversation 7', { exact: true });
  const more = button(list, zh.workspace.loadMore);
  assert.equal(await last.count(), 0, 'the first page leaves more sessions to load');
  const shown = await list.getByText(/^\d+\/8$/).textContent();
  assert.equal(Number(shown.split('/')[0]), await list.getByText(/^Conversation \d+$/).count());
  assert.equal(await last.count(), 0);
  await more.click();
  await reachable(last);
  await button(list, zh.workspace.collapseList).click();
  await more.waitFor();
  assert.equal(await last.count(), 0);
});

test('the tray presents a usable composer in both themes before the usage update', async t => {
  for (const theme of ['dark', 'light']) {
    const page = await browser.open(t, 'layout-regressions?tray&' + theme, 480, 740);
    await page.locator('body[data-ready="true"]').waitFor();
    const composer = page.getByRole('textbox');
    await reachable(composer);
    await composer.click();
    await page.keyboard.type('Draft before usage');
    assert.equal(await composer.inputValue(), 'Draft before usage');
    assert.ok(await composer.evaluate(el => el.checkVisibility({ checkOpacity: true })));
    const style = await page.locator('.tray-panel').evaluate(el => getComputedStyle(el).backgroundColor);
    // The native window supplies the material behind the tinted web panel.
    const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(style);
    assert.ok(rgb && Number(rgb[4] ?? 1) >= 0.5, 'missing tray tint: ' + style);
    assert.equal(rgb.slice(1, 4).every(channel => Number(channel) > 127), theme === 'light', style);
  }
});

test('the streak chart shows all seven dates inside its popup and the chart palette resolves', async t => {
  const page = await browser.open(t, 'layout-regressions?toolbar');
  await page.locator('[data-ccem-workspace-status-capsule]').click();
  const popup = page.getByRole('dialog');
  await popup.getByText('1/7', { exact: true }).waitFor();
  await paint(page);
  assert.equal(await popup.getByText(/^1\/[1-7]$/).count(), 7, 'every day has a tick');
  const box = await popup.boundingBox();
  for (let day = 1; day <= 7; day++) {
    const tick = await popup.getByText('1/' + day, { exact: true }).boundingBox();
    assert.ok(tick.width > 0 && tick.x >= box.x && tick.x + tick.width <= box.x + box.width);
  }
  const colors = await page.evaluate(() => [1, 2, 3, 4, 5].map(index => {
    const el = document.body.appendChild(document.createElement('span'));
    el.className = 'bg-chart-' + index;
    const color = getComputedStyle(el).backgroundColor;
    el.remove();
    return color;
  }));
  assert.equal(new Set(colors).size, colors.length);
  assert.ok(!colors.includes('rgba(0, 0, 0, 0)'));
});

test('analytics shows measured totals without inventing a model split while details load', async t => {
  const page = await browser.open(t, 'analytics-layout?mode=reduced', 1100, 1000);
  await page.waitForFunction(() => window.__analyticsFixture.requests.length === 1);
  await page.locator('.recharts-area-curve').first().waitFor();
  const chart = page.locator('.recharts-wrapper').first();
  const popup = page.locator('.recharts-tooltip-wrapper').first();
  const hoverToday = async () => {
    const box = await chart.boundingBox();
    await page.mouse.move(box.x + box.width - 10, box.y + 60);
    await popup.getByText('888.1M', { exact: true }).first().waitFor();
  };
  await hoverToday();
  assert.doesNotMatch(await popup.textContent(), /official|GLM-4|DeepSeek/);
  assert.ok(await popup.getByText(zh.analytics.totalTokens, { exact: true }).isVisible());

  await page.mouse.move(1, 1);
  await page.evaluate(() => window.__analyticsFixture.resolve(0, 'actual-model'));
  await page.getByText(zh.analytics.modelBreakdownLoading).waitFor({ state: 'hidden' });
  await hoverToday();
  await popup.getByText('actual-model', { exact: true }).waitFor();
  assert.equal(await popup.getByText('888.1M', { exact: true }).count(), 2,
    'the measured model total agrees with the chart total');
});

test('workspace actions fit as the strip narrows and the search field leaves room to close', async t => {
  const page = await browser.open(t, 'layout-regressions?toolbar');
  const sidebar = page.locator('[data-ccem-workspace-sidebar-toggle]');
  const search = page.locator('[data-ccem-workspace-search-trigger]');
  const panel = page.locator('[data-ccem-workspace-browser-toggle]');
  const wide = await reachable(search);
  // Reproduce the reduced content width of a sidebar without resizing the
  // window. A viewport breakpoint alone cannot tell how much space is left.
  const holder = page.locator('.workspace-status-strip').locator('..');
  await holder.evaluate(el => { el.style.width = '490px'; });
  await paint(page);
  const squeezed = await reachable(search);
  assert.ok(squeezed.width < wide.width, 'the search field reacts to the available strip width');
  const capsule = page.locator('[data-ccem-workspace-status-capsule]');
  const tightWidth = (await reachable(capsule)).width;
  await holder.evaluate(el => { el.style.width = ''; });
  await paint(page);
  assert.ok((await reachable(capsule)).width > tightWidth, 'the status capsule makes room in constrained layouts');
  await sidebar.click();
  const toggle = await reachable(sidebar);
  const compose = await reachable(page.locator('[data-ccem-workspace-new-session]'));
  assert.ok(Math.abs(compose.x - toggle.x - toggle.width) <= 1, 'titlebar actions sit edge to edge');
  for (const width of [685, 515]) {
    await page.setViewportSize({ width, height: 620 });
    await paint(page);
    const folded = await reachable(search);
    await reachable(page.getByTitle('Environment 0', { exact: true }));
    assert.ok(folded.width < wide.width && Math.abs(folded.width - folded.height) <= 1, 'search folds to an icon');
    const action = await reachable(panel);
    assert.ok(action.x + action.width < width, 'side-panel action and shadow fit');
    const clearance = await panel.evaluate(el =>
      el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right);
    assert.ok(clearance >= 4, 'the last chip has space for its shadow inside the clipping ancestor');
    await panel.click();
    await paint(page);
    const after = await reachable(panel);
    assert.ok(Math.abs(after.y - action.y) < 1, 'the controls stay aligned in side-panel mode');
  }
  await search.click();
  const dialog = page.getByRole('dialog');
  const field = await reachable(dialog.getByRole('textbox'));
  const close = button(dialog, en.common.close);
  assert.equal(await close.count(), 1, 'the search dialog has a single close control');
  const cross = await reachable(close);
  assert.ok(field.x + field.width <= cross.x, 'search text cannot run under the close button');
  await close.click();
  await dialog.waitFor({ state: 'hidden' });
  // At a very narrow split the actions may scroll, but the desktop itself
  // must stay within the viewport. The last action must still be usable.
  await page.setViewportSize({ width: 320, height: 620 });
  await paint(page);
  await panel.evaluate(el => el.scrollIntoView({ inline: 'end', block: 'nearest' }));
  await paint(page);
  await reachable(panel);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && scrollX === 0),
    'the titlebar must not widen the whole page');
});

test('plain typing between characters keeps the caret without rebuilding the selection', async t => {
  const page = await browser.open(t, 'layout-regressions?composer');
  const editor = page.getByRole('textbox');
  await editor.pressSequentially('az');
  await editor.press('ArrowLeft');
  await paint(page);
  await editor.evaluate(el => {
    const clear = Selection.prototype.removeAllRanges;
    window.caretResets = 0;
    Selection.prototype.removeAllRanges = function () {
      if (el.contains(this.anchorNode)) window.caretResets++;
      return clear.call(this);
    };
  });
  await editor.pressSequentially('bcde');
  assert.equal(await editor.innerText(), 'abcdez');
  assert.equal(await page.evaluate(() => window.caretResets), 0);
});

test('the composer grows, wraps long input, keeps a new line and clears after sending', async t => {
  const page = await browser.open(t, 'layout-regressions?composer', 350, 550);
  const model = page.getByTestId('composer-model-effort-trigger');
  const engine = page.getByTestId('composer-engine-trigger');
  await reachable(engine);
  await reachable(model);
  assert.notEqual(await model.getAttribute('aria-label'), await engine.getAttribute('aria-label'));
  assert.ok((await model.boundingBox()).width > (await engine.boundingBox()).width,
    'the narrow model picker keeps its own affordance beside the engine');
  const editor = page.getByRole('textbox');
  const empty = await reachable(editor);
  await editor.click();
  await page.keyboard.insertText('abcdefgh'.repeat(18));
  await editor.press('Shift+Enter');
  await page.keyboard.insertText('final line');
  await paint(page);
  const layout = await editor.evaluate(el => ({
    height: el.clientHeight, width: el.clientWidth, fullWidth: el.scrollWidth, text: el.innerText,
    horizontal: getComputedStyle(el).overflowX,
  }));
  assert.ok(layout.height > empty.height + 20);
  assert.ok(layout.fullWidth <= layout.width + 1, 'unbroken words wrap inside the editor');
  assert.match(layout.horizontal, /^(hidden|clip)$/, 'a vertical draft never acquires a horizontal scrollbar');
  assert.match(layout.text, /\nfinal line/);
  await editor.press('Enter');
  await page.getByRole('status').getByText(/final line/).waitFor();
  await paint(page);
  assert.equal(await editor.innerText(), '', 'submitted content clears from the editable DOM');
  assert.ok(Math.abs((await editor.boundingBox()).height - empty.height) <= 1, 'submission restores the empty height');
  await editor.click();
  await page.keyboard.insertText(('Long draft line' + '\n').repeat(28));
  await paint(page);
  const overflow = await editor.evaluate(el => ({
    height: el.clientHeight, scroll: el.scrollHeight, max: parseFloat(getComputedStyle(el).maxHeight),
  }));
  assert.ok(overflow.scroll > overflow.height && overflow.height <= 261 && overflow.max <= 261,
    'a long draft scrolls at the composer height cap ' + JSON.stringify(overflow));
});

test('webview drops preserve the draft and submit deduplicated attachments at double pixel density', async t => {
  const page = await browser.open(t, 'session-reference-composer', 1200, 900, 2);
  await exerciseComposerFileDrop(page);
});

test('compact composer aligns both round actions with the shell corners', async t => {
  const page = await browser.open(t, 'layout-regressions?composer&compact', 620, 480);
  const shell = page.locator('[data-composer-shell-card]');
  const card = await shell.boundingBox();
  const radius = await shell.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius));
  const plus = await reachable(page.getByTestId('composer-quick-menu-trigger'));
  const send = await button(page, 'Send').boundingBox();
  assert.ok(Math.abs(plus.x + plus.width / 2 - card.x - radius) <= 1);
  assert.ok(Math.abs(card.x + card.width - send.x - send.width / 2 - radius) <= 1);
  assert.ok(Math.abs(card.y + card.height - send.y - send.height / 2 - radius) <= 1);
});

test('short windows keep the effort slider, last environment and nested menu reachable', async t => {
  const page = await browser.open(t, 'layout-regressions?composer', 780, 420);
  const trigger = page.getByTestId('composer-model-effort-trigger');
  await trigger.click();
  const menu = page.getByRole('menu');
  const slider = await reachable(menu.getByRole('slider'));
  assert.ok(slider.y >= 0);
  const group = menu.getByRole('menuitem', { name: /Opus/ });
  const heights = await menu.locator('[data-env-group-row]').evaluateAll(rows => rows.map(r => r.offsetHeight));
  assert.ok(heights.length > 2 && Math.max(...heights) - Math.min(...heights) <= 1,
    'single and multiple environment rows have the same height');
  await group.hover();
  const panel = menu.getByRole('group', { name: 'claude-opus-4-8' });
  const nestedChoice = panel.getByRole('menuitem').last();
  await nestedChoice.waitFor();
  await paint(page);
  const last = await reachable(nestedChoice);
  const bounds = await panel.boundingBox();
  assert.ok(last.y + last.height <= bounds.y + bounds.height + 1, 'the submenu does not clip its last row');
  await nestedChoice.click();
  await menu.waitFor({ state: 'hidden' });
  assert.match(await trigger.getAttribute('aria-label'), /Environment 2/);
  await trigger.click();
  const list = page.locator('[data-ccem-composer-environment-scroll]');
  await list.waitFor();
  assert.equal(await list.locator(':scope > [data-orientation="vertical"]').count(), 1,
    'a long environment list shows the scroll affordance before using the wheel');
  await list.locator(':scope > [data-orientation="vertical"]').waitFor();
  await wheelToEdge(page, list.locator(viewport), true);
  const finalChoice = menu.getByRole('menuitem', { name: /Environment 19/ });
  await reachable(finalChoice);
  await finalChoice.click();
  assert.match(await trigger.getAttribute('aria-label'), /Environment 19/);
});

test('usage is available before any events and clicking the ring pins it until dismissal', async t => {
  const page = await browser.open(t, 'layout-regressions?composer&empty');
  await page.clock.install();
  const ring = button(page, en.workspace.usagePanelTitle);
  await ring.click();
  const empty = page.getByText(en.workspace.usagePanelEmpty);
  await waitForPopup(page, empty);
  await page.mouse.move(20, 20);
  await page.clock.fastForward(1000);
  await paint(page);
  await reachable(empty);
  await page.keyboard.press('Escape');
  await empty.waitFor({ state: 'hidden' });
});

test('hover opens usage, switching to composition pins the panel and renders distinct category colors', async t => {
  const page = await browser.open(t, 'layout-regressions?composer');
  await page.clock.install();
  const ring = button(page, en.workspace.usagePanelTitle);
  await ring.hover();
  const composition = button(page, en.workspace.usagePanelViewComposition);
  await page.clock.fastForward(400);
  await paint(page);
  assert.equal(await composition.count(), 1, 'hover presents the complete usage panel');
  await composition.click();
  assert.equal(await composition.getAttribute('aria-pressed'), 'true');
  const chart = page.getByLabel(en.workspace.contextCompositionTitle, { exact: true });
  await waitForPopup(page, chart);
  await page.mouse.move(20, 20);
  await page.clock.fastForward(1000);
  await paint(page);
  await reachable(chart);
  for (const light of [false, true]) {
    await page.evaluate(light => document.documentElement.classList.toggle('light', light), light);
    const colors = await chart.evaluate(el => Array.from(el.children, child => getComputedStyle(child).backgroundColor));
    assert.equal(new Set(colors).size, 6, 'all six composition colors resolve');
    assert.ok(!colors.includes('rgba(0, 0, 0, 0)'));
  }
  await page.mouse.click(20, 20);
  await chart.waitFor({ state: 'hidden' });
});

test('skill suggestions with the same name show both file paths before selection', async t => {
  const page = await browser.open(t, 'composer-scroll', 760, 540);
  await page.getByRole('textbox').pressSequentially('$review');
  await page.getByRole('option').filter({ hasText: '$review' }).first().waitFor();
  for (const scope of ['global', 'project']) {
    const path = '/fixture/' + scope + '/review/SKILL.md';
    const option = page.getByRole('option').filter({ hasText: path });
    assert.equal(await option.count(), 1, 'same-name skills are distinguished by ' + path);
    await reachable(option.getByText(path, { exact: true }));
    assert.match(await option.textContent(), /\$review/);
  }
});

test('a lone mention list has one scroll owner and the last file is selectable by wheel', async t => {
  const page = await browser.open(t, 'composer-scroll?externalStylesOnly', 640, 480);
  const input = page.getByRole('textbox');
  await input.pressSequentially('@file');
  const options = page.getByRole('option');
  await page.getByRole('option', { name: /file-07/ }).waitFor();
  await input.press('ArrowDown');
  const selected = page.getByRole('option', { name: /file-01/, selected: true });
  await selected.waitFor();
  assert.notEqual(await selected.evaluate(el => getComputedStyle(el).boxShadow), 'none',
    'the selected row has a visible focus ring');
  const owners = await options.first().evaluate(el => {
    const scrollOwners = [];
    for (let p = el.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(style.overflowY)) {
        scrollOwners.push(style.scrollbarWidth);
      }
    }
    return scrollOwners;
  });
  assert.deepEqual(owners, ['none'], 'only the custom scrollbar should appear');
  const list = page.getByRole('listbox');
  await list.locator(':scope > [data-orientation="vertical"]').waitFor();
  await wheelToEdge(page, list.locator(viewport), true);
  await reachable(options.last());
  await options.last().click();
  assert.match(await input.textContent(), /file-07/);
  await list.waitFor({ state: 'hidden' });
});

test('a long question and queued messages keep separate, usable actions', async t => {
  const page = await browser.open(t, 'composer-scroll', 640, 480);
  await button(page, 'question-queue').click();
  await wheelToEdge(page, page.locator('[data-composer-attention-scroll="interruption"]'), true);
  const answer = button(page, 'Submit answer');
  await reachable(answer);
  await answer.click();
  const remove = page.locator('[data-ccem-composer-queued-message="queue-2"] button');
  await reachable(remove);
  await remove.click();
  assert.deepEqual(await page.evaluate(() => {
    const { answers, removed } = window.composerScrollFixture;
    return [answers, removed];
  }), [1, ['queue-2']]);
});

test('streaming thinking follows the tail until the reader scrolls up and resumes at the bottom', async t => {
  const page = await browser.open(t, 'layout-regressions?thinking');
  const panel = page.locator(viewport).filter({ hasText: 'Step 40' });
  const expectTail = () => panel.evaluate(el =>
    el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2);
  const append = async n => {
    await button(page, 'Append steps').click();
    await page.locator('pre').filter({ hasText: 'Step ' + n }).waitFor();
    await paint(page);
  };
  await panel.waitFor();
  await paint(page);
  assert.ok(await expectTail());
  await append(60);
  assert.ok(await expectTail());
  await wheelToEdge(page, panel, false);
  await paint(page);
  await append(80);
  assert.equal(await panel.evaluate(el => el.scrollTop), 0);
  await wheelToEdge(page, panel, true);
  await paint(page);
  await append(100);
  assert.ok(await expectTail());
});

test('only completed background work can be dismissed and its close button stays inside the row', async t => {
  const page = await browser.open(t, 'attention-layout', 900, 700);
  const row = page.locator('[data-ccem-background-tasks-trigger]');
  const dismiss = button(page, zh.workspace.backgroundTasksDismiss);
  await row.waitFor();
  assert.equal(await dismiss.count(), 0);
  await button(page, 'completed').click();
  await dismiss.hover();
  await paint(page);
  const bounds = await reachable(row);
  const close = await reachable(dismiss);
  assert.ok(close.y >= bounds.y && close.y + close.height <= bounds.y + bounds.height);
  await dismiss.click();
  await row.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-ccem-background-tasks-popover]').count(), 0);
  assert.equal(await page.evaluate(() => window.attentionFixture.calls.some(
    ({ command }) => command.includes('stop_background_task'))), false);
});

test('review stays open while editing a draft and closing it leaves the draft intact', async t => {
  const page = await browser.open(t, 'attention-layout?review', 1120, 840);
  await page.getByText('Transcript 第 40 行', { exact: false }).waitFor();
  const trigger = page.locator('[data-ccem-workspace-review-trigger]');
  const editor = page.locator('[contenteditable="true"]');
  await trigger.click();
  const close = button(page, zh.workspace.reviewClose);
  await close.waitFor();
  await editor.click();
  await page.keyboard.insertText('draft while reviewing');
  await paint(page);
  assert.ok(await close.isVisible(), 'editing the composer must not dismiss the review');
  await reachable(close);
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  await close.click();
  await close.waitFor({ state: 'hidden' });
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.match(await editor.innerText(), /draft while reviewing/);
});

test('external actions stay open across the hover gap and dismiss on exit or Escape', async t => {
  const page = await browser.open(t, 'attention-layout', 900, 700);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  const trigger = button(page, zh.workspace.externalActions);
  const menu = page.getByRole('menu');
  const handoff = menu.getByRole('menuitem', { name: zh.workspace.hermesHandoffTitle });
  const point = await reachable(trigger);
  const launcher = await trigger.elementHandle();
  const hover = await launcher.evaluateHandle(el => {
    const state = { interrupted: false };
    el.addEventListener('pointerleave', () => { state.interrupted = true; }, { once: true });
    return state;
  });
  // A locator hover can retry when opening the menu itself intercepts the
  // pointer. Move once, as a user would, and observe the resulting hit target.
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
  await paint(page);
  // Keep the pointer over the launcher through the tooltip delay. A modal
  // menu makes the launcher inert and can start its close timer immediately.
  await page.clock.fastForward(1000);
  await paint(page);
  assert.ok(await handoff.isVisible(), 'hover must not dismiss the menu under the pointer');
  assert.equal((await hover.jsonValue()).interrupted, false, 'opening the menu must not interrupt hover');
  assert.equal(await trigger.count(), 1, 'hover must leave the launcher in the accessibility tree');
  assert.ok(await launcher.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }), 'the launcher must still receive pointer events while its menu is open');
  assert.equal(await page.getByRole('tooltip').count(), 0, 'the tooltip must not cover the menu');
  const motion = await menu.evaluate(el => getComputedStyle(el).animationName);
  assert.notEqual(motion, 'none', 'open menus have an entry animation with normal motion enabled');
  await handoff.hover();
  await page.clock.fastForward(1000);
  await reachable(handoff);
  assert.equal(await page.getByRole('tooltip').count(), 0);
  await page.mouse.move(15, 15);
  await page.clock.fastForward(1000);
  await menu.waitFor({ state: 'hidden' });
  await trigger.hover();
  await handoff.waitFor();
  await page.keyboard.press('Escape');
  await paint(page);
  await page.clock.fastForward(1000);
  await paint(page);
  assert.equal(await launcher.getAttribute('aria-expanded'), 'false', 'Escape must keep the menu closed');
  await menu.waitFor({ state: 'hidden' });
});

test('queued messages leave the transcript tail reachable, while expanded plans can be collapsed without approval', async t => {
  const page = await browser.open(t, 'attention-layout', 760, 640);
  const log = page.locator(transcript);
  const lastLine = page.getByText('Transcript 第 40 行', { exact: false });
  await lastLine.waitFor();
  const queue = page.locator('[data-ccem-composer-queue]');
  await queue.waitFor();
  const bounds = await log.boundingBox();
  assert.ok(bounds.y + bounds.height <= (await queue.boundingBox()).y);
  await wheelToEdge(page, log, false);
  await wheelToEdge(page, log, true);
  await reachable(lastLine);
  await button(page, 'mixed').click();
  const toggle = page.locator('[aria-controls^="plan-exit-body-"]');
  await reachable(toggle);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  const writes = await page.evaluate(() =>
    window.attentionFixture.calls.filter(({ command }) => /^(send_|respond_|enqueue_)/.test(command)));
  assert.deepEqual(writes, []);
});

test('macOS fullscreen lights and status controls share the native titlebar baseline', async t => {
  const page = await browser.open(t, 'layout-regressions?toolbar&fullscreen');
  const controls = page.getByRole('group', { name: en.common.windowControls });
  const light = await reachable(button(controls, en.common.close));
  const { x, y } = tauri.app.windows[0].trafficLightPosition;
  // The native macOS overlay origin is 8 points above the web titlebar.
  // See the measured offset in macos-window-chrome.test.mjs.
  assert.equal(light.x, x);
  assert.equal(light.y + 8, y);
  const sidePanel = page.locator('[data-ccem-workspace-browser-toggle]');
  for (const mode of ['normal', 'side panel']) {
    const row = await reachable(page.locator('[data-ccem-workspace-sidebar-toggle]'));
    assert.ok(row.x >= (await controls.boundingBox()).width + light.x, mode);
    assert.ok(Math.abs(row.y + row.height / 2 - light.y - light.height / 2) < 1, mode);
    await sidePanel.click();
  }
  for (const label of [en.common.minimize, en.common.exitFullscreen, en.common.close]) {
    await button(controls, label).click();
  }
  assert.deepEqual(await page.evaluate(() => window.windowActions), [
    { action: 'minimize' }, { action: 'exit-fullscreen' }, { action: 'close' },
  ]);
});

test('starting a suggested session keeps the confirmation inside an actionable button', async t => {
  const page = await browser.open(t, 'layout-regressions?steps', 380, 400);
  await button(page, en.workspace.nextStepStartSession).click();
  const started = button(page, en.workspace.nextStepStarted);
  await paint(page);
  assert.ok(await started.isVisible(), 'the confirmation is an actionable button');
  await reachable(started);
  await started.click();
  assert.equal(await page.getByRole('status').textContent(), 'child');
});

test('zoomed Markdown fits the transcript and wide code or tables scroll locally', async t => {
  const page = await browser.open(t, 'layout-regressions', 420, 650);
  const log = page.locator(transcript);
  const item = page.getByRole('listitem').nth(9);
  await item.waitFor();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--ccem-app-zoom') === '1');
  const typography = () => item.evaluate(el => ({
    item: parseFloat(getComputedStyle(el).fontSize),
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  await page.evaluate(() => document.fonts.ready);
  const initial = await typography();
  await page.keyboard.press('Control+Alt+Equal');
  await paint(page);
  const zoom = () => page.evaluate(() => Number(document.documentElement.style.getPropertyValue('--ccem-app-zoom')));
  assert.equal(await zoom(), 1,
    'an Alt chord is not a zoom command');
  for (let i = 0; i < 4; i++) {
    const before = await zoom();
    await page.keyboard.press('ControlOrMeta+Equal');
    const after = await zoom();
    assert.ok(after > before, `each shortcut advances zoom, got ${before} to ${after}`);
  }
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-zoom-transitioning'));
  await page.evaluate(() => document.fonts.ready);
  await paint(page);
  const scaled = await typography();
  const factor = await zoom();
  assert.ok(factor > 1.25 && Math.abs(scaled.item / initial.item - factor) < 0.02
    && Math.abs(scaled.root / initial.root - factor) < 0.02,
  'zoom shortcut scales text through the production stylesheet ' + JSON.stringify({ initial, scaled, factor }));
  const zoomed = await item.evaluate(el => {
    const style = getComputedStyle(el);
    const context = document.createElement('canvas').getContext('2d');
    context.font = style.fontSize + ' ' + style.fontFamily;
    const left = el.getBoundingClientRect().left;
    // An outside number must fit between the item's text and its paint clip.
    let clipLeft = 0;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const container = getComputedStyle(p);
      if (container.overflowX !== 'visible' || container.contain.includes('paint')) {
        clipLeft = Math.max(clipLeft, p.getBoundingClientRect().left);
      }
    }
    return {
      markerWidth: context.measureText('10. ').width,
      gutter: left - clipLeft, numbered: style.listStyleType !== 'none',
    };
  });
  assert.ok(zoomed.numbered && zoomed.gutter >= zoomed.markerWidth, JSON.stringify(zoomed));
  assert.ok(await log.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no transcript-wide scroll');
  for (const local of [page.locator('pre'), page.getByRole('table').locator('..')]) {
    assert.ok(await local.evaluate(el => el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)),
      'long code lines and table cells remain reachable');
  }
  const prose = page.getByRole('paragraph').last();
  assert.ok(await prose.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'unbroken text wraps');
  const edge = await prose.evaluate(el => {
    for (let box = el.parentElement; box; box = box.parentElement) {
      if (!getComputedStyle(box).contain.includes('paint')) continue;
      const clip = box.getBoundingClientRect();
      const body = box.firstElementChild.getBoundingClientRect();
      return Math.min(body.left - clip.left, clip.right - body.right);
    }
    return null;
  });
  assert.ok(edge === null || edge >= 2, 'paint containment must leave room for glyph overhang on both edges');
  await page.keyboard.press('ControlOrMeta+Digit0');
  await page.waitForFunction(({ el, initial }) => parseFloat(getComputedStyle(el).fontSize) === initial,
    { el: await item.elementHandle(), initial: initial.item });
  assert.equal(await page.evaluate(() => localStorage.getItem('ccem-zoom-level')), null);
});

test('history reaches the latest message, then loading older messages holds the reading position', async t => {
  const page = await browser.open(t, 'layout-regressions?history', 650, 560);
  const log = page.locator(transcript);
  const last = page.getByText('Round 89 ', { exact: false });
  await reachable(last);
  const rows = page.locator('[data-transcript-item-key]');
  const current = await rows.count();
  const topRow = (await rows.first().innerText()).split('\n')[0];
  const box = await reachable(log);
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.wheel(0, -10_000);
  await page.waitForFunction(n => document.querySelectorAll('[data-transcript-item-key]').length > n, current);
  await paint(page);
  const anchor = await reachable(page.getByText(topRow, { exact: true }));
  assert.ok(anchor.y < 100, 'the original first row stays near the top after prepend');
  await wheelToEdge(page, log, true);
  await reachable(last);
});

test('the outgoing copy action sits below the bubble and copies just the request', async t => {
  const page = await browser.open(t, 'layout-regressions?outgoing', 650, 540);
  const request = 'Please copy this exact request';
  const text = page.getByText(request, { exact: true });
  await text.hover();
  const bottom = await text.evaluate(el => {
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (parseFloat(style.borderRadius) > 0 && parseFloat(style.paddingBottom) > 0) {
        return node.getBoundingClientRect().bottom;
      }
    }
  });
  assert.ok(Number.isFinite(bottom), 'the request has a painted bubble');
  const copy = button(page, en.workspace.copyMessage);
  await waitForPopup(page, copy);
  assert.ok((await reachable(copy)).y >= bottom - 1, 'the copy action must stay outside the bubble');
  // Keep the user's actual clipboard outside the test boundary.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async content => { window.copiedRequest = content; } },
    });
  });
  await copy.click();
  await button(page, en.workspace.copied).waitFor();
  assert.equal(await page.evaluate(() => window.copiedRequest), request);
});

test('hover exposes the actions for one message and keeps them reachable', async t => {
  const page = await browser.open(t, 'layout-regressions?history', 650, 560);
  for (const n of [86, 87]) {
    const text = page.getByText('Round ' + n + ' ', { exact: false });
    const copy = button(page, en.workspace.copyMessage);
    const row = page.locator('[data-transcript-item-key]').filter({ has: text });
    const box = await row.boundingBox();
    await page.mouse.move(box.x + box.width - 12, box.y + 8);
    await paint(page);
    assert.equal(await button(row, en.workspace.copyMessage).evaluate(el => getComputedStyle(el).pointerEvents),
      'none', 'blank space beside a message must not activate its toolbar');
    await text.hover();
    await paint(page);
    const hitTargets = await copy.evaluateAll(buttons => buttons.filter(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }).map(el => el.closest('[data-transcript-item-key]').textContent));
    assert.equal(hitTargets.length, 1);
    assert.match(hitTargets[0], new RegExp('Round ' + n + ' '));
    const action = button(row, en.workspace.copyMessage);
    await action.hover();
    await reachable(action);
  }
});

async function selectWords(page, first, last) {
  const start = await reachable(first);
  const end = await reachable(last);
  await page.mouse.move(start.x + 1, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 8 });
  await page.mouse.up();
  await paint(page);
  return { start, end };
}

test('a selection across paragraphs saves the DOM quote and leaves the top line uncovered', async t => {
  const page = await browser.open(t, 'layout-regressions?paragraphs', 600, 560);
  const { start } = await selectWords(page, page.locator('strong'), page.locator('em'));
  const selection = await page.evaluate(() => {
    const selected = window.getSelection();
    return { dom: selected.getRangeAt(0).toString(), display: selected.toString() };
  });
  assert.match(selection.dom, /First paragraph[\s\S]*Second paragraph/);
  assert.notEqual(selection.display, selection.dom, 'the browser inserts paragraph boundaries');
  const colors = await reachable(page.locator('[data-workspace-annotation-color-bubble]'));
  assert.ok(colors.y >= start.y + start.height || colors.y + colors.height <= start.y
    || colors.x + colors.width <= start.x || colors.x >= start.x + start.width,
  'palette must not overlap a selection next to the top of the viewport');
  await button(page, en.workspace.selectionAddToTask).click();
  const quote = page.locator('[data-workspace-selection-action] p').first();
  assert.equal(await quote.textContent(), selection.dom.trim(), 'the quote uses offsets in the DOM text');
  await page.getByRole('textbox').fill('Crosses a paragraph boundary');
  await page.getByRole('textbox').press('ControlOrMeta+Enter');
  await paint(page);
  assert.ok(await page.locator('[data-workspace-selection-highlight="saved"]').count() >= 2,
    'both lines remain highlighted after saving');
});

test('an unsaved annotation follows its words when a pane narrows', async t => {
  const page = await browser.open(t, 'layout-regressions?reflow', 680, 560);
  const words = page.getByRole('strong').filter({ hasText: 'Selected words' });
  const { start } = await selectWords(page, words, words);
  const highlight = page.locator('[data-workspace-selection-highlight="candidate"]').first();
  await highlight.waitFor();
  // A bare selection dismisses on resize. During editing it must remain
  // anchored, including when a narrower viewport changes the line breaks.
  await button(page, en.workspace.selectionAddToTask).click();
  const note = page.getByRole('textbox');
  await note.fill('Keep this draft');
  await page.setViewportSize({ width: 370, height: 560 });
  await paint(page);
  await paint(page);
  const line = await words.boundingBox();
  assert.ok(line.y > start.y + 12, 'the selected text wraps onto the next line');
  assert.equal(await note.inputValue(), 'Keep this draft');
  const mark = await highlight.count() ? await highlight.boundingBox() : null;
  assert.ok(mark && Math.abs(mark.x - line.x) < 5 && Math.abs(mark.y - line.y) < 6,
    'candidate highlight follows reflowed text ' + JSON.stringify({ line, mark }));
});

test('a multi-node annotation keeps the selection clear and tracks its text while scrolling', async t => {
  const page = await browser.open(t, 'layout-regressions?history', 650, 560);
  const line = page.getByText('Round 86 ', { exact: false });
  const { start, end } = await selectWords(page, line.locator('strong'), line.locator('em'));
  assert.equal(await page.locator('[data-workspace-annotation-color-bubble]').count(), 1,
    'the multi-node selection must produce one annotation palette');
  assert.equal(await line.locator('strong').evaluate(el => getComputedStyle(el, '::selection').backgroundColor),
    'rgba(0, 0, 0, 0)', 'the custom highlight suppresses the native selection background');
  const colors = await reachable(page.locator('[data-workspace-annotation-color-bubble]'));
  assert.ok(colors.y >= start.y + start.height || colors.y + colors.height <= start.y
    || colors.x + colors.width <= start.x || colors.x >= end.x + end.width,
  'annotation palette leaves the selected text visible');
  await button(page, en.workspace.selectionAddToTask).click();
  await page.getByText('bold words and more text', { exact: true }).waitFor();
  const note = page.getByRole('textbox');
  await note.fill('Remember this');
  assert.ok(await note.evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'short note has no scroll overflow');
  assert.match(await note.evaluate(el => getComputedStyle(el).overflowX), /^(hidden|clip)$/,
    'note editing keeps the horizontal scrollbar off even with fractional font metrics');
  await note.press('ControlOrMeta+Enter');
  const mark = page.locator('[data-workspace-selection-highlight="saved"]').first();
  await mark.waitFor();
  const baseline = await mark.boundingBox();
  assert.ok(Math.abs(baseline.y - start.y) < 6 && Math.abs(baseline.x - start.x) < 5, 'highlight starts on selected words');
  await page.mouse.move(30, 220);
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(({ el, y }) => el.getBoundingClientRect().y > y + 50,
    { el: await line.elementHandle(), y: start.y });
  const after = await reachable(line.locator('strong'));
  assert.ok(Math.abs((await mark.boundingBox()).y - baseline.y - after.y + start.y) < 2,
    'highlight moves by the same amount as the selected text');
  const edit = button(page, en.workspace.composerAnnotationEdit);
  await reachable(edit);
  await edit.click();
  assert.equal(await note.inputValue(), 'Remember this');
});

test('model shares use the selected time buckets and display visibly distinct bars', async t => {
  const page = await browser.open(t, 'settings-profile?analytics', 480, 360);
  const rows = await page.locator('#root').innerText();
  assert.match(rows, /Beta\s*30\s*75\.0%\s*Alpha\s*10\s*25\.0%/);
  assert.doesNotMatch(rows, /Other/);
  const bars = await page.locator('#root div[style*="width"]').evaluateAll(elements =>
    elements.map(el => ({ width: el.clientWidth, color: getComputedStyle(el).backgroundColor })));
  assert.equal(bars.length, 2);
  assert.ok(Math.abs(bars[0].width - 3 * bars[1].width) < 3);
  assert.notEqual(bars[0].color, bars[1].color);
  for (const bar of bars) assert.notEqual(bar.color, 'rgba(0, 0, 0, 0)');
});

test('theme selection updates the visible palette and persists the selected mode', async t => {
  const page = await browser.open(t, 'settings-profile', 1260, 760);
  const dark = button(page, en.settings.dark);
  await dark.waitFor();
  const palette = () => dark.evaluate(el => getComputedStyle(el).getPropertyValue('--background'));
  const light = await palette();
  assert.ok(light.trim());
  await dark.click();
  await page.waitForFunction(() => window.profileCalls.some(c => c.args.settings?.theme === 'dark'));
  assert.notEqual(await palette(), light);
  await page.emulateMedia({ colorScheme: 'light' });
  await button(page, en.settings.system).click();
  await page.waitForFunction(() => window.profileCalls.some(c => c.args.settings?.theme === 'system'));
  assert.equal(await palette(), light);
});

test('switching the settings language also translates an empty environment search', async t => {
  const page = await browser.open(t, 'settings-profile', 1260, 760);
  await page.getByText(en.settings.language, { exact: true }).waitFor();
  const filter = page.getByPlaceholder(en.environments.searchPlaceholder, { exact: true });
  await filter.fill('no-such-environment');
  await page.getByText(en.environments.noResults, { exact: true }).waitFor();
  await button(page, '中文').click();
  await page.getByText(zh.settings.language, { exact: true }).waitFor();
  await page.getByText(zh.environments.noResults, { exact: true }).waitFor();
  await button(page, 'English').click();
  await filter.clear();
  await page.getByText('Test 0', { exact: true }).waitFor();
  assert.equal(await page.getByText(en.environments.noResults, { exact: true }).count(), 0);
});

test('About opens the repository and issue tracker through the native shell bridge', async t => {
  const page = await browser.open(t, 'settings-profile', 1260, 760);
  await button(page, en.settings.about).click();
  await button(page, 'GitHub').click();
  await button(page, en.settings.feedback).click();
  assert.deepEqual(await page.evaluate(() => window.profileCalls
    .filter(c => c.command === 'plugin:shell|open').map(c => c.args.path)), [
    'https://github.com/Genuifx/ccem', 'https://github.com/Genuifx/ccem/issues',
  ]);
});

test('hovering a grid card exposes its enable switch without activating the environment', async t => {
  const page = await browser.open(t, 'settings-profile?grid');
  const name = page.getByRole('heading', { name: 'Test 0' });
  const toggle = page.getByRole('switch', { name: en.environments.disableEnv }).first();
  await page.mouse.move(1, 1);
  await paint(page);
  const shown = () => toggle.evaluate(el => el.checkVisibility({ checkOpacity: true }));
  assert.equal(await shown(), false, 'an idle card hides its management controls');
  await name.hover();
  await toggle.evaluate(el => Promise.all(el.parentElement.getAnimations().map(a => a.finished)));
  assert.ok(await shown(), 'hover reveals the switch');
  const row = await name.boundingBox();
  const box = await reachable(toggle);
  assert.ok(box.y > row.y + row.height && box.x > row.x + row.width / 2);
  await toggle.click();
  const enable = page.getByRole('switch', { name: en.environments.enableEnv });
  await enable.waitFor();
  assert.equal(await enable.getAttribute('aria-checked'), 'false');
  await enable.click();
  await enable.waitFor({ state: 'hidden' });
  const writes = await page.evaluate(() => window.profileCalls);
  assert.deepEqual(writes.map(c => c.command), ['save_enabled_environments', 'save_enabled_environments']);
  assert.deepEqual(writes[0].args.names, ['Test 1', 'Test 2', 'Test 3', 'Test 4']);
  assert.ok(writes[1].args.names.includes('Test 0'));
});

test('checking a Claude task profile never auto-repairs it and repair uses the displayed path', async t => {
  const page = await browser.open(t, 'settings-profile?profile');
  const calls = () => page.evaluate(() => window.profileCalls);
  await button(page, en.cron.profileCheck).click();
  const apply = button(page, en.cron.profileApply);
  await apply.waitFor();
  assert.equal(await apply.isEnabled(), false);
  assert.deepEqual(await calls(), [{ command: 'inspect_claude_task_profile', args: { workingDir: '/project' } }]);
  await page.getByRole('switch', { name: en.cron.profileTrustAction }).click();
  await page.getByRole('switch', { name: /sample/ }).click();
  await apply.click();
  await page.getByText(en.cron.profileTrusted, { exact: true }).waitFor();
  const requests = await calls();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], {
    command: 'repair_claude_task_profile',
    args: { workingDir: '/canonical/project', trustProject: true, skillNames: ['sample'] },
  });
});
