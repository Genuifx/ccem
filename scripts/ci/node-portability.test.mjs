import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { comparesDomNodes } from './dom-assertions.mjs';

const root = path.resolve(import.meta.dirname, '../..');

// A path is not an ESM specifier on Windows, and URL.pathname neither decodes
// spaces nor strips the extra slash before a drive letter. Check actual import
// bindings so ordinary URL parsing, strings and comments remain valid.
function scriptErrors(files) {
  const program = ts.createProgram(files, {
    allowJs: true, noLib: true, noResolve: true, types: [],
  });
  const checker = program.getTypeChecker();
  const errors = [];

  function initializer(node) {
    if (ts.isIdentifier(node)) {
      const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration)) return declaration.initializer ?? node;
    }
    return node;
  }

  function createsPath(node) {
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    const binding = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
    const imported = checker.getSymbolAtLocation(binding)?.declarations?.[0];
    const source = imported && ts.findAncestor(imported, ts.isImportDeclaration);
    if (!source) return false;
    const name = ts.isImportSpecifier(imported)
      ? (imported.propertyName ?? imported.name).text : callee.name?.text;
    const module = source.moduleSpecifier.text.replace(/^node:/u, '');
    return (module === 'path' && ['join', 'resolve'].includes(name))
      || (module === 'url' && name === 'fileURLToPath');
  }

  for (const file of program.getSourceFiles()) {
    function report(node, message) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      errors.push(`${path.relative(root, file.fileName)}:${line + 1} ${message}`);
    }
    function visit(node) {
      // The fresh Node job has no Tauri build output. Cargo runs separately
      // after the desktop and sidecar builds, including on release runners.
      if (ts.isCallExpression(node) && /[/\\]apps[/\\]desktop[/\\]test[/\\]/u.test(file.fileName)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.text;
        const [bin, args] = node.arguments;
        if (['spawn', 'spawnSync', 'execFile', 'execFileSync'].includes(name)
          && bin && ts.isStringLiteralLike(bin) && /^cargo(?:\.exe)?$/iu.test(bin.text)
          && args && ts.isArrayLiteralExpression(args)
          && args.elements.some(arg => ts.isStringLiteralLike(arg) && arg.text === 'test')) {
          report(node, 'Run cargo test in the Rust job after the desktop build.');
        }
      }
      if (comparesDomNodes(node, file, initializer)) {
        report(node, 'Use assert.ok(actual === expected) to avoid formatting a DOM tree on failure.');
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
        && node.arguments.length && createsPath(initializer(node.arguments[0]))) {
        report(node, 'Convert filesystem paths with pathToFileURL() before import().');
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'pathname') {
        const url = initializer(node.expression);
        if (ts.isNewExpression(url) && url.expression.getText(file) === 'URL'
          && url.arguments?.some((arg) => arg.getText(file) === 'import.meta.url')) {
          report(node, 'Use fileURLToPath() for module-relative file URLs.');
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return errors;
}

test('Node scripts use portable ESM paths and tests avoid whole DOM diffs', () => {
  const files = execFileSync('git', [
    'ls-files', '-z', '--', '*.mjs', '*.cjs', 'scripts/*.js', 'server/*.js', 'apps/*/scripts/*.js',
    ':(exclude)apps/desktop/src-tauri/resources/native-runtime-helper.mjs',
    ':(exclude)apps/desktop/src-tauri/resources/dsh-history/lib/**',
  ], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).map((file) => path.join(root, file));
  assert.ok(files.length, 'no Node scripts found');
  const errors = scriptErrors(files);
  assert.equal(errors.length, 0, errors.join('\n'));
});

test('DOM lint rejects direct node comparisons but permits identity checks and scalar diffs', () => {
  const file = ts.createSourceFile('fixture.test.mjs', [
    'assert.equal(node.querySelector("a"), null);',
    'assert.notStrictEqual(other, document.activeElement);',
    'assert.ok(node.querySelector("a") === null);',
    'assert.equal(el.closest("button")?.title, "OK");',
    'assert.equal(response.status, 200);',
  ].join('\n'), ts.ScriptTarget.Latest, true);
  assert.deepEqual(file.statements.map(s => comparesDomNodes(s.expression, file)), [true, true, false, false, false]);
  const checks = 'assert.equal(query("b"), null); assert.strictEqual(button("OK"), undefined); assert.ok(!button("OK"));';
  for (const [name, source, banned] of [
    ['screen-dom.test.mjs', checks, true],
    ['fixture.test.mjs', 'import { JSDOM } from "jsdom"; ' + checks, true],
    ['scalar.test.mjs', checks, false],
  ]) {
    const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
    const results = ast.statements.filter(ts.isExpressionStatement).map(s => comparesDomNodes(s.expression, ast));
    assert.deepEqual(results, [banned, banned, false]);
  }
});

test('DOM lint follows a saved selector and a finder across rerenders', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ccem-dom-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample-dom.test.mjs');
  await writeFile(file, [
    'const before = lookup("input");',
    'const node = document.querySelector(".item");',
    'assert.equal(lookup("input"), before);',
    'assert.equal(after, node);',
    'assert.ok(lookup("input") === before);',
    'assert.equal(node.title, "new");',
    'const values = harness.counts();',
    'assert.deepEqual(harness.counts(), values);',
    'assert.equal(lookup("button"), before);',
  ].join('\n'));
  assert.deepEqual(scriptErrors([file]).map(error => error.match(/:(\d+) Use/)[1]), ['3', '4']);
});

test('path lint separates filesystem values from web and module URLs', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'node-paths-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'fixture.mjs');
  await writeFile(file, `
    import { join as buildPath } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const bundle = buildPath(import.meta.dirname, 'dist', 'module.mjs');
    await import(bundle);
    await import(pathToFileURL(bundle).href);
    new URL('./source.ts', import.meta.url).pathname;
    new URL('https://example.org').pathname;
    // import(bundle)
  `);
  const errors = scriptErrors([file]);
  assert.equal(errors.length, 2, errors.join('\n'));
  assert.match(errors[0], /:5 .*pathToFileURL/u);
  assert.match(errors[1], /:7 .*fileURLToPath/u);
});
