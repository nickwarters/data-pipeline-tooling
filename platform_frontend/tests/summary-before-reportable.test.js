// @ts-check
// What the frontline reads of a Case that is not yet reportable, when the Case
// Type has invited them into its Conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installDom } from './_dom-stub.js';
import { queryByRole } from './helpers/semantic-dom.js';
import {
  makeCaseRow,
  makePermissions,
  RESPONSIBLE_PARTY,
  REVIEWER,
} from './helpers/fixtures.js';
import { configureAppSections } from './helpers/configure-sections.js';
import { conversationOpenBeforeReportable } from '../src/evaluators/case-lifecycle.js';
import { createCaseLifecycleView } from '../src/lib/case-lifecycle-view.js';
import { summarySectionsFor } from '../src/services/section-access.js';
import { SummaryPlugin } from '../src/sections/summary/summary-plugin.js';
import complaints from '../case-types/complaints.js';

configureAppSections();
installDom();

/** @typedef {import('../src/sharepoint-client.js').CaseRow} CaseRow */
/** @typedef {import('../src/sharepoint-client.js').CaseTypeConfig} CaseTypeConfig */
/** @typedef {import('../src/lib/case-statuses.js').CaseStatus} CaseStatus */

const MANAGER = 'user-rp-manager';
const FRONTLINE = [RESPONSIBLE_PARTY, MANAGER];

/**
 * @param {CaseStatus[] | undefined} allowMessagesWhen
 * @returns {CaseTypeConfig}
 */
function makeConfig(allowMessagesWhen) {
  return {
    questions: [],
    computeOutcome: () => ({ outcome: 'pass' }),
    outcomeOptions: [{ id: 'pass', wording: 'Pass', severity: 0 }],
    defaultOutcomeId: 'pass',
    detailFields: [{ key: 'ref', label: 'Reference' }],
    generalQuestions: [{ key: 'channel', label: 'Channel', type: 'text' }],
    sections: {
      details: {},
      questions: {},
      issues: {},
      remediation: {},
      summary: {},
      conversation: {
        ...(allowMessagesWhen ? { allowMessagesWhen } : {}),
        initiatedBy: 'reviewer',
      },
    },
  };
}

/** @param {Partial<CaseRow>} [overrides] */
function makeCase(overrides = {}) {
  return makeCaseRow({
    responsiblePartyManager: MANAGER,
    details: { ref: 'REF-9' },
    answers: { 'general:channel': { value: 'Phone' } },
    ...overrides,
  });
}

/**
 * @param {string} viewer
 * @param {CaseRow} caseRow
 * @param {CaseTypeConfig} config
 * @param {Partial<import('../src/services/permissions.js').Capabilities>} [capabilities]
 */
function open(viewer, caseRow, config, capabilities = {}) {
  return createCaseLifecycleView({
    caseRow,
    currentUserId: viewer,
    capabilities: makePermissions({ isReviewer: false, ...capabilities }),
    config,
  });
}

/**
 * The headings on the Summary tab as this viewer is given it.
 *
 * @param {string} viewer
 * @param {CaseRow} caseRow
 * @param {CaseTypeConfig} config
 * @param {Partial<import('../src/services/permissions.js').Capabilities>} [capabilities]
 */
function summaryHeadings(viewer, caseRow, config, capabilities) {
  const { roles, access, machine } = open(
    viewer,
    caseRow,
    config,
    capabilities
  );
  const nodes = SummaryPlugin.view(
    /** @type {any} */ ({
      caseRow,
      config,
      snapshot: {
        machine,
        answers: caseRow.answers,
        catalogue: [],
        allAnswered: true,
        summarySections: summarySectionsFor(access, config, roles),
      },
    })
  );
  const host = document.createElement('div');
  host.append(...nodes);
  return {
    headings: ['h2', 'h3'].flatMap((tag) =>
      [...host.querySelectorAll(tag)].map((heading) => heading.textContent)
    ),
    host,
  };
}

test('the Conversation is open before reportable only when the current status is listed', () => {
  const caseRow = makeCase({ status: 'In-progress' });
  assert.equal(
    conversationOpenBeforeReportable(caseRow, {
      allowMessagesWhen: ['In-progress'],
    }),
    true
  );
  assert.equal(
    conversationOpenBeforeReportable(caseRow, {
      allowMessagesWhen: ['Actions In Progress'],
    }),
    false
  );
  assert.equal(conversationOpenBeforeReportable(caseRow, {}), false);
  assert.equal(conversationOpenBeforeReportable(caseRow, undefined), false);
});

