// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findByClass, installDom } from './_dom-stub.js';
import { oneOf } from '../src/lib/config-options.js';
import {
  evaluateSectionsAccess,
  registerSectionPlugin,
  sectionOptionsFor,
} from '../src/sections/registry.js';
import { evaluateAccess, ROLES } from '../src/services/section-access.js';
import { SummaryPlugin } from '../src/sections/summary/summary-plugin.js';
import { CASE_STATUS } from '../src/lib/case-statuses.js';
import { configureAppSections } from './helpers/configure-sections.js';
import { makeCaseRow } from './helpers/fixtures.js';

configureAppSections();
installDom();

/** A Section whose access rule answers from its own declared option. */
const fixture = /** @type {any} */ ({
  id: 'optioned',
  tab: false,
  tabOrder: 0,
  defaultLabels: { tab: 'Optioned', heading: 'Optioned' },
  options: { openTo: oneOf(['edit', 'read-only'], 'read-only') },
  evaluateAccess: (/** @type {any} */ { options }) => options.openTo,
  view: () => null,
});

test('both access paths hand a Section its resolved options', () => {
  configureAppSections();
  registerSectionPlugin(fixture);
  const caseRow = makeCaseRow();
  try {
    for (const [sections, expected] of [
      [{ optioned: {} }, 'read-only'],
      [{ optioned: { openTo: 'edit' } }, 'edit'],
    ]) {
      const config = /** @type {any} */ ({ sections });
      assert.equal(
        evaluateSectionsAccess({ caseRow, roles: [], config }).optioned,
        expected
      );
      assert.equal(evaluateAccess('optioned', [], caseRow, config), expected);
    }
  } finally {
    configureAppSections();
  }
});

test('a Section that declares no options resolves to none', () => {
  const config = /** @type {any} */ ({
    sections: { notes: { showInSummary: true } },
  });
  assert.deepEqual(sectionOptionsFor(config, 'notes'), {});
  assert.deepEqual(sectionOptionsFor(undefined, 'no-such-section'), {});
});

/**
 * The Summary as a viewer holding `roles` sees it, for a Completed Case with one
 * failed Answer and its Issues block composed in.
 *
 * @param {string[]} roles
 * @param {Record<string, any>} sections
 */
function summaryFor(roles, sections) {
  const panelContext = /** @type {any} */ ({
    snapshot: {
      machine: { roles },
      catalogue: [
        {
          id: 'q-1',
          text: 'Was the file complete?',
          category: 'Handling',
          questionGroup: 'Records',
          responseType: 'yes-no-na',
          failureValues: ['No'],
          remediationActions: [{ id: 'a-1', text: 'Complete the file' }],
        },
      ],
      answers: {
        'q-1': {
          value: 'No',
          remediationActions: [{ id: 'a-1', text: 'Complete the file' }],
        },
      },
      allAnswered: true,
      summarySections: ['issues'],
    },
    caseRow: makeCaseRow({
      status: CASE_STATUS.COMPLETED,
      reportableAt: '2026-01-02T00:00:00Z',
      completedAt: '2026-01-02T00:00:00Z',
      outcomeAtCompletion: 'pass',
    }),
    config: {
      sections,
      captureGroups: [],
      detailFields: [],
      generalQuestions: [],
      outcomeOptions: [{ id: 'pass', wording: 'Pass', severity: 0 }],
      computeOutcome: () => ({ outcome: 'pass' }),
    },
  });
  const root = document.createElement('div');
  root.append(.../** @type {Node[]} */ (SummaryPlugin.view(panelContext)));
  return root;
}

test('the Summary draws the Outcome for every viewer when no audience is set', () => {
  for (const role of ROLES) {
    const root = summaryFor([role], { summary: {} });
    assert.ok(findByClass(root, 'cora-outcome'), role);
  }
});

test('the Summary draws no Outcome block for a viewer outside its audience', () => {
  const sections = { summary: { outcomeFor: ['controls', 'caseTypeOwner'] } };

  const outside = summaryFor(['responsibleParty'], sections);
  assert.equal(findByClass(outside, 'cora-outcome'), null);
  assert.ok(findByClass(outside, 'cora-summary-key-dates'));
  assert.ok(findByClass(outside, 'cora-summary-remediation'));

  const inside = summaryFor(['responsibleParty', 'controls'], sections);
  assert.ok(findByClass(inside, 'cora-outcome'));
});

test('a failed Answer shows its value to every viewer when no audience is set', () => {
  for (const role of ROLES) {
    const root = summaryFor([role], { summary: {}, issues: {} });
    assert.match(root.textContent, /Answer: No/, role);
  }
});

test('a viewer outside the audience reads the failed question without its Answer', () => {
  const sections = {
    summary: {},
    issues: { answersFor: ['assignedReviewer'] },
  };

  const outside = summaryFor(['responsibleParty'], sections);
  assert.equal(findByClass(outside, 'cora-remediation-answer'), null);
  for (const text of [
    'Handling',
    'Records',
    'Was the file complete?',
    'Complete the file',
  ]) {
    assert.ok(outside.textContent.includes(text), text);
  }

  const inside = summaryFor(['assignedReviewer'], sections);
  assert.match(inside.textContent, /Answer: No/);
});

test('a Case Type is held to the options each Section declares', () => {
  // The directives are the assertions: one that reports itself unused means the
  // `sections` type has stopped following what the plugins declare.
  /** @type {import('../src/sharepoint-client.js').CaseTypeConfig['sections']} */
  const sections = {
    // @ts-expect-error `auditor` is not a role
    summary: { outcomeFor: ['auditor'] },
    // @ts-expect-error the Notes Section declares no such option
    notes: { answersFor: ['controls'] },
  };

  assert.deepEqual(Object.keys(sections ?? {}), ['summary', 'notes']);
});
