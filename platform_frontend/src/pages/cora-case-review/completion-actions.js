// @ts-check

import { unfilledRequiredGeneralQuestion } from '../../evaluators/general-questions.js';
import { unfilledRequiredCapture } from '../../evaluators/issue-capture.js';
import {
  anyRemediationRequired,
  hasTrackableRemediation,
  remediationComplete,
  remediationDecided,
} from '../../evaluators/remediation-status.js';
import {
  buildActionsInProgressTransition,
  buildCompletedTransition,
  buildFinalCompleteTransition,
} from '../../evaluators/case-transitions.js';
import { failureOf } from '../../services/save-failure.js';
import { navigateTo } from '../../lib/navigate.js';
import { h } from '../../lib/html.js';

/** @typedef {import('../../sharepoint-client.js').Answer} Answer */
/** @typedef {import('../../sharepoint-client.js').QuestionDefinition} QuestionDefinition */

/**
 * The final-complete gate on the actions path: the Assigned Reviewer may close
 * an `Actions In Progress` Case only when every Question carrying remediation
 * has been resolved on the Remediation tab — `complete`, or `partial`/`cancelled`
 * with the details / justification each requires. The permission half
 * comes from CaseMachine; the content half is computed here, from the store's
 * live catalogue and Answers, so resolving the last row enables the button
 * immediately.
 *
 * @param {{
 *   machine: import('../../evaluators/case-lifecycle.js').CaseLifecycleView | null,
 *   catalogue: QuestionDefinition[],
 *   answers: Record<string, Answer>,
 * }} input
 * @returns {boolean}
 */
export function readyToClose(input) {
  return (
    input.machine?.mayResolveRemediation === true &&
    remediationComplete(input.catalogue, input.answers)
  );
}

/** The gate's wording, shown beside the Summary completion control. */
const REMEDIATION_GATE_REASON =
  'Record an outcome for every remediation on the Remediation tab — with the details or justification required — before this Case can be completed.';

/** The pre-send gate's wording: the decision, before anything can be sent. */
const REMEDIATION_DECISION_REASON =
  'Answer "Is remediation required?" on every failed Question on the Issues tab, and record at least one action or free-form remediation wherever the answer is Yes.';

/** The pre-send gate on configured capture: what the Case Type insists on. */
const REQUIRED_CAPTURE_REASON =
  'Fill in every required field on each failed Question on the Issues tab before this Case can go any further.';

/** The same idea one tab earlier: the Case Type's required General Questions. */
const REQUIRED_GENERAL_QUESTIONS_REASON =
  'Answer every required General Question on the Review tab before this Case can go any further.';

/** The other pre-send gate's wording: the named party, actions or no actions. */
const RESPONSIBLE_PARTY_REASON =
  'Name a Responsible Party at the foot of the Issues tab before this Case can go any further.';

/** The same gate where the Case should have arrived with one: nothing on the page can name it. */
const CREATED_WITHOUT_RESPONSIBLE_PARTY_REASON =
  'This Case was created without a Responsible Party, so a Maintainer has to correct it before it can go any further.';

/**
 * Whether the Case still owes a Responsible Party. Where the Reviewer names it,
 * this is gated on the same condition that renders the picker, so the button is
 * never disabled against a reason pointing at a control that is not on the page.
 *
 * @param {{
 *   caseRow: import('../../sharepoint-client.js').CaseRow,
 *   catalogue: QuestionDefinition[],
 *   answers: Record<string, Answer>,
 * }} input
 * @returns {boolean}
 */
function missingResponsibleParty(input) {
  return (
    !input.caseRow.responsibleParty &&
    anyRemediationRequired(input.catalogue, input.answers)
  );
}

