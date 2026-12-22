// @ts-check
/**
 * Editable in-memory representation of a Question Definition's `showWhen`.
 *
 * The on-disk schema (see applicability-evaluator.js) is JSON: leaves shaped
 * like `{qId: {equals|in|answered:...}}`, with optional `$and`/`$or` groups
 * and an implicit AND across a node's keys, combinators included. This module
 * lifts that into a uniform `{type: 'group'|'leaf'}` tree that the editor UI
 * can mutate directly, then serialises back to the canonical JSON shape.
 *
 * The shorthand is preserved on serialise: an AND group whose children are
 * all leaves with distinct qIds collapses to a flat object. A combinator
 * authored beside other keys is serialised as the equivalent explicit `$and`.
 */

/**
 * @typedef {{ type: 'leaf', qId: string, op: 'equals'|'in'|'answered', value: any }} LeafNode
 * @typedef {{ type: 'group', op: 'and'|'or', children: TreeNode[] }} GroupNode
 * @typedef {LeafNode | GroupNode} TreeNode
 */

/**
 * @param {Record<string, unknown>|undefined|null} cond
 * @returns {GroupNode}
 */
export function parseShowWhen(cond) {
  if (!cond) return { type: 'group', op: 'and', children: [] };
  const node = parseNode(cond);
  // Top-level must always be a group so the UI has somewhere to add to.
  if (node.type === 'leaf')
    return { type: 'group', op: 'and', children: [node] };
  return node;
}

/**
 * @param {Record<string, unknown>} cond
 * @returns {TreeNode}
 */
export function parseNode(cond) {
  const parts = Object.entries(cond || {}).map(([key, value]) =>
    key === '$and' || key === '$or'
      ? groupFromCombinator(key, /** @type {any} */ (value))
      : leafFromOp(key, /** @type {any} */ (value))
  );
  // A combinator on its own is that group. Anything else is the implicit AND
  // the evaluator applies across a node's keys.
  if (parts.length === 1 && parts[0].type === 'group') return parts[0];
  return { type: 'group', op: 'and', children: parts };
}

/**
 * @param {'$and'|'$or'} key
 * @param {Record<string, unknown>[]} conditions
 * @returns {GroupNode}
 */
function groupFromCombinator(key, conditions) {
  return {
    type: 'group',
    op: key === '$and' ? 'and' : 'or',
    children: conditions.map(parseNode),
  };
}

/**
 * @param {string} qId
 * @param {Record<string, unknown>|null|undefined} op
 * @returns {LeafNode}
 */
export function leafFromOp(qId, op) {
  if (op && 'answered' in op)
    return { type: 'leaf', qId, op: 'answered', value: true };
  if (op && 'in' in op) return { type: 'leaf', qId, op: 'in', value: op['in'] };
  return { type: 'leaf', qId, op: 'equals', value: op?.['equals'] ?? '' };
}

/**
 * @param {LeafNode} leaf
 * @returns {Record<string, unknown>}
 */
export function leafToOp(leaf) {
  if (leaf.op === 'answered') return { answered: true };
  if (leaf.op === 'in') {
    const arr = Array.isArray(leaf.value)
      ? leaf.value
      : String(leaf.value || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
    return { in: arr };
  }
  return { equals: leaf.value ?? '' };
}

/**
 * @param {TreeNode|null|undefined} node
 * @returns {Record<string, unknown>|null}
 */
export function serializeTree(node) {
  if (!node) return null;
  if (node.type === 'leaf') return { [node.qId]: leafToOp(node) };
  const kids = node.children
    .map(serializeTree)
    .filter(/** @returns {x is Record<string, unknown>} */ (x) => x !== null);
  if (kids.length === 0) return null;
  if (kids.length === 1) return kids[0];
  if (node.op === 'and') {
    const allLeaves = node.children.every((c) => c.type === 'leaf');
    const ids = /** @type {LeafNode[]} */ (
      /** @type {unknown} */ (node.children)
    ).map((c) => c.qId);
    if (allLeaves && new Set(ids).size === ids.length) {
      return Object.fromEntries(kids.map((k) => Object.entries(k)[0]));
    }
    return { $and: kids };
  }
  return { $or: kids };
}

/**
 * @param {TreeNode} n
 * @returns {number}
 */
export function countLeaves(n) {
  if (n.type === 'leaf') return 1;
  return n.children.reduce((s, c) => s + countLeaves(c), 0);
}

/**
 * Depth of the *group* nesting (a leaf is depth 0; a group of leaves is 1).
 *
 * @param {TreeNode} n
 * @returns {number}
 */
export function treeDepth(n) {
  if (n.type === 'leaf') return 0;
  if (n.children.length === 0) return 0;
  return 1 + Math.max(...n.children.map(treeDepth));
}
