// @ts-check
import { computeQuestionGroupProgress } from '../../evaluators/question-group-progress.js';
import { isFailure } from '../../evaluators/failure-evaluator.js';
import { createMemo } from '../../core/memo.js';
import { GroupProgress } from '../../components/base/cora-group-progress.js';
import {
  GroupOutcomeControl,
  groupOutcomeTargets,
  groupOutcomeValue,
  questionGroupOf,
} from './group-outcome-view.js';
import { h } from '../../lib/html.js';
import {
  NA_VALUE,
  reviewerResponseOptions,
} from '../../lib/response-options.js';

/** @typedef {import('../../sharepoint-client.js').Answer} Answer */
/** @typedef {import('../../sharepoint-client.js').QuestionDefinition} QuestionDefinition */

/**
 * Option text longer than this many characters triggers the stacked-card
 * layout (`cora-question-options-long`) instead of the default inline
 * pill layout, so sentence-length single-choice options (e.g. `outcome`
 * wordings) remain readable.
 */
const LONG_OPTION_THRESHOLD = 40;

/** @param {Answer|undefined} answer */
function isAnswered(answer) {
  const value = answer?.value;
  return Array.isArray(value) ? value.length > 0 : !!value;
}

/**
 * The first element under `root` whose attribute `name` reads `value`.
 * Compared as a string rather than spliced into a selector, so a Question
 * Group or Category name carrying quotes or brackets still matches.
 *
 * @param {ParentNode} root
 * @param {string} selector
 * @param {string} name
 * @param {string} value
 * @returns {Element | null}
 */
function findByAttribute(root, selector, name, value) {
  for (const element of root.querySelectorAll(selector)) {
    if (element.getAttribute(name) === value) return element;
  }
  return null;
}

/**
 * The Questions view owns its memo cache. Every applicable Question Group
 * is composed into one scrolling list (grouped by category/Question Group), and
 * a sticky **Question Group progress** side panel tracks answered/total per
 * group as the review is completed — clicking a group jumps to it. Each card is
 * cached on the inputs that can change its rendered subtree. `clear()` is called
 * by the route's unmount hook.
 *
 * When any question declares a **Category**, each Category is a disclosure:
 * its heading is a toggle carrying the Category's answered/total, and a
 * collapsed Category keeps its cards mounted but hidden, so a Case Type with a
 * very long bank can be folded down to the parts still being worked on. Which
 * Categories are collapsed is the caller's state, never the view's: it reads
 * `collapsedCategories` and reports a change through `onCollapseCategories`.
 */