/**
 * Derive the one completion control from store state. The same CaseMachine
 * capability that permits the transition also controls whether the UI can
 * offer it.
 *
 * While remediation is outstanding the Assigned Reviewer sees the button
 * **disabled with its reason** rather than not at all. An unnamed Responsible
 * Party is the same kind of gate and is shown the same way, rather than leaving
 * a Reviewer who has answered everything with no button and no reason. A viewer
 * without the permission half still sees nothing — the disabled button is the
 * Reviewer's gate, not a notice board.
 *
 * @param {{
 *   machine: import('../../evaluators/case-lifecycle.js').CaseLifecycleView | null,
 *   caseRow: import('../../sharepoint-client.js').CaseRow,
 *   catalogue: QuestionDefinition[],
 *   answers: Record<string, Answer>,
 *   allAnswered: boolean,
 *   captureGroups: import('../../sharepoint-client.js').CaptureGroup[],
 *   generalQuestions: import('../../sharepoint-client.js').GeneralQuestionField[],
 *   responsiblePartySetAtCreation?: boolean,
 *   sendHold?: string | null,
 * }} input `sendHold` is why a Section holds the send, asked of the Case the
 *   store holds now.
 * @returns {{ visible: boolean, disabled: boolean, label: string, reason: string | null }}
 */
export function completionControl(input) {
  const readyToSend = input.allAnswered && input.machine?.canComplete === true;
  const canClose = readyToClose(input);
  // Permission to close without the content half: the actions have been sent and
  // this viewer resolves them, but at least one row is still outstanding.
  const gated = input.machine?.mayResolveRemediation === true && !canClose;
  // The pre-send half of the same idea: the Reviewer may complete, but has not
  // yet said whether each failure needs remediation. Only that path can be held
  // this way, so the walk is skipped entirely once the actions are sent.
  const undecided =
    readyToSend && !remediationDecided(input.catalogue, input.answers);
  // Independent of that decision: a required Issue Capture Field is asked of
  // every failure, whether or not it needs remediation. The Case-level
  // Responsible Party is the last of the three, named at the foot of the tab.
  const unfilledCapture =
    readyToSend &&
    unfilledRequiredCapture(
      input.catalogue,
      input.answers,
      input.captureGroups
    );
  const missingParty = readyToSend && missingResponsibleParty(input);
  // Earlier than all three, on the tab the Reviewer has just left: a General
  // Question the Case Type marked required. It holds the send without touching
  // the Outcome — `allAnswered` above still speaks only for the catalogue, so a
  // required General Question changes when the Case may be sent and nothing
  // about what it concludes.
  const unfilledGeneral =
    readyToSend &&
    unfilledRequiredGeneralQuestion(input.generalQuestions, input.answers);
  // Last of the pre-send gates: whatever a Section of its own still needs.
  const sendHold = readyToSend ? (input.sendHold ?? null) : null;
  return {
    visible: readyToSend || canClose || gated,
    disabled:
      gated ||
      unfilledGeneral ||
      undecided ||
      unfilledCapture ||
      missingParty ||
      sendHold !== null,
    // Once the actions are sent there is nothing left to send, so the label is
    // the close either way; before that, remediation makes it the send.
    // "Carries remediation" is `hasTrackableRemediation` — literally "the
    // Remediation tab has ≥1 row" — so free-form text the Reviewer typed counts
    // exactly as a ticked action does, and remediation stranded on a
    // Question that has left the catalogue counts as neither, because there
    // would be no row on which to resolve it.
    label:
      input.machine?.mayResolveRemediation !== true &&
      hasTrackableRemediation(input.catalogue, input.answers)
        ? 'Send Actions'
        : 'Complete Case',
    reason: gated
      ? REMEDIATION_GATE_REASON
      : unfilledGeneral
        ? REQUIRED_GENERAL_QUESTIONS_REASON
        : undecided
          ? REMEDIATION_DECISION_REASON
          : unfilledCapture
            ? REQUIRED_CAPTURE_REASON
            : missingParty
              ? input.responsiblePartySetAtCreation
                ? CREATED_WITHOUT_RESPONSIBLE_PARTY_REASON
                : RESPONSIBLE_PARTY_REASON
              : sendHold,
  };
}

/**
 * Render the completion control for the Summary Section.
 *
 * @param {{
 *   control: ReturnType<typeof completionControl>,
 *   pending: boolean,
 *   onComplete: () => void | Promise<unknown>,
 * }} input
 * @returns {HTMLElement | null}
 */
export function completionControlView({ control, pending, onComplete }) {
  if (!control.visible) return null;
  return h(
    'div',
    { className: 'cora-completion', key: 'completion' },
    h(
      'button',
      {
        className: 'cora-complete-btn',
        disabled: pending || control.disabled,
        title: control.reason ?? '',
        onclick: onComplete,
      },
      control.label
    ),
    ...(control.reason
      ? [h('p', { className: 'cora-completion-reason' }, control.reason)]
      : [])
  );
}

