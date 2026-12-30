// @ts-check
import './_register-example-review.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { installDom, findAllByClass } from './_dom-stub.js';
import { fireEvent, queryAllByTag } from './helpers/semantic-dom.js';
import { isolateBrowserGlobals } from './helpers/browser-globals.js';
import { makeCaseRow, makePermissions } from './helpers/fixtures.js';
import { configureAppSections } from './helpers/configure-sections.js';
import { APP_CONFIG } from '../src/app-config.js';
import {
  evaluateSectionsAccess,
  getSectionPlugin,
  getSectionPlugins,
  registerSectionPlugin,
  sendHoldReasons,
} from '../src/sections/registry.js';
import { ManagerCheckPlugin } from '../src/sections/manager-check/manager-check-plugin.js';
import { IssuesPlugin } from '../src/sections/issues/issues-plugin.js';
import { ROLES } from '../src/services/section-access.js';
import { completionControl } from '../src/pages/cora-case-review/completion-actions.js';
import { createCaseLifecycleView } from '../src/lib/case-lifecycle-view.js';
import { checkCaseTypes } from '../scripts/verify-config.js';
import complaintsConfig from '../case-types/complaints.js';

installDom();
configureAppSections();
isolateBrowserGlobals();

/** @param {any} [overrides] */
function checkedRow(overrides = {}) {
  return makeCaseRow({
    managerCheckRequired: true,
    responsiblePartyManager: 'user-rp-manager',
    managerCheck: null,
    ...overrides,
  });
}

const FILLED = { result: 'Met', rationale: 'Coached the Adviser promptly.' };

const BEFORE_REPORTABLE = /** @type {const} */ (['In-progress']);
const AFTER_REPORTABLE = /** @type {const} */ ([
  'Actions In Progress',
  'Completed',
]);

/** @param {any} config @returns {any} */
function demoEntry(config) {
  return {
    slug: 'demo',
    displayName: 'Demo',
    importer: async () => ({
      default: {
        listName: 'Cases-Demo',
        questions: [],
        computeOutcome: () => 'good',
        outcomeOptions: [{ id: 'good', wording: 'Good', severity: 0 }],
        defaultOutcomeId: 'good',
        ...config,
      },
    }),
  };
}

// --- A Section added by the composition root alone ---

test('the Section engine names no plugin, so adding one does not touch it', () => {
  const engine = readFileSync(
    new URL('../src/sections/registry.js', import.meta.url),
    'utf8'
  );

  assert.doesNotMatch(engine, /-plugin\.js'/);
  assert.doesNotMatch(engine, /managerCheck|manager-check|Manager Check/);
});

test('the composition root composes it', () => {
  assert.ok(APP_CONFIG.sectionPlugins.includes(ManagerCheckPlugin));
  assert.equal(getSectionPlugin('managerCheck'), ManagerCheckPlugin);
});

test('a Case Type may key `sections` by it, and a typo is a compile error', () => {
  /** @type {import('../src/sharepoint-client.js').CaseTypeConfig['sections']} */
  const sections = {
    summary: {},
    managerCheck: {},
    // @ts-expect-error not a Section this application composes. If this
    // directive reports itself unused, `sections` has widened to any string.
    managerCheckX: {},
  };

  assert.equal(Object.keys(sections ?? {}).length, 3);
});

test('verify-config rejects a Section key nothing composes', async () => {
  assert.deepEqual(
    await checkCaseTypes({
      caseTypes: [demoEntry({ sections: { summary: {}, managerCheck: {} } })],
    }),
    []
  );
  const rejected = await checkCaseTypes({
    caseTypes: [demoEntry({ sections: { summary: {}, managerCheckX: {} } })],
  });
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].message, /managerCheckX/);
});

