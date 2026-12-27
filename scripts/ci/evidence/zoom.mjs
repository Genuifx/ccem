import { layoutBrowser } from '../../../apps/desktop/test/helpers/layout-browser.mjs';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('requires GitHub hosted runner');
const app = await layoutBrowser();
const cleanup = [];
try {
  const page = await app.open({ after(fn) { cleanup.push(fn); } }, 'layout-regressions', 420, 650);
  const item = page.getByRole('listitem').nth(9);
  await item.waitFor();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--ccem-app-zoom') === '1');
  const inspect = (msg) => item.evaluate((el, label) => {
    const root = document.documentElement;
    return [label, el.tagName, el.textContent.slice(0, 30), getComputedStyle(el).fontSize, getComputedStyle(root).fontSize,
      root.style.getPropertyValue('--ccem-app-zoom'), getComputedStyle(el).transition, el.getBoundingClientRect().height,
      el.getBoundingClientRect().y, [...document.getAnimations()].map(a => a.constructor.name).slice(0, 10)];
  }, msg).then(v => console.log('ZOOM', JSON.stringify(v)));
  await inspect('initial');
  const displayed = await item.evaluate(el => Array.from(document.styleSheets).flatMap(sheet =>
    [...sheet.cssRules].filter(rule => rule.selectorText && rule.style?.fontSize && el.matches(rule.selectorText))
      .map(rule => [rule.selectorText, rule.style.fontSize])));
  console.log('MATCHING STYLES', JSON.stringify(displayed).slice(0, 1400));
  for (const command of ['Control+Alt+Equal', ...Array(4).fill('ControlOrMeta+Equal')]) {
    await page.keyboard.press(command);
    await page.evaluate(() => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))));
    await inspect(command);
  }
  for (const ms of [80, 200, 800]) {
    await page.waitForTimeout(ms);
    await inspect('after ' + ms);
  }
} finally {
  for (const fn of cleanup) await fn();
  await app.close();
}
