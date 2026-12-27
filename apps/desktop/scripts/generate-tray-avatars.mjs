#!/usr/bin/env node
// The native tray cannot render LeadAvatar.tsx, so its art and default names
// are exported to src-tauri/native/tray/avatars.json. Rerun after changing
// either; test/tray-native.test.mjs fails when the file is out of date.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const avatarFile = path.join(desktopDir, 'src-tauri', 'native', 'tray', 'avatars.json');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LeadAvatar } from '@/components/lead/LeadAvatar';
import { LEAD_AVATARS, avatarNameKey } from '@/components/lead/leadAvatars';
export const avatars = LEAD_AVATARS.map((key) => ({
  key,
  nameKey: avatarNameKey(key).split('.')[1],
  svg: renderToStaticMarkup(createElement(LeadAvatar, { avatar: key })),
}));
`;

export async function renderAvatars() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ccem-tray-avatars-'));
  try {
    const outfile = path.join(tempDir, 'avatars.cjs');
    await build({
      stdin: { contents: entry, resolveDir: desktopDir, loader: 'tsx' },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      alias: { '@': path.join(desktopDir, 'src') },
      outfile,
    });
    const { avatars } = createRequire(import.meta.url)(outfile);
    const names = async (locale) =>
      JSON.parse(await fs.readFile(path.join(desktopDir, 'src', 'locales', `${locale}.json`), 'utf8')).lead;
    const [zh, en] = await Promise.all([names('zh'), names('en')]);
    const entries = avatars.map(({ key, nameKey, svg }) => [
      key,
      {
        zh: zh[nameKey],
        en: en[nameKey],
        svg: svg
          .replace(/^<svg [^>]*>/, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'),
      },
    ]);
    return `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await fs.writeFile(avatarFile, await renderAvatars());
}