export function createQuestionPanelView() {
  const memo = createMemo();

  /**
   * @param {{
   *   catalogue: QuestionDefinition[],
   *   questions: QuestionDefinition[],
   *   answers: Record<string, Answer>,
   *   access: 'edit'|'read-only'|'hidden',
   *   heading: string,
   *   questionGroups?: Record<string, import('../../sharepoint-client.js').QuestionGroupConfig>,
   *   allowBulkOutcome?: boolean,
   *   collapsedCategories?: Record<string, boolean>,
   *   onAnswer: (questionId: string, value: string|string[]) => void,
   *   onGroupOutcome: (questionGroup: string, value: string) => void,
   *   onCollapseCategories?: (categories: string[], collapsed: boolean) => void,
   * }} props
   */
  function view(props) {
    const {
      catalogue,
      questions,
      answers,
      access,
      heading,
      questionGroups,
      allowBulkOutcome,
      collapsedCategories = {},
      onAnswer,
      onGroupOutcome,
      onCollapseCategories = () => {},
    } = props;

    const applicableIds = new Set(questions.map((question) => question.id));
    for (const question of catalogue) {
      if (!applicableIds.has(question.id)) memo.delete(question.id);
    }

    const progress = computeQuestionGroupProgress(catalogue, answers);
    // Compose the grouped question list. Category headings (top level, only when
    // any question declares one) nest Question Group headings; each group
    // heading is a scroll anchor the progress side panel jumps to. Cards are
    // memoised on [answer, access] so an unchanged catalogue reuses nodes.
    const hasCategories = questions.some((question) => question.category);
    /**
     * One run of consecutive questions sharing a Category. A Category is
     * normally one run, but nothing forbids a bank interleaving them, so the
     * collapse state is keyed by name and every run of that name follows it.
     *
     * @type {{ category: string, children: Node[] }[]}
     */
    const runs = [];
    /** @type {Map<string, { answered: number, total: number }>} */
    const categoryProgress = new Map();
    /**
     * The Category a Question Group first appears under, so a jump from the
     * rail knows which Category to open before it scrolls.
     *
     * @type {Map<string, string>}
     */
    const categoryOfGroup = new Map();
    /** @type {Node[]} */
    const flatChildren = [];
    /** @type {string | null} */
    let prevCategory = null;
    /** @type {string | null} */
    let prevGroup = null;

    for (const question of questions) {
      const category = question.category || 'General';
      const group = questionGroupOf(question);
      if (!categoryOfGroup.has(group)) categoryOfGroup.set(group, category);

      if (hasCategories && category !== prevCategory) {
        runs.push({ category, children: [] });
        prevGroup = null;
      }
      const target = hasCategories
        ? runs[runs.length - 1].children
        : flatChildren;

      if (group !== prevGroup || category !== prevCategory) {
        // `questions` is already the applicable set, so an opted-in group whose
        // Outcome Questions are all hidden right now offers no control rather
        // than one that would write nothing.
        const targets = groupOutcomeTargets(questions, group);
        const offerOutcome =
          access === 'edit' &&
          (questionGroups?.[group]?.allowBulkOutcome ?? allowBulkOutcome) ===
            true &&
          targets.length > 0;
        target.push(
          h(
            'div',
            { className: 'cora-question-group-heading', 'data-qgroup': group },
            h('h4', {}, group),
            offerOutcome
              ? GroupOutcomeControl({
                  questionGroup: group,
                  options: reviewerResponseOptions(targets[0]),
                  value: groupOutcomeValue(targets, answers),
                  onGroupOutcome,
                })
              : null
          )
        );
      }
      prevCategory = category;
      prevGroup = group;

      const answer = answers[question.id];
      const tally = categoryProgress.get(category) ?? {
        answered: 0,
        total: 0,
      };
      tally.total += 1;
      if (isAnswered(answer)) tally.answered += 1;
      categoryProgress.set(category, tally);

      target.push(
        memo(question.id, [answer, access], () =>
          questionCardView({ question, answer, access, onAnswer })
        )
      );
    }

    const categories = [...categoryProgress.keys()];
    /** @param {string} category */
    const isCollapsed = (category) =>
      hasCategories && collapsedCategories[category] === true;

    /**
     * Open `category` if it is collapsed, then scroll `target` into view. A
     * collapsed Category's body is hidden, and a hidden element does not
     * scroll, so the scroll waits for the frame after the store has committed
     * the expanded tree. Opening patches the body in place, so `target` is
     * still the mounted node when the frame comes.
     *
     * @param {Element | null} target
     * @param {string | null | undefined} category
     */
    const reveal = (target, category) => {
      if (!target) return;
      const scroll = () =>
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (category != null && isCollapsed(category)) {
        onCollapseCategories([category], false);
        requestAnimationFrame(scroll);
        return;
      }
      scroll();
    };

    /** @type {Node[]} */
    const listChildren = hasCategories
      ? [
          categoryToolbar({
            categories,
            collapsedCount: categories.filter(isCollapsed).length,
            onCollapseCategories,
          }),
          ...runs.map((run, index) =>
            categoryBlock({
              ...run,
              index,
              collapsed: isCollapsed(run.category),
              progress: /** @type {{ answered: number, total: number }} */ (
                categoryProgress.get(run.category)
              ),
              onCollapseCategories,
            })
          ),
        ]
      : flatChildren;

    return h(
      'section',
      { className: 'cora-question-panel' },
      h('h2', {}, heading),
      h('div', { className: 'cora-question-list' }, ...listChildren),
      h(
        'aside',
        { className: 'cora-group-progress', 'aria-label': 'Question Groups' },
        ...GroupProgress({
          groups: progress,
          // Both jumps look their target up in the live panel the click came
          // from. A node this render built is not necessarily the node in the
          // document: render() patches what is already mounted and discards
          // the fresh copy, so a kept reference scrolls nothing.
          onGroupJump: (group, origin) => {
            const panel = origin.closest('.cora-question-panel');
            reveal(
              panel &&
                findByAttribute(
                  panel,
                  '.cora-question-group-heading',
                  'data-qgroup',
                  group
                ),
              categoryOfGroup.get(group)
            );
          },
          onJumpUnanswered: (origin) => {
            const card =
              origin
                .closest('.cora-question-panel')
                ?.querySelector('[data-unanswered="true"]') ?? null;
            reveal(
              card,
              card
                ?.closest('.cora-question-category')
                ?.getAttribute('data-category')
            );
          },
        })
      )
    );
  }

  return {
    view,
    clear: memo.clear,
    get cacheSize() {
      return memo.size;
    },
  };
}

/**
 * "Expand all" / "Collapse all" over every Category in the list. Each button
 * is disabled when there is nothing left for it to do, so the pair also says
 * at a glance whether anything is folded away.
 *
 * @param {{
 *   categories: string[],
 *   collapsedCount: number,
 *   onCollapseCategories: (categories: string[], collapsed: boolean) => void,
 * }} props
 * @returns {HTMLElement}
 */
