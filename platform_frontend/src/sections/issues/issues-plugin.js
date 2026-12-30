// src/sections/issues/issues-plugin.js
// @ts-check
import { RemediationSection } from '../../pages/cora-case-review/remediation-view.js';
import { isFrozen } from '../../evaluators/case-lifecycle.js';
import {
  remediationActionToggled,
  remediationFreeFormEdited,
  remediationRequiredSet,
} from '../../pages/cora-case-review/answer-actions.js';
import { issuesSummaryView } from '../../pages/cora-case-review/issues-summary-view.js';
import { subsetOf } from '../../lib/config-options.js';
import { caseTypeOption } from '../../config/case-type-options.js';
import { isForViewer, ROLES } from '../../services/section-access.js';

/** @satisfies {import('../contract.js').SectionPlugin} */
export const IssuesPlugin = /** @type {const} */ ({
  id: 'issues',
  tab: true,
  tabOrder: 3,
  summaryBlock: true,
  summaryOrder: 3,
  showInSummaryDefault: true,
  defaultLabels: { tab: 'Issues', heading: 'Issues' },
  options: {
    // Who is shown the Answer given to each failed question in the Summary.
    // Absent means every viewer of that block.
    answersFor: subsetOf(ROLES),
  },

  evaluateAccess({ caseRow, roles }) {
    if (roles.includes('assignedReviewer')) {
      return caseRow?.status && isFrozen(caseRow.status) ? 'read-only' : 'edit';
    }
    const readOnlyRoles = [
      'otherReviewer',
      'reviewerManager',
      'caseTypeOwner',
      'journeyOwner',
      'controls',
    ];
    if (roles.some((role) => readOnlyRoles.includes(role))) {
      return 'read-only';
    }
    return 'hidden';
  },

  summaryView(props) {
    return issuesSummaryView({
      ...props,
      showAnswers: isForViewer(props.options.answersFor, props.roles),
    });
  },

  view({ snapshot, caseRow, config, route, dispatch, actions }) {
    const canEditIssues = snapshot?.machine?.canEditIssues ?? false;
    return RemediationSection({
      heading:
        snapshot?.sectionLabels?.issues?.heading ??
        'Issues & Remediation Required',
      catalogue: snapshot?.catalogue ?? [],
      answers: snapshot?.answers ?? {},
      responsibleParty: caseRow?.responsibleParty
        ? {
            loginName: caseRow.responsibleParty,
            displayName:
              caseRow.responsiblePartyDisplayName || caseRow.responsibleParty,
          }
        : null,
      captureGroups: config?.captureGroups ?? [],
      captureCollapsed: route?.captureCollapsed ?? {},
      captureSearch: route?.captureSearch ?? {},
      responsiblePartySearch: route?.responsiblePartySearch ?? {
        query: '',
        people: [],
        status: 'idle',
      },
      canEditIssues,
      responsiblePartySetAtCreation:
        caseTypeOption(config, 'responsiblePartySetBy') === 'creation',
      dispatchResponsibleParty: actions?.selectResponsibleParty,
      dispatchResponsiblePartyClear: actions?.clearResponsibleParty,
      dispatchResponsiblePartySearch: actions?.requestResponsiblePartySearch,
      dispatchCapture: actions?.captureEdited,
      dispatchCaptureSearch: actions?.requestCaptureSearch,
      dispatchCaptureToggle: (questionId, groupKey, collapsed) =>
        dispatch?.({
          type: 'case/capture-group-toggled',
          questionId,
          groupKey,
          collapsed,
        }),
      dispatchRemediationAction: (questionId, action, selected) =>
        actions?.editAnswers?.(
          remediationActionToggled({
            answers: actions.currentAnswers(),
            questionId,
            action,
            selected,
            canEditIssues,
          })
        ),
      dispatchRemediationFreeForm: (questionId, value) =>
        actions?.editAnswers?.(
          remediationFreeFormEdited({
            answers: actions.currentAnswers(),
            questionId,
            value,
            canEditIssues,
          })
        ),
      dispatchRemediationRequired: (questionId, required) =>
        actions?.editAnswers?.(
          remediationRequiredSet({
            answers: actions.currentAnswers(),
            questionId,
            required,
            canEditIssues,
          })
        ),
    });
  },
});
