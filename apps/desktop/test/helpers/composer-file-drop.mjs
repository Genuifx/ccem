import assert from 'node:assert/strict';

export async function exerciseComposerFileDrop(page, onReferences) {
  const results = [];
  const paths = ['/fixture/project/你好 world.md', '/tmp/outside spec.pdf', '/fixture/project/你好 world.md'];
  const card = page.locator('[data-composer-shell-card]');
  const chips = page.locator('[data-composer-attachment-chip]');
  const editor = page.locator('[contenteditable="true"]');
  async function emit(type, inside = true, droppedPaths = paths) {
    const box = await card.boundingBox();
    await page.evaluate(async ({ type, inside, paths, box }) => {
      const emit = window.ccemFixtureEmit;
      // Match the native backend: Wry's macOS payload is in AppKit points.
      const scale = /Mac/i.test(navigator.platform) ? 1 : window.devicePixelRatio;
      await emit(`tauri://drag-${type}`, type === 'leave' ? {} : {
        paths, position: { x: (box.x + box.width / 2) * scale, y: (inside ? box.y + box.height / 2 : box.y - 20) * scale },
      });
    }, { type, inside, paths: droppedPaths, box });
  }
  await editor.waitFor();
  await editor.pressSequentially('draft before drop');
  await emit('enter', false);
  assert.equal(await card.getAttribute('data-composer-drop-active'), null);
  await emit('over');
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await card.getAttribute('data-composer-drop-active'), 'true',
    'the webview receives a drag over the composer');
  await emit('leave');
  await page.waitForFunction(() => !document.querySelector('[data-composer-drop-active]'));
  await emit('drop', false);
  assert.equal(await chips.count(), 0);
  await emit('drop');
  await page.waitForFunction(() => document.querySelectorAll('[data-composer-attachment-chip]').length === 2);
  assert.equal(await editor.evaluate((e) => document.activeElement === e), true);
  await emit('drop');
  assert.equal(await chips.count(), 2);
  assert.match(await editor.textContent(), /draft before drop/);
  assert.equal(await chips.filter({ hasText: '你好 world.md' }).getAttribute('title'), paths[0]);
  results.push('Retina enter/over/leave/drop: outside ignored, inside highlighted, paths deduplicated, editor focused');
  await chips.filter({ hasText: 'outside spec.pdf' }).getByRole('button', { name: '移除附件', exact: true }).click();
  assert.equal(await chips.count(), 1);
  await editor.click(); await editor.press('End'); await editor.pressSequentially(' @README');
  await page.getByRole('option', { name: /README.md/ }).click();
  await editor.evaluate((element) => {
    const data = new DataTransfer(); data.setData('text/plain', ' pasted after file');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  assert.match(await editor.textContent(), /README.md/);
  assert.match(await editor.textContent(), /pasted after file/);
  await onReferences?.();
  await page.getByRole('button', { name: '发送当前消息', exact: true }).click();
  await page.waitForFunction(() => window.sessionReferenceFixture.submissions.length === 1);
  const submission = await page.evaluate(() => window.sessionReferenceFixture.submissions[0]);
  assert.equal(submission.attachments.length, 1);
  assert.equal(submission.attachments[0].absolutePath, paths[0]);
  assert.equal(submission.attachments[0].relativePath, '你好 world.md');
  assert.match(submission.text, /README.md/);
  assert.match(submission.text, /pasted after file/);
  assert.equal(await chips.count(), 0);
  results.push('remove external file, select @README, paste text, submit: correct payload and cleared attachments');
  await emit('drop', true, ['/tmp/attachment-only.txt']);
  await page.getByRole('button', { name: '发送当前消息', exact: true }).click();
  await page.waitForFunction(() => window.sessionReferenceFixture.submissions.length === 2);
  results.push('attachment-only draft submits without requiring text');
  return results;
}
