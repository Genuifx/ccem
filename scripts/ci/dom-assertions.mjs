import ts from 'typescript';

// Strict assertion failures inspect both operands. Formatting a React-owned
// jsdom node can walk a large cyclic graph. Compare identity as a boolean.
const comparisons = new Set(['equal', 'strictEqual', 'notEqual', 'notStrictEqual']);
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

export function comparesDomNodes(node, file) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
      || !comparisons.has(node.expression.name.text) || node.arguments.length < 2) return false;
  const [left, right] = node.arguments;
  const target = node.expression.expression.getText(file);
  return (target === 'assert' || target === 'assert.strict') && (domReference(left) || domReference(right));
}
