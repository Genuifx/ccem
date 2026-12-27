import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { avatarFile, renderAvatars } from '../scripts/generate-tray-avatars.mjs';

test('native tray avatars match the lead avatars in the app', async () => {
  const committed = (await fs.readFile(avatarFile, 'utf8')).replaceAll('\r\n', '\n');
  assert.equal(
    committed,
    await renderAvatars(),
    'run `node scripts/generate-tray-avatars.mjs` after changing lead avatars or their names',
  );
  for (const [key, art] of Object.entries(JSON.parse(committed))) {
    assert.ok(art.zh && art.en, `${key} needs a name in both languages`);
    assert.match(art.svg, /^<svg xmlns=/);
  }
});
