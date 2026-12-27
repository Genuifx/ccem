import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parser } from '@lezer/rust';
import ts from 'typescript';

const desktop = resolve(import.meta.dirname, '../../apps/desktop');
const injected = new Set(['AppHandle', 'State', 'Webview', 'WebviewWindow', 'Window']);

// Compare top-level IPC keys only. Serde controls the contents of nested payloads.
export function commandSignatures(source) {
  const text = node => source.slice(node.from, node.to);
  const signatures = [];
  parser.parse(source).iterate({
    enter(cursor) {
      if (cursor.name !== 'AttributeItem') return;
      const item = cursor.node;
      const attr = item.getChildren('Attribute').map(text).find(a => /^#\s*\[\s*tauri\s*::\s*command\b/.test(a));
      const fn = item.getChild('FunctionItem');
      if (!attr || !fn) return;
      const name = text(fn.getChild('BoundIdentifier'));
      const snakeCase = /rename_all\s*=\s*"snake_case"/.test(attr);
      const keys = new Map();
      for (const param of fn.getChild('ParamList').getChildren('Parameter')) {
        const type = text(param.lastChild).split('<')[0].split('::').at(-1);
        if (injected.has(type)) continue;
        const field = text(param.getChild('BoundIdentifier')).replace(/^(?:r#|_+)/, '');
        const key = snakeCase ? field : field.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
        keys.set(key, type === 'Option');
      }
      signatures.push({ name, keys });
    },
  });
  return signatures;
}

function registeredCommands() {
  const dir = join(desktop, 'src-tauri');
  const acl = JSON.parse(readFileSync(join(dir, 'gen/schemas/acl-manifests.json'), 'utf8'));
  const commands = new Map();
  for (const permission of Object.values(acl['__app-acl__'].permissions)) {
    for (const name of permission.commands.allow) commands.set(name, []);
  }
  const root = join(dir, 'src');
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.rs')) continue;
    const source = readFileSync(join(root, file), 'utf8');
    if (!/tauri\s*::\s*command/.test(source)) continue;
    for (const { name, keys } of commandSignatures(source)) {
      // A command can have different implementations behind #[cfg].
      commands.get(name)?.push(keys);
    }
  }
  for (const [name, variants] of commands) {
    if (!variants.length) throw new Error(`No Rust command signature for ${name}`);
  }
  return commands;
}

export function validateInvocation(commands, name, args) {
  if (name.startsWith('plugin:')) return [];
  if (!commands.has(name)) return [`unregistered command "${name}"`];
  if (!args) return []; // Dynamically constructed argument bag
  const errors = new Set();
  for (const keys of commands.get(name)) {
    for (const key of args) {
      if (!keys.has(key)) errors.add(`${name} has no parameter "${key}"`);
    }
    for (const [key, optional] of keys) {
      if (!optional && !args.has(key)) errors.add(`${name} requires "${key}"`);
    }
  }
  return [...errors];
}

export function checkInvocations(program, commands) {
  const checker = program.getTypeChecker();
  const errors = [];
  let count = 0;
  function isInvoke(callee) {
    const ns = ts.isPropertyAccessExpression(callee) && callee.name.text === 'invoke';
    const binding = ns ? callee.expression : callee;
    if (!ts.isIdentifier(binding)) return false;
    const declaration = checker.getSymbolAtLocation(binding)?.declarations?.[0];
    if (!declaration) return false;
    if (ns) {
      if (!ts.isNamespaceImport(declaration)) return false;
    } else if (!ts.isImportSpecifier(declaration)
        || (declaration.propertyName ?? declaration.name).text !== 'invoke') return false;
    return ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier.text === '@tauri-apps/api/core';
  }
  function visit(node) {
    if (ts.isCallExpression(node) && node.arguments.length && isInvoke(node.expression)) {
      const [command, payload] = node.arguments;
      const type = checker.getTypeAtLocation(command);
      const argsType = payload && checker.getTypeAtLocation(payload).getNonNullableType();
      const args = argsType && (argsType.getStringIndexType() || (argsType.flags & ts.TypeFlags.Any))
        ? null
        : new Set(argsType?.getProperties().map(prop => prop.name));
      for (const variant of type.isUnion() ? type.types : [type]) {
        if (!variant.isStringLiteral()) continue;
        count++;
        for (const message of validateInvocation(commands, variant.value, args)) {
          const file = node.getSourceFile();
          const { line } = file.getLineAndCharacterOfPosition(node.getStart());
          errors.push(`${file.fileName}:${line + 1}: ${message}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const file of program.getRootFileNames()) visit(program.getSourceFile(file));
  return { count, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = ts.getParsedCommandLineOfConfigFile(join(desktop, 'tsconfig.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(d) { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); },
  });
  if (config.errors.length) throw new Error(ts.formatDiagnostics(config.errors, {
    ...ts.sys, getCanonicalFileName: name => name, getNewLine: () => ts.sys.newLine,
  }));
  const program = ts.createProgram(config.fileNames, config.options);
  const { count, errors } = checkInvocations(program, registeredCommands());
  if (!count) throw new Error('No Tauri invoke calls found');
  for (const error of errors) console.error(error);
  console.log(`Checked ${count} Tauri invocations, ${errors.length} errors`);
  if (errors.length) process.exitCode = 1;
}
