import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const desktopDir = path.resolve(import.meta.dirname, '..');
const tauriDir = path.join(desktopDir, 'src-tauri');

function extractRegisteredAppCommands(source) {
  const block = source.match(
    /\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\n\s*\]\)/,
  )?.[1];
  assert.ok(block, 'lib.rs must contain the Tauri generate_handler command list');

  return block
    // Conditional commands still need an explicit ACL. Remove their Rust cfg
    // attributes before splitting so commas inside cfg(all(...)) are not names.
    .replace(/#\[\s*cfg\b[^\]]*\]/g, '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split('::').at(-1));
}

function extractAllowedManifestCommands(source) {
  const block = source.match(/commands\.allow\s*=\s*\[([\s\S]*?)\]/)?.[1];
  assert.ok(block, 'trusted app permission must declare commands.allow');
  return [...block.matchAll(/"([a-z0-9_]+)"/g)].map((match) => match[1]);
}

function assertUnique(values, label) {
  assert.equal(new Set(values).size, values.length, `${label} must not contain duplicates`);
}

// Cargo regenerates these files. Validate the checkout before a build can hide a bad merge.
const schemaDir = path.join(tauriDir, 'gen', 'schemas');

test('checked-in Tauri schemas contain valid JSON', async () => {
  for (const file of await fs.readdir(schemaDir)) {
    if (!file.endsWith('.json')) continue;
    const source = await fs.readFile(path.join(schemaDir, file), 'utf8');
    assert.doesNotThrow(() => JSON.parse(source), `invalid generated Tauri schema: ${file}`);
  }
});

test('Tauri capabilities grant desktop privileges only to trusted app webviews', async () => {
  const capabilitiesDir = path.join(tauriDir, 'capabilities');
  const [tauriConfigSource, capabilitySource, capabilityFiles] = await Promise.all([
    fs.readFile(path.join(tauriDir, 'tauri.conf.json'), 'utf8'),
    fs.readFile(path.join(capabilitiesDir, 'default.json'), 'utf8'),
    fs.readdir(capabilitiesDir),
  ]);
  const tauriConfig = JSON.parse(tauriConfigSource);
  const capability = JSON.parse(capabilitySource);

  assert.equal(tauriConfig.app.withGlobalTauri, false);
  assert.deepEqual(capability.webviews, ['main', 'desktop-pet', 'tray-cockpit']);
  assert.ok(capability.permissions.includes('trusted-app-commands'));
  assert.ok(!capability.webviews.includes('browser'));
  assert.ok(
    capability.webviews.every((label) => !label.includes('*')),
    'trusted capability labels must not use globs that can match browser-* webviews',
  );

  for (const file of capabilityFiles.filter((name) => name.endsWith('.json'))) {
    const candidate = JSON.parse(
      await fs.readFile(path.join(capabilitiesDir, file), 'utf8'),
    );
    assert.equal(
      Object.hasOwn(candidate, 'windows'),
      false,
      `${file}: window-scoped capabilities leak into every child webview in that window`,
    );
    assert.ok(
      (candidate.webviews ?? []).every(
        (label) => !label.startsWith('browser') && !label.includes('*'),
      ),
      `${file}: privileged capabilities must use exact trusted app webview labels`,
    );
  }
});

test('trusted command ACLs stay in lockstep with generate_handler', async () => {
  const [mainSource, permissionFiles] = await Promise.all([
    fs.readFile(path.join(tauriDir, 'src', 'lib.rs'), 'utf8'),
    fs.readdir(path.join(tauriDir, 'permissions')),
  ]);
  const registered = extractRegisteredAppCommands(mainSource);
  const allowed = (
    await Promise.all(
      permissionFiles
        .filter((name) => name.endsWith('.toml'))
        .map(async (name) => extractAllowedManifestCommands(
          await fs.readFile(path.join(tauriDir, 'permissions', name), 'utf8'),
        )),
    )
  ).flat();

  assertUnique(registered, 'generate_handler command list');
  assertUnique(allowed, 'trusted command ACL union');
  assert.deepEqual(
    [...allowed].sort(),
    [...registered].sort(),
    'every registered app command must be explicitly covered by one trusted webview ACL',
  );

  const manifest = JSON.parse(await fs.readFile(path.join(schemaDir, 'acl-manifests.json'), 'utf8'));
  const generated = Object.values(manifest['__app-acl__'].permissions)
    .flatMap((permission) => permission.commands.allow ?? []);
  assert.deepEqual(
    generated.sort(),
    [...allowed].sort(),
    'generated application ACL is stale. Run cargo check --locked in apps/desktop/src-tauri and commit the regenerated manifest',
  );
});

test('legacy Login Browser control capability and launch commands stay removed', async () => {
  const [capabilities, permissions, trustedPermissionSource] = await Promise.all([
    fs.readdir(path.join(tauriDir, 'capabilities')),
    fs.readdir(path.join(tauriDir, 'permissions')),
    fs.readFile(path.join(tauriDir, 'permissions', 'trusted-app-commands.toml'), 'utf8'),
  ]);

  assert.ok(!capabilities.includes('login-browser-control.json'));
  assert.ok(!permissions.includes('login-browser-control-commands.toml'));
  for (const command of [
    'browser_login_open',
    'browser_login_open_profile',
    'browser_login_control_snapshot',
    'browser_login_recent_activity',
    'browser_login_handoff',
    'browser_login_pause',
    'browser_login_takeover',
    'browser_login_close',
    'browser_login_force_stop',
  ]) {
    assert.doesNotMatch(trustedPermissionSource, new RegExp(`"${command}"`));
  }
});
