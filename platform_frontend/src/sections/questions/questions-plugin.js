// src/sections/questions/questions-plugin.js
// @ts-check
import { isFrozen } from '../../evaluators/case-lifecycle.js';
import { withGeneralQuestions } from '../../pages/cora-case-review/general-questions-view.js';
import { resolveGeneralQuestionsPlacement } from '../../evaluators/general-questions.js';
import { groupOutcomeSet } from '../../pages/cora-case-review/answer-actions.js';
import { questionsSummaryView } from '../../pages/cora-case-review/questions-summary-view.js';

/**
 * @param {import('../../pages/cora-case-review.js').CaseReviewSnapshot} snapshot
 * @param {ReturnType<typeof import('../../pages/cora-case-review/question-panel-view.js').createQuestionPanelView>} questionsView
 * @param {(questionId: string, value: string | string[]) => void} [onAnswer]
 * @param {(questionGroup: string, value: string) => void} [onGroupOutcome]
 * @param {QuestionsSectionState} [sectionState]
 * @param {(categories: string[], collapsed: boolean) => void} [onCollapseCategories]
 * @returns {Node[]}
 */
function questionsPanel(
  snapshot,
  questionsView,
  onAnswer,
  onGroupOutcome,
  sectionState,
  onCollapseCategories
) {
  return withGeneralQuestions(
    questionsView.view({
      catalogue: snapshot?.catalogue ?? [],
      questions: snapshot?.applicableQuestions ?? [],
      answers: snapshot?.answers ?? {},
      access: snapshot?.access?.questions ?? 'edit',
      heading: snapshot?.sectionLabels?.questions?.heading ?? 'Questions',
      questionGroups: snapshot?.config?.questionGroups,
      allowBulkOutcome: snapshot?.config?.allowBulkOutcome,
      collapsedCategories: sectionState?.collapsedCategories ?? {},
      onAnswer: onAnswer ?? (() => {}),
      onGroupOutcome: onGroupOutcome ?? (() => {}),
      onCollapseCategories,
    }),
    {
      fields: snapshot?.config?.generalQuestions ?? [],
      answers: snapshot?.answers ?? {},
      access: snapshot?.access?.questions ?? 'edit',
      placement: resolveGeneralQuestionsPlacement(snapshot?.config),
      onAnswer: onAnswer ?? (() => {}),
    }
  );
}

/**
 * The Review tab's own view state. Which Categories a Reviewer has folded away
 * is a fact about this sitting at this screen, not about the Case: it is never
 * persisted, and a fresh load opens every Category.
 *
 * @typedef {{ collapsedCategories?: Record<string, boolean> }} QuestionsSectionState
 */

const CATEGORIES_COLLAPSED = 'questions/categories-collapsed';

/** @satisfies {import('../contract.js').SectionPlugin} */
export const QuestionsPlugin = /** @type {const} */ ({
  id: 'questions',
  tab: true,
  tabOrder: 2,
  summaryBlock: true,
  summaryOrder: 2,
  showInSummaryDefault: true,
  defaultLabels: { tab: 'Review', heading: 'Questions' },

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

  summaryView: questionsSummaryView,

  createActions: ({ dispatch, sectionId }) => ({
    /** @param {string[]} categories @param {boolean} collapsed */
    collapseCategories: (categories, collapsed) =>
      dispatch({
        type: CATEGORIES_COLLAPSED,
        section: sectionId,
        categories,
        collapsed,
      }),
  }),

  /**
   * @param {QuestionsSectionState | undefined} sectionState
   * @param {any} action
   * @returns {QuestionsSectionState | undefined}
   */
  reduce(sectionState, action) {
    if (action?.type !== CATEGORIES_COLLAPSED) return sectionState;
    const current = sectionState?.collapsedCategories ?? {};
    const changed = action.categories.filter(
      (/** @type {string} */ category) =>
        (current[category] === true) !== action.collapsed
    );
    // Folding what is already folded moves nothing, so the page is not
    // re-rendered for a click that changed nothing.
    if (changed.length === 0) return sectionState;
    /** @type {Record<string, boolean>} */
    const next = { ...current };
    for (const category of changed) {
      if (action.collapsed) next[category] = true;
      else delete next[category];
    }
    return { ...sectionState, collapsedCategories: next };
  },

  view({ snapshot, actions, sectionState }) {
    if (typeof actions?.questionsView?.view !== 'function') {
      throw new Error(
        'QuestionsPlugin requires actions.questionsView with a view method'
      );
    }
    return questionsPanel(
      snapshot,
      actions.questionsView,
      actions?.onAnswer,
      (questionGroup, value) =>
        actions?.editAnswers?.(
          groupOutcomeSet({
            answers: actions.currentAnswers(),
            catalogue: snapshot?.catalogue ?? [],
            questionGroup,
            value,
            canEdit: snapshot?.access?.questions === 'edit',
          })
        ),
      sectionState,
      actions?.questions?.collapseCategories
    );
  },
});
