// src/sections/summary/summary-plugin.js
// @ts-check
import { h } from '../../lib/html.js';
import { CASE_STATUS } from '../../lib/case-statuses.js';
import {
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
import { sectionOptionsFor, sendHoldReasons } from '../registry.js';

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

  evaluateAccess({ caseRow, roles }) {
    const reviewerSide = [
      'assignedReviewer',
      'otherReviewer',
      'reviewerManager',
      'caseTypeOwner',
      'controls',
      'journeyOwner',
    ];
    if (roles.some((role) => reviewerSide.includes(role))) {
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
        showOutcome: isForViewer(
          sectionOptionsFor(config, 'summary').outcomeFor,
          roles
        ),
      })
    );
    const completion = completionControlView({
      control,
      pending: route?.completionPending ?? false,
      onComplete: actions?.onComplete,
    });
    return completion ? [summary, completion] : [summary];
  },
});
