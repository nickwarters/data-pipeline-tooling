// src/services/section-access.js
// @ts-check
/**
 * Role-based access control for Case Review sections.
 *
 * Each SectionPlugin owns its own `evaluateAccess` logic. This module resolves
 * the viewer's effective roles from SharePoint context, provides summary
 * section resolution, and dispatches access evaluation across section plugins.
 */

import {
  conversationSideOf,
  isFrozen,
  isReportable,
  reachedReportable,
  remediationAudience,
  remediationTabIsLive,
} from '../evaluators/case-lifecycle.js';

export {
  conversationSideOf,
  isFrozen,
  isReportable,
  reachedReportable,
  remediationAudience,
  remediationTabIsLive,
};
import { APPEALS_ENABLED } from '../config/features.js';
import {
  getSectionPlugin,
  sectionIds,
  summaryBlockIds,
  showInSummaryDefaultOf,
  sectionConfigFor,
} from '../sections/registry.js';

/** @typedef {import('../app-config.js').Section} Section */

/**
 * Access modes a section can resolve to for a viewer.
 *
 * - `edit`: Section is displayed, interactive controls are enabled.
 * - `read-only`: Section is displayed, inputs are disabled.
 * - `hidden`: Neither the tab nor the section panel is rendered.
 *
 * @typedef {'edit' | 'read-only' | 'hidden'} Mode
 */

/**
 * The roles recognized by the Case Review access control system.
 *
 * - `assignedReviewer`: Current user is the assigned reviewer on the case.
 * - `otherReviewer`: Current user is in the Reviewers group but not assigned.
 * - `reviewerManager`: Current user is the manager of the assigned reviewer.
 * - `responsibleParty`: Current user is the person who carried out the work.
 * - `responsiblePartyManager`: Current user is the manager of the responsible party.
 * - `caseTypeOwner`: Current user is an owner of this case type.
 * - `journeyOwner`: Current user is the owner of the end-to-end journey.
 * - `controls`: Current user is in the Controls group (QA/compliance).
 * - `none`: Current user holds none of the recognized roles for this case.
 *
 * @typedef {'assignedReviewer' | 'otherReviewer' | 'reviewerManager' | 'responsibleParty' | 'responsiblePartyManager' | 'caseTypeOwner' | 'journeyOwner' | 'controls' | 'none'} Role
 */

/**
 * The exhaustive list of Role values. Used by contract tests to ensure
 * access policies handle every role.
 *
 * @type {readonly Role[]}
 */
export const ROLES = Object.freeze([
  'assignedReviewer',
  'otherReviewer',
  'reviewerManager',
  'responsibleParty',
  'responsiblePartyManager',
  'caseTypeOwner',
  'journeyOwner',
  'controls',
  'none',
]);

/**
 * The Sections that exist on the Case Review page, in canonical order.
 *
 * A function rather than a module-scope constant: the list is derived from the
 * plugin manifest, and a constant would have to be computed while the modules
 * that make up that manifest were still being evaluated.
 *
 * @returns {string[]}
 */
export { sectionIds };

export { summaryBlockIds };

/**
 * Given a viewer's permissions context, compute the list of roles they hold on
 * this Case.
 *
 * @param {import('../sharepoint-client.js').CaseRow} caseRow
 * @param {string} userId
 * @param {import('./permissions.js').Capabilities} capabilities
 * @returns {Role[]}
 */
export function resolveRoles(caseRow, userId, capabilities) {
  /** @type {Role[]} */
  const roles = [];
  if (caseRow.assignedReviewer === userId) {
    roles.push('assignedReviewer');
  } else if (capabilities?.isReviewer) {
    roles.push('otherReviewer');
  }
  if (caseRow.assignedReviewerManager === userId) {
    roles.push('reviewerManager');
  }
  if (caseRow.responsibleParty === userId) {
    roles.push('responsibleParty');
  }
  if (caseRow.responsiblePartyManager === userId) {
    roles.push('responsiblePartyManager');
  }
  if (capabilities?.ownedCaseTypes?.includes(caseRow.caseType)) {
    roles.push('caseTypeOwner');
  }
  if (capabilities?.ownedJourneyCaseTypes?.includes(caseRow.caseType)) {
    roles.push('journeyOwner');
  }
  if (capabilities?.isControls) {
    roles.push('controls');
  }

  if (roles.length === 0) roles.push('none');
  return roles;
}

/**
 * Summary sections whose visibility is gated on the Summary section's access mode
 * rather than their own section's access mode.
 */