test('the tab sits between Review and Issues', () => {
  const tabs = getSectionPlugins()
    .filter((plugin) => plugin.tab)
    .sort((a, b) => a.tabOrder - b.tabOrder)
    .map((plugin) => plugin.id);
  const at = tabs.indexOf('managerCheck');

  assert.equal(tabs[at - 1], 'questions');
  assert.equal(tabs[at + 1], 'issues');
});

test('Complaints enables it', () => {
  assert.ok(Object.hasOwn(complaintsConfig.sections ?? {}, 'managerCheck'));
});

// --- Access ---

/** @param {any[]} roles @param {any} row */
function modeFor(roles, row) {
  return ManagerCheckPlugin.evaluateAccess({ caseRow: row, roles });
}

/** @param {string} role @param {boolean} reportable */
function expectedMode(role, reportable) {
  switch (role) {
    case 'assignedReviewer':
      return reportable ? 'read-only' : 'edit';
    case 'otherReviewer':
    case 'reviewerManager':
    case 'caseTypeOwner':
    case 'controls':
      return 'read-only';
    case 'responsiblePartyManager':
      return reportable ? 'read-only' : 'hidden';
    default:
      return 'hidden';
  }
}

for (const role of ROLES) {
  test(`${role} gets its access to a Manager Check in each lifecycle phase`, () => {
    for (const status of BEFORE_REPORTABLE) {
      assert.equal(
        modeFor([role], checkedRow({ status })),
        expectedMode(role, false),
        status
      );
    }
    for (const status of AFTER_REPORTABLE) {
      assert.equal(
        modeFor([role], checkedRow({ status })),
        expectedMode(role, true),
        status
      );
    }
  });

  test(`${role} sees no Manager Check on a Case without the marker`, () => {
    for (const status of [...BEFORE_REPORTABLE, ...AFTER_REPORTABLE]) {
      for (const managerCheckRequired of [false, undefined]) {
        assert.equal(
          modeFor([role], checkedRow({ status, managerCheckRequired })),
          'hidden'
        );
      }
    }
  });
}

test('a viewer holding several roles gets the most permissive of them', () => {
  const row = checkedRow();

  assert.equal(modeFor(['responsibleParty', 'controls'], row), 'read-only');
  assert.equal(modeFor(['controls', 'assignedReviewer'], row), 'edit');
});

test('the Assigned Reviewer may edit it exactly when they may edit the Issues', () => {
  for (const status of /** @type {const} */ ([
    'To-allocate',
    'In-progress',
    'Actions In Progress',
    'Completed',
    'Void',
  ])) {
    const input = {
      caseRow: checkedRow({ status }),
      roles: /** @type {any[]} */ (['assignedReviewer']),
    };
    assert.equal(
      ManagerCheckPlugin.evaluateAccess(input),
      IssuesPlugin.evaluateAccess(input),
      status
    );
  }
});

test('the Responsible Party Manager reads one voided after it was reportable, and not one voided before', () => {
  assert.equal(
    modeFor(
      ['responsiblePartyManager'],
      checkedRow({ status: 'Void', reportableAt: '2026-01-02T00:00:00Z' })
    ),
    'read-only'
  );
  assert.equal(
    modeFor(['responsiblePartyManager'], checkedRow({ status: 'Void' })),
    'hidden'
  );
});

test('the access matrix answers for it like any other Section', () => {
  const access = evaluateSectionsAccess({
    caseRow: checkedRow(),
    roles: ['assignedReviewer'],
    config: /** @type {any} */ ({ sections: { summary: {} } }),
  });

  assert.equal(access.managerCheck, 'edit');
});

// --- The panel ---

/** @param {{ row?: any, access?: string, onEdit?: (...args: any[]) => void }} [input] */
function panel({ row = checkedRow(), access = 'edit', onEdit } = {}) {
  return /** @type {any} */ (
    ManagerCheckPlugin.view(
      /** @type {any} */ ({
        caseRow: row,
        snapshot: {
          access: { managerCheck: access },
          sectionLabels: { managerCheck: { heading: 'Manager Check' } },
        },
        actions: {
          managerCheck: { fieldEdited: onEdit ?? (() => {}) },
        },
      })
    )
  );
}

