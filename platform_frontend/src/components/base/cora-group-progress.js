// @ts-check
import { h } from '../../lib/html.js';

/** @typedef {import('../../evaluators/question-group-progress.js').QuestionGroupProgress} QuestionGroupProgress */

/**
 * @typedef {Object} GroupProgressProps
 * @property {QuestionGroupProgress[]} groups
 * @property {(group: string, origin: Element) => void} onGroupJump
 * @property {(origin: Element) => void} onJumpUnanswered
 *   Both are handed the element the click landed on. It is the one node here
 *   guaranteed to be in the document: a re-render patches the live rail in
 *   place, so any node a view built and kept a reference to is a detached copy
 *   by the time anyone clicks, and scrolling to it does nothing.
 */

/**
 * Per-Question-Group answered/total progress strip. (Renamed from
 * `cora-section-progress` — "section" is reserved for the role-gated tab
 * areas.)
 *
 * @param {GroupProgressProps} props
 * @returns {Node[]}
 */
export function GroupProgress({ groups, onGroupJump, onJumpUnanswered }) {
  const rows = groups.map(({ group, answered, total }) => {
    const className =
      answered === total && total > 0
        ? 'cora-group-progress-row complete'
        : 'cora-group-progress-row';

    return h(
      'div',
      {
        className,
        onclick: (/** @type {Event} */ event) =>
          onGroupJump(group, /** @type {Element} */ (event.target)),
      },
      h('span', { className: 'cora-group-progress-label' }, group),
      h(
        'span',
        { className: 'cora-group-progress-count' },
        `${answered}/${total}`
      )
    );
  });

  const jumpBtn = h(
    'button',
    {
      className: 'cora-jump-unanswered-btn',
      onclick: (/** @type {Event} */ event) =>
        onJumpUnanswered(/** @type {Element} */ (event.target)),
    },
    'Jump to next unanswered'
  );

  return [jumpBtn, ...rows];
}
