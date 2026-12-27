import ts from 'typescript';

// Strict assertion failures inspect both operands. Formatting a React-owned
// jsdom node can walk a large cyclic graph. Compare identity as a boolean.
const comparisons = new Set(['equal', 'strictEqual', 'notEqual', 'notStrictEqual',
  'deepEqual', 'deepStrictEqual', 'notDeepEqual', 'notDeepStrictEqual']);
const selectors = new Set(['querySelector', 'getElementById', 'closest', 'getRootNode']);
const references = new Set([
  'activeElement', 'parentElement', 'parentNode', 'firstChild', 'lastChild',
  'firstElementChild', 'lastElementChild', 'nextElementSibling', 'previousElementSibling',
]);

function domReference(node) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    return selectors.has(node.expression.name.text);
  }
  return ts.isPropertyAccessExpression(node) && references.has(node.name.text);
}

function missing(node) {
  return node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined');
}

export function comparesDomNodes(node, file, initializer = value => value) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
      || !comparisons.has(node.expression.name.text) || node.arguments.length < 2) return false;
  const [left, right] = node.arguments;
  const target = node.expression.expression.getText(file);
  if (target !== 'assert' && target !== 'assert.strict') return false;
  const a = initializer(left);
  const b = initializer(right);
  if (domReference(a) || domReference(b)) return true;
  // A failed absence or identity check can expose an entire tree even
  // behind an imported component finder such as const draft = findInput().
  const domTest = /-dom\.test\.[cm]?js$/.test(file.fileName) || file.statements.some(s =>
    ts.isImportDeclaration(s) && s.moduleSpecifier.text === 'jsdom');
  if (!domTest) return false;
  if (missing(left) || missing(right)) return true;
  // Bare finder calls such as query('input') and panel() are common in
  // these fixtures. Keep method calls like harness.counts() comparable
  // by value, including their useful assertion diffs.
  return ((ts.isCallExpression(a) && ts.isIdentifier(a.expression)) || ts.isElementAccessExpression(a))
    && a.kind === b.kind && a.getText(file) === b.getText(file);
}
