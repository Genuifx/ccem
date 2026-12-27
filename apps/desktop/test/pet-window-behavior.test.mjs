import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the desktop pet joins Spaces without conflicting AppKit window roles', {
  skip: process.platform !== 'darwin' && 'uses macOS AppKit',
}, () => {
  // Run the same Swift function linked into the panel. This checks the
  // AppKit options without creating or moving any visible windows.
  const policy = new URL('../src-tauri/native/pet/WindowBehavior.swift', import.meta.url);
  const observed = execFileSync('xcrun', ['swift', '-swift-version', '5', '-'], {
    timeout: 60_000, encoding: 'utf8',
    input: readFileSync(policy, 'utf8') + `
      let actual = petWindowBehavior()
      var required: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
      if #available(macOS 13.0, *) { required.insert(.canJoinAllApplications) }
      let incompatible: NSWindow.CollectionBehavior = [.moveToActiveSpace, .managed, .transient,
          .participatesInCycle, .fullScreenPrimary, .fullScreenNone]
      print(actual.isSuperset(of: required))
      print(actual.isDisjoint(with: incompatible))
    `,
  }).trim().split(/\s+/);
  assert.equal(observed[0], 'true', 'pet must join all Spaces and stay out of window cycling');
  assert.equal(observed[1], 'true', 'pet panel retained an incompatible AppKit flag');
});
