// src/sections/summary/summary-plugin.js
// @ts-check
import { h } from '../../lib/html.js';
import { CASE_STATUS } from '../../lib/case-statuses.js';
import {
  conversationOpenBeforeReportable,
  reachedReportable,
  remediationAudience,
} from '../../evaluators/case-lifecycle.js';
import { summaryView } from '../../pages/cora-case-review/summary-view.js';
import { resolveGeneralQuestionsPlacement } from '../../evaluators/general-questions.js';
import {
  completionControl,
  completionControlView,
} from '../../pages/cora-case-review/completion-actions.js';
import { subsetOf } from '../../lib/config-options.js';
import { caseTypeOption } from '../../config/case-type-options.js';
import { isForViewer, ROLES } from '../../services/section-access.js';
import {
  sectionConfigFor,
  sectionOptionsFor,
  sendHoldReasons,
} from '../registry.js';

/** The roles that read the whole Summary at every status. */
const REVIEWER_SIDE = [
  'assignedReviewer',
  'otherReviewer',
  'reviewerManager',
  'caseTypeOwner',
  'controls',
  'journeyOwner',
];

/** @satisfies {import('../contract.js').SectionPlugin} */
export const SummaryPlugin = /** @type {const} */ ({
  id: 'summary',
  tab: true,
  tabOrder: 4,
  summaryBlock: false,
  summaryOrder: 0,
  showInSummaryDefault: true,
  defaultLabels: { tab: 'Summary', heading: 'Summary' },
  options: {
    // Who is shown the Outcome block. Absent means every viewer of the Summary.
    outcomeFor: subsetOf(ROLES),
  },

  evaluateAccess({ caseRow, roles, config }) {
    if (roles.some((role) => REVIEWER_SIDE.includes(role))) {
      return 'read-only';
    }
    const frontline =
      roles.includes('responsibleParty') ||
      roles.includes('responsiblePartyManager');
    if (
      frontline &&
      conversationOpenBeforeReportable(
        caseRow,
        sectionConfigFor(config, 'conversation')
      )
    ) {
      return 'read-only';
    }
    if (roles.includes('responsibleParty') && reachedReportable(caseRow)) {
      return 'read-only';
    }
    if (
      roles.includes('responsiblePartyManager') &&
      caseRow?.status === CASE_STATUS.COMPLETED
    ) {
      return 'read-only';
    }
    return 'hidden';
  },

  view({ snapshot, caseRow, config, route, actions }) {
    const control = completionControl({
      machine: snapshot?.machine,
      caseRow,
      catalogue: snapshot?.catalogue ?? [],
      answers: snapshot?.answers ?? {},
      allAnswered: snapshot?.allAnswered ?? false,
      captureGroups: config?.captureGroups ?? [],
      generalQuestions: config?.generalQuestions ?? [],
      responsiblePartySetAtCreation:
        caseTypeOption(config, 'responsiblePartySetBy') === 'creation',
      sendHold: sendHoldReasons({ caseRow, config })[0],
    });
    const roles = snapshot?.machine?.roles ?? [];
    // Anyone off the reviewing side who has the Summary this early has it only
    // to tell which Case they are being messaged about.
    const detailsOnly =
      Boolean(caseRow) &&
      !roles.some((role) => REVIEWER_SIDE.includes(role)) &&
      conversationOpenBeforeReportable(
        caseRow,
        sectionConfigFor(config, 'conversation')
      );
    const summary = h(
      'div',
      { className: 'cora-summary' },
      summaryView({
        heading: snapshot?.sectionLabels?.summary?.heading ?? 'Summary',
        computeOutcome: config?.computeOutcome,
        answers: snapshot?.answers ?? {},
        allAnswered: snapshot?.allAnswered ?? false,
        caseRow,
        catalogue: snapshot?.catalogue ?? [],
        summarySections: snapshot?.summarySections ?? [],
        captureGroups: config?.captureGroups ?? [],
        detailFields: config?.detailFields ?? [],
        outcomeOptions: config?.outcomeOptions ?? [],
        sectionLabels: snapshot?.sectionLabels,
        generalQuestions: config?.generalQuestions ?? [],
        generalQuestionsPlacement: resolveGeneralQuestionsPlacement(config),
        audience: remediationAudience(roles),
        roles,
        caseTypeConfig: config,
        detailsOnly,
        showOutcome: isForViewer(
          sectionOptionsFor(config, 'summary').outcomeFor,
          roles
        ),
      })
    );
    const completion = detailsOnly
      ? null
      : completionControlView({
          control,
          pending: route?.completionPending ?? false,
          onComplete: actions?.onComplete,
        });
    return completion ? [summary, completion] : [summary];
  },
});
