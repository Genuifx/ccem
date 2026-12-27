// The historical harness may load different API versions. Keep that setup,
// but execute the exact current test declaration against both production trees.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Historical comparisons require a GitHub-hosted runner');
}
const [path, original, title] = process.argv.slice(2);

function load(file) {
  const source = readFileSync(file, 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const matches = [];
  function visit(node) {
    if (ts.isCallExpression(node) && /^(?:it|test)$/.test(node.expression.getText(tree))) {
      const arg = node.arguments[0];
      if (arg && (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg))) {
        const name = ts.isTemplateExpression(arg) ? arg.getText(tree).slice(1, -1) : arg.text;
        if (name === title) matches.push([node.getStart(tree), node.getEnd()]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return { source, matches };
}

const current = load(path);
const historical = load(original);
// A generated or repeated name has no unique AST node. In that case use
// the complete current file. Decide before executing either side.
if (current.matches.length === 1 && historical.matches.length === 1) {
  const [first, last] = historical.matches[0];
  const call = current.source.slice(...current.matches[0]);
  process.stdout.write(historical.source.slice(0, first) + call + historical.source.slice(last));
} else {
  process.stdout.write(current.source);
}
