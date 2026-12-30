// @ts-check

/**
 * The Case-scoped declared options: what a Case Type may choose about behaviour
 * the framework owns rather than any one Section. A Case Type sets each as a
 * top-level key on its module.
 */

import { oneOf, resolveOptions } from '../lib/config-options.js';

/** Every declaration here needs a fallback: a reader is promised a value. */
export const CASE_TYPE_OPTIONS = {
  // Who names the Responsible Party. `creation` means the Case arrives with one
  // and the app never changes it.
  responsiblePartySetBy: oneOf(['reviewer', 'creation'], 'reviewer'),
};

/**
 * One Case option as a Case Type has it, with the fallback applied.
 *
 * @template {keyof typeof CASE_TYPE_OPTIONS} K
 * @param {object | undefined} config A Case Type's config.
 * @param {K} key
 * @returns {NonNullable<import('../lib/config-options.js').SuppliedOptions<typeof CASE_TYPE_OPTIONS>[K]>}
 */
export function caseTypeOption(config, key) {
  return resolveOptions(CASE_TYPE_OPTIONS, config)[key];
}