function categoryToolbar({ categories, collapsedCount, onCollapseCategories }) {
  return h(
    'div',
    { className: 'cora-question-category-toolbar' },
    h(
      'button',
      {
        type: 'button',
        className: 'cora-question-category-all',
        disabled: collapsedCount === 0,
        onclick: () => onCollapseCategories(categories, false),
      },
      'Expand all'
    ),
    h(
      'button',
      {
        type: 'button',
        className: 'cora-question-category-all',
        disabled: collapsedCount === categories.length,
        onclick: () => onCollapseCategories(categories, true),
      },
      'Collapse all'
    )
  );
}

/**
 * One Category: a heading whose button discloses the Category's Question
 * Groups and cards. Collapsing hides the body rather than dropping it, so the
 * memoised cards stay mounted — focus, scroll and the unanswered markers the
 * rail jumps by all survive a fold.
 *
 * @param {{
 *   category: string,
 *   children: Node[],
 *   index: number,
 *   collapsed: boolean,
 *   progress: { answered: number, total: number },
 *   onCollapseCategories: (categories: string[], collapsed: boolean) => void,
 * }} props
 * @returns {HTMLElement}
 */
function categoryBlock({
  category,
  children,
  index,
  collapsed,
  progress,
  onCollapseCategories,
}) {
  const bodyId = `cora-question-category-${index}`;
  const complete = progress.total > 0 && progress.answered === progress.total;
  return h(
    'div',
    { className: 'cora-question-category', 'data-category': category },
    h(
      'h3',
      { className: 'cora-question-category-heading' },
      h(
        'button',
        {
          type: 'button',
          className: 'cora-question-category-toggle',
          'aria-expanded': collapsed ? 'false' : 'true',
          'aria-controls': bodyId,
          onclick: () => onCollapseCategories([category], !collapsed),
        },
        h('span', { className: 'cora-question-category-name' }, category),
        h(
          'span',
          {
            className: complete
              ? 'cora-question-category-count complete'
              : 'cora-question-category-count',
          },
          `${progress.answered}/${progress.total} answered`
        )
      )
    ),
    h(
      'div',
      {
        className: 'cora-question-category-body',
        id: bodyId,
        hidden: collapsed,
      },
      ...children
    )
  );
}

/**
 * @param {{
 *   question: QuestionDefinition,
 *   answer: Answer|undefined,
 *   access: 'edit'|'read-only'|'hidden',
 *   onAnswer: (questionId: string, value: string|string[]) => void,
 * }} props
 */
export function questionCardView({ question, answer, access, onAnswer }) {
  const options = reviewerResponseOptions(question);
  const isMulti = question.responseType === 'multi-choice';
  const hasLongOption =
    !isMulti && options.some((option) => option.length > LONG_OPTION_THRESHOLD);
  const fieldsetClass = hasLongOption
    ? 'cora-question cora-question-options-long'
    : 'cora-question';
  const value = answer?.value ?? (isMulti ? [] : '');
  const selected = new Set(Array.isArray(value) ? value : []);
  const controls = options.map((option, index) =>
    h(
      'label',
      { className: 'cora-question-option' },
      h('input', {
        type: isMulti ? 'checkbox' : 'radio',
        name: `cora-q-${question.id}`,
        value: option,
        checked: isMulti ? selected.has(option) : value === option,
        disabled: access !== 'edit',
        onchange: (/** @type {any} */ event) => {
          if (access !== 'edit') return;
          if (!isMulti) {
            onAnswer(question.id, option);
            return;
          }
          const next = new Set(selected);
          if (event.target.checked) next.add(option);
          else next.delete(option);
          if (event.target.checked) {
            if (option === NA_VALUE) {
              next.clear();
              next.add(NA_VALUE);
            } else {
              next.delete(NA_VALUE);
            }
          }
          onAnswer(
            question.id,
            options.filter((candidate) => next.has(candidate))
          );
        },
      }),
      h('span', {}, ` ${option}`)
    )
  );

  const remediation = isFailure(question, answer)
    ? [
        ...(answer?.remediationActions ?? []).map((action) =>
          h('li', {}, action.text)
        ),
        ...(answer?.freeFormRemediation
          ? [h('li', {}, answer.freeFormRemediation)]
          : []),
      ]
    : [];

  return h(
    'article',
    {
      key: question.id,
      className: 'cora-question-card',
      // The progress side panel's "Jump to next unanswered" scrolls to the
      // first card carrying this marker.
      'data-unanswered': isAnswered(answer) ? null : 'true',
    },
    h(
      'fieldset',
      {
        className: fieldsetClass,
        id: `cora-q-${question.id}`,
        role: isMulti ? 'group' : 'radiogroup',
        'aria-required': 'true',
      },
      h('legend', {}, question.text),
      ...controls
    ),
    remediation.length
      ? h(
          'div',
          { className: 'cora-question-remediation' },
          h('p', {}, 'Selected remediation'),
          h('ul', {}, ...remediation)
        )
      : null
  );
}
