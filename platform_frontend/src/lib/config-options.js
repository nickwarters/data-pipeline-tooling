// @ts-check

/**
 * Declared options: a setting stated once, as data, by the code that owns the
 * behaviour it selects. The declaration says which values are allowed, so the
 * verify gate can check a supplied value and the reader can resolve it without
 * either restating the rule.
 */

/**
 * @template [V=string]
 * @typedef {{ kind: 'oneOf', values: readonly V[], fallback?: V }} OneOfOption
 */

/**
 * @template [V=string]
 * @typedef {{ kind: 'subsetOf', values: readonly V[], fallback?: readonly V[] }} SubsetOfOption
 */

/** @typedef {OneOfOption<any> | SubsetOfOption<any>} Option */

/**
 * The values a set of declarations allows, as the type of what may be supplied
 * for them.
 *
 * @template T
 * @typedef {{
 *   -readonly [K in keyof T]?: T[K] extends SubsetOfOption<infer V> ? V[] :
 *     T[K] extends OneOfOption<infer V> ? V : never
 * }} SuppliedOptions
 */

/**
 * One value from a closed list.
 *
 * @template {string} V
 * @param {readonly V[]} values
 * @param {NoInfer<V>} [fallback]
 * @returns {OneOfOption<V>}
 */
export function oneOf(values, fallback) {
  return { kind: 'oneOf', values, fallback };
}

/**
 * A list, each member drawn from a closed list.
 *
 * @template {string} V
 * @param {readonly V[]} values
 * @param {readonly NoInfer<V>[]} [fallback]
 * @returns {SubsetOfOption<V>}
 */
export function subsetOf(values, fallback) {
  return { kind: 'subsetOf', values, fallback };
}

/** @param {readonly unknown[]} values */
const quoted = (values) =>
  values.map((value) => JSON.stringify(value)).join(', ');

/**
 * Why a supplied value is not allowed, or `null` when it is.
 *
 * @param {Option} option
 * @param {unknown} value
 * @returns {string | null}
 */
export function checkOption(option, value) {
  const allowed = quoted(option.values);
  if (option.kind === 'oneOf') {
    return option.values.includes(value)
      ? null
      : `must be one of ${allowed}, not ${JSON.stringify(value)}`;
  }
  if (!Array.isArray(value)) return `must be a list drawn from ${allowed}`;
  const unknown = value.filter((member) => !option.values.includes(member));
  return unknown.length === 0
    ? null
    : `does not allow ${quoted(unknown)} — allowed: ${allowed}`;
}

/**
 * The value of every declared option, given what was supplied. A key nothing
 * declares is not passed through.
 *
 * @param {Readonly<Record<string, Option>>} declarations
 * @param {object | undefined} supplied
 * @returns {Record<string, any>}
 */
export function resolveOptions(declarations, supplied) {
  const given = /** @type {Record<string, unknown>} */ (supplied ?? {});
  return Object.fromEntries(
    Object.entries(declarations).map(([key, option]) => [
      key,
      given[key] === undefined ? option.fallback : given[key],
    ])
  );
}
