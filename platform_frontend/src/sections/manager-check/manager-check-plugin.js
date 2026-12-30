// @ts-check
/**
 * The Manager Check: a second check the Assigned Reviewer records on the
 * Adviser's manager while reviewing the same Case, with its own fixed form
 * rather than the Question Bank's questions.
 *
 * A Case carries one when its row says so. The marker is set where the Case is
 * created and is never written here.
 */

import { getCaptureFieldType } from '../../capture-fields/registry.js';
import { editableField } from '../../components/sections/cora-capture-groups.js';
import {
  isFrozen,
  reachedReportable,
} from '../../evaluators/case-lifecycle.js';
import {
  captureDisplayText,
  isEmptyCaptureValue,
} from '../../evaluators/capture-values.js';
import { h } from '../../lib/html.js';
import { toStorableText } from '../../lib/storable-text.js';

/** @typedef {import('../../sharepoint-client.js').CaptureField} CaptureField */
/** @typedef {import('../../sharepoint-client.js').CaseRow} CaseRow */

/**
 * The form. These two fields are PLACEHOLDERS, to be replaced when the real
 * form is agreed. Nothing downstream has to know them: Sync lands whatever keys
 * are written.
 *
 * @type {readonly CaptureField[]}
 */
const FIELDS = Object.freeze([
  {
    key: 'result',
    label: 'Result',
    type: 'select',
    options: ['Met', 'Partially met', 'Not met'],
    required: true,
  },
  { key: 'rationale', label: 'Rationale', type: 'textarea', required: true },
]);

const MISSING_MANAGER_REASON =
  'This Case carries a Manager Check but names no Responsible Party Manager to record it against, so a Maintainer has to correct it before it can go any further.';

const UNFILLED_REASON =
  'Fill in every required field on the Manager Check tab before this Case can go any further.';

/**
 * @param {CaptureField} field
 * @returns {import('../../capture-fields/contract.js').CaptureFieldType}
 */
function typeOf(field) {
  return /** @type {import('../../capture-fields/contract.js').CaptureFieldType} */ (
    getCaptureFieldType(field.type)
  );
}

/**
 * @param {CaseRow} caseRow
 * @param {(fieldKey: string, value: unknown) => void} onCapture
 * @returns {HTMLElement[]}
 */
function formControls(caseRow, onCapture) {
  const stored = caseRow.managerCheck ?? {};
  return FIELDS.map((field) =>
    editableField(field, {
      capture: stored,
      namePrefix: 'manager-check-',
      onCapture,
      // No field searches the directory, so there is no search to hold.
      peopleSearch: {},
      onPersonQuery: () => {},
    })
  );
}

/**
 * @param {CaseRow} caseRow
 * @returns {HTMLElement[]}
 */
function recordedValues(caseRow) {
  const recorded = FIELDS.map((field) => ({
    label: field.label,
    text: captureDisplayText(caseRow.managerCheck?.[field.key]),
  })).filter((entry) => entry.text !== '');

  if (recorded.length === 0) {
    return [h('p', {}, 'No Manager Check has been recorded yet.')];
  }
  return recorded.map((entry) =>
    h('p', { className: 'cora-capture-value' }, `${entry.label}: ${entry.text}`)
  );
}

/** @satisfies {import('../contract.js').SectionPlugin} */
export const ManagerCheckPlugin = /** @type {const} */ ({
  id: 'managerCheck',
  tab: true,
  tabOrder: 2.5,
  summaryBlock: false,
  summaryOrder: 0,
  showInSummaryDefault: false,
  defaultLabels: { tab: 'Manager Check', heading: 'Manager Check' },

  writes: { blobs: ['managerCheck'] },

  evaluateAccess({ caseRow, roles }) {
    if (caseRow?.managerCheckRequired !== true) return 'hidden';
    const frozen = Boolean(caseRow.status) && isFrozen(caseRow.status);
    if (roles.includes('assignedReviewer') && !frozen) return 'edit';
    const readers = [
      'assignedReviewer',
      'otherReviewer',
      'reviewerManager',
      'caseTypeOwner',
      'controls',
    ];
    if (roles.some((role) => readers.includes(role))) return 'read-only';
    // The person checked reads it once the check is settled, never while it is
    // being written. The Adviser is not told what was said about their manager.
    if (
      roles.includes('responsiblePartyManager') &&
      reachedReportable(caseRow)
    ) {
      return 'read-only';
    }
    return 'hidden';
  },

  createActions: ({ persistBlob }) => ({
    /**
     * @param {string} fieldKey
     * @param {unknown} value
     * @param {import('../../services/section-access.js').Mode} access
     */
    fieldEdited(fieldKey, value, access) {
      const field = FIELDS.find((candidate) => candidate.key === fieldKey);
      if (access !== 'edit' || !field) return;
      const stored = typeof value === 'string' ? toStorableText(value) : value;
      // Clearing a field stays possible whatever its type allows.
      if (!isEmptyCaptureValue(stored)) {
        typeOf(field).validate(field, /** @type {string} */ (stored));
      }
      persistBlob('managerCheck', { [fieldKey]: stored });
    },
  }),

  sendGate({ caseRow }) {
    if (caseRow.managerCheckRequired !== true) return null;
    if (!caseRow.responsiblePartyManager) return MISSING_MANAGER_REASON;
    const unfilled = FIELDS.some(
      (field) =>
        field.required && isEmptyCaptureValue(caseRow.managerCheck?.[field.key])
    );
    return unfilled ? UNFILLED_REASON : null;
  },

  view({ snapshot, caseRow, actions }) {
    const access = snapshot?.access?.managerCheck ?? 'hidden';
    const manager = caseRow.responsiblePartyManager;
    return h(
      'section',
      { className: 'cora-manager-check' },
      h(
        'h2',
        {},
        snapshot?.sectionLabels?.managerCheck?.heading ?? 'Manager Check'
      ),
      h(
        'p',
        {},
        manager
          ? `This check is about the Responsible Party Manager: ${manager}`
          : 'This Case names no Responsible Party Manager.'
      ),
      ...(access === 'edit'
        ? formControls(caseRow, (fieldKey, value) =>
            actions?.managerCheck?.fieldEdited?.(fieldKey, value, access)
          )
        : recordedValues(caseRow))
    );
  },
});
