#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const source = resolve(import.meta.dirname, '../apps/desktop/src');

// LocaleProvider splits the first dot and interpolates {word} tokens.
export function messages(text, filename) {
  JSON.parse(text); // Reject incomplete JSON, trailing commas and comments.
  const tree = ts.parseJsonText(filename, text);
  const messages = new Map();
  function entries(node) {
    if (!ts.isObjectLiteralExpression(node)) throw new Error(`${filename}: expected an object`);
    const keys = new Set();
    return node.properties.map(({ name, initializer }) => {
      if (keys.has(name.text)) throw new Error(`${filename}: duplicate key "${name.text}"`);
      keys.add(name.text);
      return [name.text, initializer];
    });
  }
  for (const [namespace, group] of entries(tree.statements[0].expression)) {
    if (!namespace || namespace.includes('.')) throw new Error(`${filename}: invalid namespace "${namespace}"`);
    for (const [name, value] of entries(group)) {
      const key = `${namespace}.${name}`;
      if (!name || !ts.isStringLiteral(value) || !value.text.trim()) throw new Error(`${filename}: empty or invalid ${key}`);
      const params = new Set([...value.text.matchAll(/\{(\w+)\}/g)].map(m => m[1]));
      messages.set(key, [...params].sort());
    }
  }
  if (!messages.size) throw new Error(`${filename}: no translations`);
  return messages;
}

export function compareLocales(zh, en) {
  const errors = [];
  for (const key of new Set([...zh.keys(), ...en.keys()])) {
    if (!zh.has(key) || !en.has(key)) errors.push(`${key}: missing in ${zh.has(key) ? 'en' : 'zh'}.json`);
    else if (zh.get(key).join() !== en.get(key).join()) {
      errors.push(`${key}: placeholders differ, zh [${zh.get(key)}], en [${en.get(key)}]`);
    }
  }
  return errors;
}

export function checkTranslations(filename, text, locale) {
  const file = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
  const errors = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
      const [key, args] = node.arguments;
      if (key && ts.isStringLiteralLike(key)) {
        const at = `${filename}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        const expected = locale.get(key.text);
        const parent = node.parent;
        // Some callers deliberately retrieve a template, then use .replace(),
        // formatMessage(), or choose between templates before interpolating.
        const template = (ts.isPropertyAccessExpression(parent) && ['replace', 'replaceAll'].includes(parent.name.text))
          || ts.isConditionalExpression(parent)
          || (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)
            && ['formatMessage', 'interpolate'].includes(parent.expression.text));
        if (!expected) errors.push(`${at}: missing translation "${key.text}"`);
        else if (!args && expected.length && !template) errors.push(`${at}: ${key.text} needs [${expected}]`);
        else if (args && ts.isObjectLiteralExpression(args) && args.properties.every(p => p.name && !ts.isComputedPropertyName(p.name))) {
          const actual = args.properties.map(p => p.name.text).sort();
          if (actual.join() !== expected.join()) errors.push(`${at}: ${key.text} needs [${expected}], got [${actual}]`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const load = file => messages(readFileSync(join(source, 'locales', file), 'utf8'), file);
  const zh = load('zh.json');
  const errors = compareLocales(zh, load('en.json'));
  for (const file of readdirSync(source, { recursive: true })) {
    if (/\.tsx?$/.test(file)) errors.push(...checkTranslations(file, readFileSync(join(source, file), 'utf8'), zh));
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else console.log(`Verified ${zh.size} translations and literal calls`);
}