/**
 * The only valid patch from the current state, or `null`. There is deliberately
 * no fallback transition: nothing to build means the UI cannot move the
 * lifecycle.
 *
 * @param {{
 *   machine: import('../../evaluators/case-lifecycle.js').CaseLifecycleView | null,
 *   caseRow: import('../../sharepoint-client.js').CaseRow,
 *   config?: import('../../sharepoint-client.js').CaseTypeConfig,
 *   catalogue: QuestionDefinition[],
 *   answers: Record<string, Answer>,
 *   allAnswered: boolean,
 *   captureGroups: import('../../sharepoint-client.js').CaptureGroup[],
 *   generalQuestions: import('../../sharepoint-client.js').GeneralQuestionField[],
 *   computeOutcome: (answers: Record<string, Answer>) => import('../../sharepoint-client.js').OutcomeResult,
 *   bankVersion: string | null,
 *   sendHold?: string | null,
 * }} input
 * @returns {Partial<import('../../sharepoint-client.js').CaseRow> | null}
 */
export function completionPatch(input) {
  const machine = input.machine;
  if (!machine) return null;
  if (machine.mayResolveRemediation) {
    return readyToClose(input) ? buildFinalCompleteTransition() : null;
  }
  if (
    !input.allAnswered ||
    missingResponsibleParty(input) ||
    !machine.canComplete ||
    input.sendHold ||
    unfilledRequiredGeneralQuestion(input.generalQuestions, input.answers) ||
    !remediationDecided(input.catalogue, input.answers) ||
    unfilledRequiredCapture(input.catalogue, input.answers, input.captureGroups)
  ) {
    return null;
  }
  // One catalogue, read twice for one decision: it chooses the transition here
  // and stamps `hadRemediation` inside it. They used to come from two objects —
  // the caller's copy and the machine's — which could not differ in practice
  // and had to be argued about anyway. Now there is nothing to argue.
  const build = hasTrackableRemediation(input.catalogue, input.answers)
    ? buildActionsInProgressTransition
    : buildCompletedTransition;
  const transitionFields = build({
    config: input.config,
    catalogue: input.catalogue,
    answers: input.answers,
    computeOutcome: input.computeOutcome,
    questionBankVersion: input.bankVersion,
  });
  return input.caseRow.onHold === true
    ? { ...transitionFields, onHold: false, placedOnHoldAt: null }
    : transitionFields;
}

/**
 * Flush autosaves, then persist the CaseMachine-owned transition using the
 * queue's current ETag. The transition already contains the frozen Outcome and
 * bank version fields a reportable Case must carry.
 *
 * @param {{
 *   caseId: string,
 *   client: import('../../sharepoint-client.js').SharePointClient | null,
 *   saveQueue: import('../../services/save-queue.js').SaveQueue | null,
 *   patchFields: Partial<import('../../sharepoint-client.js').CaseRow> | null,
 *   caseListOptions?: import('../../sharepoint-client.js').CaseListOptions,
 *   opts?: import('../../sharepoint-client.js').CaseListOptions,
 *   navigate?: (hash: string) => void,
 *   onFailure?: (failure: import('../../services/save-failure.js').SaveFailure) => void,
 * }} input `onFailure` hears why the transition itself failed; a refused
 *   earlier autosave is reported by the queue instead. `navigate` is where a
 *   successful completion goes next. Defaults to
 *   the `lib/navigate.js` seam so no page call site has to pass it; injectable
 *   so a non-browser caller — `tests/_in-memory-flow-runner.js` drives real
 *   completions in Node — can record the navigation instead of this action
 *   sniffing for a `location` global.
 */
export async function completeCase({
  caseId,
  client,
  saveQueue,
  patchFields,
  caseListOptions,
  opts,
  navigate = navigateTo,
  onFailure,
}) {
  if (!client || !saveQueue || !patchFields) return false;
  if (!(await saveQueue.flushCase(caseId))) return false;
  const result = await client.patchCase(
    caseId,
    patchFields,
    saveQueue.getEtag(caseId),
    caseListOptions ?? opts ?? {}
  );
  if (result.ok) navigate('#/dashboard');
  else {
    onFailure?.(failureOf(result));
  }
  return result.ok;
}