test('the Conversation is never open before reportable once the Case got there', () => {
  const settings = {
    allowMessagesWhen: /** @type {CaseStatus[]} */ ([
      'Actions In Progress',
      'Completed',
      'Void',
    ]),
  };
  for (const caseRow of [
    makeCase({ status: 'Actions In Progress' }),
    makeCase({ status: 'Completed' }),
    makeCase({ status: 'Void', reportableAt: '2026-02-01T00:00:00Z' }),
  ]) {
    assert.equal(conversationOpenBeforeReportable(caseRow, settings), false);
  }
});

for (const viewer of FRONTLINE) {
  test(`${viewer} reads the Summary heading and Case Details only while invited to message before reportable`, () => {
    const config = makeConfig(['In-progress']);
    const caseRow = makeCase({ status: 'In-progress' });
    assert.equal(open(viewer, caseRow, config).access.summary, 'read-only');

    const { headings, host } = summaryHeadings(viewer, caseRow, config);
    assert.deepEqual(headings, ['Summary', 'Case Details']);
    assert.match(host.textContent ?? '', /REF-9/);
    assert.equal(queryByRole(host, 'button'), null);
  });

  for (const [when, allowed] of /** @type {const} */ ([
    ['the status is not listed', ['Actions In Progress']],
    ['no statuses are listed at all', undefined],
  ])) {
    test(`${viewer} has no Summary before reportable when ${when}`, () => {
      const config = makeConfig(allowed && [...allowed]);
      const caseRow = makeCase({ status: 'In-progress' });
      assert.equal(open(viewer, caseRow, config).access.summary, 'hidden');
    });
  }

  test(`${viewer} has no Summary on an unallocated Case the Case Type does not list`, () => {
    const config = makeConfig(['In-progress']);
    const caseRow = makeCase({ status: 'To-allocate' });
    assert.equal(open(viewer, caseRow, config).access.summary, 'hidden');
  });
}

test('the Responsible Party reads the whole Summary once the Case is reportable', () => {
  const config = makeConfig(['In-progress', 'Actions In Progress']);
  const caseRow = makeCase({ status: 'Actions In Progress' });
  const { headings } = summaryHeadings(RESPONSIBLE_PARTY, caseRow, config);
  assert.ok(headings.includes('Key dates'));
  assert.ok(headings.includes('Case Details'));
});

test('the Responsible Party Manager still waits for Completed once the Case is reportable', () => {
  const config = makeConfig(['In-progress', 'Actions In Progress']);
  const actions = makeCase({ status: 'Actions In Progress' });
  assert.equal(open(MANAGER, actions, config).access.summary, 'hidden');

  const completed = makeCase({ status: 'Completed' });
  const { headings } = summaryHeadings(MANAGER, completed, config);
  assert.ok(headings.includes('Key dates'));
});

test('a viewer who is also on the reviewing side keeps the whole Summary', () => {
  const config = makeConfig(['In-progress']);
  const caseRow = makeCase({ status: 'In-progress' });
  const { headings } = summaryHeadings(RESPONSIBLE_PARTY, caseRow, config, {
    isControls: true,
  });
  assert.ok(headings.includes('Key dates'));
  assert.ok(headings.length > 2);
});

test('the Assigned Reviewer keeps the whole Summary while the frontline are invited', () => {
  const config = makeConfig(['In-progress']);
  const caseRow = makeCase({ status: 'In-progress' });
  const { headings } = summaryHeadings(REVIEWER, caseRow, config);
  assert.ok(headings.includes('Key dates'));
});

test('Complaints shows its frontline no Summary before Actions In Progress and the whole one from then', () => {
  for (const status of /** @type {const} */ (['To-allocate', 'In-progress'])) {
    const caseRow = makeCase({ status });
    for (const viewer of FRONTLINE) {
      assert.equal(open(viewer, caseRow, complaints).access.summary, 'hidden');
    }
  }
  const caseRow = makeCase({ status: 'Actions In Progress' });
  const { headings } = summaryHeadings(RESPONSIBLE_PARTY, caseRow, complaints);
  assert.ok(headings.includes('Key dates'));
  assert.equal(open(MANAGER, caseRow, complaints).access.summary, 'hidden');
});