export const READ_THROUGH_SUMMARY = Object.freeze(
  /** @type {const} */ (['details'])
);

/**
 * Whether a Section should be rendered in the Summary view for the given viewer.
 *
 * @param {string} section
 * @param {import('../sharepoint-client.js').CaseTypeConfig} [caseTypeConfig]
 * @param {Role[]} [roles]
 * @returns {boolean}
 */
export function showInSummary(section, caseTypeConfig, roles = []) {
  const sections = caseTypeConfig?.sections;
  if (sections && !(section in sections)) return false;
  const explicit = sectionConfigFor(caseTypeConfig, section)?.showInSummary;
  if (Array.isArray(explicit)) return roles.some((r) => explicit.includes(r));
  if (explicit !== undefined) return explicit;
  return showInSummaryDefaultOf(section);
}

/**
 * Filter the Summary block sections by current section access and visibility configuration.
 *
 * @param {Record<string, Mode>} access
 * @param {import('../sharepoint-client.js').CaseTypeConfig} caseTypeConfig
 * @param {Role[]} [roles]
 * @returns {string[]}
 */
export function summarySectionsFor(access, caseTypeConfig, roles = []) {
  return summaryBlockIds().filter((section) => {
    const gate = READ_THROUGH_SUMMARY.includes(/** @type {any} */ (section))
      ? 'summary'
      : section;
    return (
      access[gate] !== 'hidden' && showInSummary(section, caseTypeConfig, roles)
    );
  });
}

/**
 * Resolve the effective access mode for a section given the viewer's roles.
 *
 * @param {string} section
 * @param {Role[]} roles
 * @param {import('../sharepoint-client.js').CaseRow} caseRow
 * @param {import('../sharepoint-client.js').CaseTypeConfig} [caseTypeConfig]
 * @param {import('../sharepoint-client.js').QuestionDefinition[]} [catalogue]
 * @param {import('./permissions.js').Capabilities} [capabilities]
 * @returns {Mode}
 */
export function evaluateAccess(
  section,
  roles,
  caseRow,
  caseTypeConfig = /** @type {any} */ ({}),
  catalogue = [],
  capabilities = /** @type {any} */ ({})
) {
  // Appeals are switched off in this build, so neither Appeal tab is offered to
  // any role on any Case. This sits ahead of the plugin rather than inside the
  // two plugins' own rules, so each keeps stating the access policy it will
  // resume when the switch is deleted. Amend Outcome is untouched: Controls
  // amends a reportable Outcome whether or not an Appeal prompted it.
  //
  // The two ids are tested one per line rather than joined with `||` on
  // purpose. The "Section id union is stated in exactly one place" guard reads
  // this file as text, looking for a quoted Section id followed by a pipe —
  // how a hand-written union would start. Keeping the ids apart keeps that
  // proxy honest rather than teaching it an exception.
  if (!APPEALS_ENABLED) {
    if (section === 'appealRequest') return 'hidden';
    if (section === 'appealReview') return 'hidden';
  }
  if (caseTypeConfig?.sections && !(section in caseTypeConfig.sections)) {
    return 'hidden';
  }
  const plugin = getSectionPlugin(section);
  if (plugin) {
    return plugin.evaluateAccess({
      caseRow,
      roles,
      capabilities,
      sectionConfig: sectionConfigFor(caseTypeConfig, section),
      catalogue,
      config: caseTypeConfig,
    });
  }
  return 'hidden';
}

/**
 * The viewer's resolved mode for every registered Section, keyed by id.
 *
 * Asks `evaluateAccess` for each one rather than the plugins directly, so the
 * rules that sit ahead of a plugin's own (what the Case Type leaves out, what
 * is switched off) hold on the page that renders this map.
 *
 * @param {{
 *   caseRow: import('../sharepoint-client.js').CaseRow,
 *   roles: Role[],
 *   capabilities?: import('./permissions.js').Capabilities,
 *   config?: import('../sharepoint-client.js').CaseTypeConfig,
 *   catalogue?: import('../sharepoint-client.js').QuestionDefinition[],
 * }} input
 * @returns {Record<string, Mode>}
 */
export function evaluateSectionsAccess({
  caseRow,
  roles,
  capabilities,
  config,
  catalogue,
}) {
  return Object.fromEntries(
    sectionIds().map((section) => [
      section,
      evaluateAccess(section, roles, caseRow, config, catalogue, capabilities),
    ])
  );
}
