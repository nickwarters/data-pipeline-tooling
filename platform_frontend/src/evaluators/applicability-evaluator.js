// @ts-check
/** @typedef {import('../sharepoint-client.js').QuestionDefinition} QuestionDefinition */
/** @typedef {import('../sharepoint-client.js').Answer} Answer */

/**
 * Evaluates which questions are applicable given current answers.
 *
 * @param {QuestionDefinition[]} catalogue
 * @param {Record<string, Answer>} answers
 * @returns {Set<string>}
 */
export function evaluate(catalogue, answers) {
  const applicable = new Set();
  for (const q of catalogue) {
    if (!q.showWhen || evalCondition(q.showWhen, answers)) {
      applicable.add(q.id);
    }
  }
  return applicable;
}

/**
 * Returns true if every applicable question has an Answer value.
 * Multi-choice answers count as unanswered when the array is empty.
 *
 * @param {QuestionDefinition[]} catalogue
 * @param {Record<string, Answer>} answers
 * @returns {boolean}
 */
export function allApplicableAnswered(catalogue, answers) {
  const applicable = evaluate(catalogue, answers);
  for (const id of applicable) {
    const v = answers[id]?.value;
    if (Array.isArray(v) ? v.length === 0 : !v) return false;
  }
  return true;
}

/**
 * Returns true if the catalogue's showWhen graph contains a cycle.
 *
 * @param {QuestionDefinition[]} catalogue
 * @returns {boolean}
 */
export function detectCycles(catalogue) {
  const ids = new Set(catalogue.map((q) => q.id));
  /** @type {Map<string, Set<string>>} */
  const deps = new Map();
  for (const q of catalogue) {
    deps.set(q.id, showWhenReferences(q.showWhen));
  }

  const WHITE = 0,
    GRAY = 1,
    BLACK = 2;
  /** @type {Map<string, number>} */
  const color = new Map();
  for (const id of ids) color.set(id, WHITE);

  /** @param {string} id @returns {boolean} */
  function dfs(id) {
    color.set(id, GRAY);
    for (const dep of deps.get(id) ?? []) {
      if (!ids.has(dep)) continue;
      const c = color.get(dep);
      if (c === GRAY) return true;
      if (c === WHITE && dfs(dep)) return true;
    }
    color.set(id, BLACK);
    return false;
  }

  for (const id of ids) {
    if (color.get(id) === WHITE && dfs(id)) return true;
  }
  return false;
}

/**
 * Evaluate one `showWhen` condition against a map of values.
 *
 * Every key of a node must hold: a question id, `$and` and `$or` alike are
 * ANDed with whatever sits beside them, in any order. Only the elements inside
 * an `$or` array are alternatives.
 *
 * The map is typed to the one property a condition can read — a value — rather
 * than to `Answer`, because Issue Capture Field visibility is evaluated over
 * the same vocabulary against a Case's captured values. One operator set, two
 * kinds of thing to look at.
 *
 * @param {Record<string, unknown>} cond
 * @param {Record<string, { value: string | string[] }>} answers
 * @returns {boolean}
 */
export function evalCondition(cond, answers) {
  return Object.entries(cond).every(([key, value]) => {
    if (key === '$and') {
      return /** @type {Record<string, unknown>[]} */ (value).every((c) =>
        evalCondition(c, answers)
      );
    }
    if (key === '$or') {
      return /** @type {Record<string, unknown>[]} */ (value).some((c) =>
        evalCondition(c, answers)
      );
    }
    return evalOp(/** @type {Record<string, unknown>} */ (value), answers[key]);
  });
}

/**
 * @param {Record<string, unknown>} op
 * @param {{ value: string | string[] } | undefined} answer
 * @returns {boolean}
 */
function evalOp(op, answer) {
  const value = answer?.value ?? '';
  if ('in' in op) {
    const list = /** @type {string[]} */ (op['in']);
    if (Array.isArray(value)) return value.some((v) => list.includes(v));
    return list.includes(value);
  }
  if ('equals' in op) return value === op['equals'];
  if ('answered' in op && op['answered'] === true) {
    if (Array.isArray(value)) return value.length > 0;
    return value !== '';
  }
  return false;
}

/**
 * Every Question Definition id a showWhen condition references.
 *
 * Walks every key of every node, as `evalCondition` does, so no reference is
 * missed whatever shape a condition is authored in — which is what asking "does
 * every reference resolve?" needs.
 *
 * @param {Record<string, unknown>|undefined} cond
 * @returns {Set<string>}
 */
export function showWhenReferences(cond) {
  /** @type {Set<string>} */
  const refs = new Set();
  collect(cond, refs);
  return refs;
}

/**
 * @param {Record<string, unknown>|undefined} cond
 * @param {Set<string>} into
 */
function collect(cond, into) {
  if (!cond) return;
  for (const [key, value] of Object.entries(cond)) {
    if (key === '$and' || key === '$or') {
      for (const child of /** @type {Record<string, unknown>[]} */ (value)) {
        collect(child, into);
      }
    } else {
      into.add(key);
    }
  }
}