test('the panel names the Responsible Party Manager being checked', () => {
  assert.match(panel().textContent, /user-rp-manager/);
});

test('the panel says so when the Case names no Responsible Party Manager', () => {
  assert.match(
    panel({ row: checkedRow({ responsiblePartyManager: undefined }) })
      .textContent,
    /names no Responsible Party Manager/
  );
});

test('an editor gets a control for each field, holding what is stored', () => {
  const view = panel({ row: checkedRow({ managerCheck: FILLED }) });

  const [select] = queryAllByTag(view, 'select');
  const [textarea] = queryAllByTag(view, 'textarea');
  assert.equal(select.value, FILLED.result);
  assert.equal(textarea.value, FILLED.rationale);
});

test('a control reports its edit with the field it belongs to', () => {
  /** @type {any[]} */
  const edits = [];
  const view = panel({ onEdit: (...args) => edits.push(args) });
  const [textarea] = queryAllByTag(view, 'textarea');

  textarea.value = 'Held a one to one';
  fireEvent(textarea, 'change');

  assert.deepEqual(edits, [['rationale', 'Held a one to one', 'edit']]);
});

test('a reader sees the recorded values as text and no controls', () => {
  const view = panel({
    row: checkedRow({ managerCheck: FILLED }),
    access: 'read-only',
  });

  assert.equal(queryAllByTag(view, 'select').length, 0);
  assert.equal(queryAllByTag(view, 'textarea').length, 0);
  assert.match(view.textContent, /Met/);
  assert.match(view.textContent, /Coached the Adviser promptly\./);
});

test('a reader is told plainly when nothing has been recorded', () => {
  for (const managerCheck of [null, {}]) {
    const view = panel({
      row: checkedRow({ managerCheck }),
      access: 'read-only',
    });

    assert.match(view.textContent, /No Manager Check has been recorded yet/);
    assert.equal(findAllByClass(view, 'cora-capture-value').length, 0);
  }
});

// --- Writes ---

function writeActions() {
  /** @type {any[]} */
  const writes = [];
  const actions = ManagerCheckPlugin.createActions(
    /** @type {any} */ ({
      persistBlob: (/** @type {string} */ blob, /** @type {object} */ patch) =>
        writes.push([blob, patch]),
    })
  );
  return { writes, ...actions };
}

test('an edit is written as one key of the Manager Check blob', () => {
  const { writes, fieldEdited } = writeActions();

  fieldEdited('result', 'Not met', 'edit');

  assert.deepEqual(writes, [['managerCheck', { result: 'Not met' }]]);
});

test('pasted control characters are removed before the write', () => {
  const { writes, fieldEdited } = writeActions();

  fieldEdited('rationale', 'one\u000Btwo\u0001', 'edit');

  assert.deepEqual(writes, [['managerCheck', { rationale: 'one\ntwo' }]]);
});

test('a field can be cleared', () => {
  const { writes, fieldEdited } = writeActions();

  fieldEdited('result', '', 'edit');

  assert.deepEqual(writes, [['managerCheck', { result: '' }]]);
});

test('a result outside the declared options is refused', () => {
  const { writes, fieldEdited } = writeActions();

  assert.throws(() => fieldEdited('result', 'Brilliant', 'edit'), /result/);
  assert.deepEqual(writes, []);
});

test('a field the form does not declare is not written', () => {
  const { writes, fieldEdited } = writeActions();

  fieldEdited('status', 'Completed', 'edit');

  assert.deepEqual(writes, []);
});

test('a viewer who may not edit writes nothing', () => {
  const { writes, fieldEdited } = writeActions();

  fieldEdited('result', 'Met', 'read-only');
  fieldEdited('result', 'Met', 'hidden');

  assert.deepEqual(writes, []);
});

// --- Holding the send ---

/** @param {any} row */
function gate(row) {
  return ManagerCheckPlugin.sendGate({ caseRow: row });
}

test('a Case without the marker is never held', () => {
  assert.equal(
    gate(
      checkedRow({
        managerCheckRequired: false,
        responsiblePartyManager: undefined,
      })
    ),
    null
  );
});

test('a marked Case naming no Responsible Party Manager is held for a Maintainer', () => {
  assert.match(
    /** @type {string} */ (
      gate(
        checkedRow({
          responsiblePartyManager: undefined,
          managerCheck: FILLED,
        })
      )
    ),
    /names no Responsible Party Manager.*Maintainer/
  );
});

test('a marked Case is held while any required field is empty', () => {
  for (const managerCheck of [
    null,
    {},
    { result: 'Met' },
    { rationale: 'x' },
    { result: '', rationale: 'x' },
  ]) {
    assert.match(
      /** @type {string} */ (gate(checkedRow({ managerCheck }))),
      /Manager Check tab/,
      JSON.stringify(managerCheck)
    );
  }
});

test('a filled Manager Check releases the Case', () => {
  assert.equal(gate(checkedRow({ managerCheck: FILLED })), null);
});

test('only the Sections a Case Type enables can hold the send', () => {
  const caseRow = checkedRow();
  const held = gate(caseRow);

  assert.deepEqual(sendHoldReasons({ caseRow, config: undefined }), [held]);
  assert.deepEqual(
    sendHoldReasons({
      caseRow,
      config: /** @type {any} */ ({ sections: { managerCheck: {} } }),
    }),
    [held]
  );
  assert.deepEqual(
    sendHoldReasons({
      caseRow,
      config: /** @type {any} */ ({ sections: { summary: {} } }),
    }),
    []
  );
});

test('reasons from several Sections come in tab order', () => {
  registerSectionPlugin(
    /** @type {any} */ ({
      id: 'earlyHold',
      tabOrder: 1.5,
      sendGate: () => 'held first',
    })
  );
  try {
    const reasons = sendHoldReasons({ caseRow: checkedRow() });

    assert.equal(reasons.length, 2);
    assert.equal(reasons[0], 'held first');
  } finally {
    configureAppSections();
  }
});

// --- The completion control ---

/** @param {any} [overrides] */
function control(overrides = {}) {
  const caseRow = overrides.caseRow ?? checkedRow();
  const { machine } = createCaseLifecycleView({
    caseRow,
    currentUserId: caseRow.assignedReviewer,
    capabilities: makePermissions(),
    config: /** @type {any} */ ({}),
    catalogue: [],
  });
  return completionControl({
    machine,
    caseRow,
    catalogue: [],
    answers: {},
    allAnswered: true,
    captureGroups: [],
    generalQuestions: [],
    ...overrides,
  });
}

test('a held Case shows the completion button disabled with the reason', () => {
  const result = control({ sendHold: 'Do the other thing first.' });

  assert.equal(result.visible, true);
  assert.equal(result.disabled, true);
  assert.equal(result.reason, 'Do the other thing first.');
});

test('a Case nothing holds can be completed', () => {
  const result = control({ sendHold: null });

  assert.equal(result.disabled, false);
  assert.equal(result.reason, null);
});

test('an earlier pre-send gate is named before a Section hold', () => {
  const result = control({
    sendHold: 'Do the other thing first.',
    generalQuestions: [
      { key: 'channel', label: 'Channel', type: 'text', required: true },
    ],
  });

  assert.match(/** @type {string} */ (result.reason), /General Question/);
});

test('a Section hold does not stop the final close of sent actions', () => {
  const result = control({
    caseRow: checkedRow({ status: 'Actions In Progress' }),
    sendHold: 'Do the other thing first.',
  });

  assert.equal(result.disabled, false);
  assert.equal(result.reason, null);
});
