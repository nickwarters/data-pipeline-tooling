// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, findByClass } from './_dom-stub.js';
import {
  fireEvent,
  getByRole,
  getByText,
  queryAllByRole,
  queryByRole,
} from './helpers/semantic-dom.js';

installDom();

const { RemediationSection, ResponsiblePartyField } =
  await import('../src/pages/cora-case-review/remediation-view.js');

/** @typedef {import('../src/sharepoint-client.js').QuestionDefinition} QuestionDefinition */

/** @type {QuestionDefinition[]} */
const CATALOGUE = [
  {
    id: 'q1',
    text: 'Greeted?',
    responseType: 'yes-no-na',
    failureValues: ['No'],
    deprecated: false,
  },
];

const PICKER_NAME = 'Search people for Responsible Party';

/** @param {Partial<Parameters<typeof RemediationSection>[0]>} overrides */
function props(overrides = {}) {
  return /** @type {Parameters<typeof RemediationSection>[0]} */ ({
    catalogue: CATALOGUE,
    // The field only shows once some failure asks for remediation, so the
    // default Answers are the state that shows it.
    answers: { q1: { value: 'No', remediationRequired: 'yes' } },
    responsibleParty: null,
    captureGroups: [],
    captureCollapsed: {},
    responsiblePartySearch: { query: '', people: [], status: 'idle' },
    canEditIssues: false,
    dispatchCapture() {},
    dispatchCaptureToggle() {},
    dispatchRemediationAction() {},
    dispatchRemediationFreeForm() {},
    dispatchRemediationRequired() {},
    dispatchResponsibleParty() {},
    dispatchResponsiblePartyClear() {},
    dispatchResponsiblePartySearch() {},
    ...overrides,
  });
}

/** @param {Node[]} nodes */
function host(nodes) {
  const root = document.createElement('div');
  for (const node of nodes) root.appendChild(/** @type {any} */ (node));
  return root;
}

test('a Case with no failures is not asked for a Responsible Party', () => {
  // Nobody is being sent anything, so there is nobody to name — and asking
  // would leave the completion control disabled against an invisible field.
  const root = host(
    RemediationSection(props({ answers: {}, canEditIssues: true }))
  );
  assert.ok(getByText(root, 'No failures.'), 'still says so');
  assert.equal(findByClass(root, 'cora-responsible-party-field'), null);
  assert.equal(queryByRole(root, 'combobox'), null);
  assert.equal(
    ResponsiblePartyField(props({ answers: {}, canEditIssues: true })),
    null
  );
});

test('the Responsible Party field follows the remediation decision', () => {
  /** @param {any} q1 */
  const field = (q1) =>
    ResponsiblePartyField(props({ answers: { q1 }, canEditIssues: true }));

  assert.equal(
    field({ value: 'No' }),
    null,
    'an undecided failure has asked for nothing yet'
  );
  assert.equal(
    field({ value: 'No', remediationRequired: 'no' }),
    null,
    'a failure decided No needs no recipient'
  );
  assert.ok(
    field({ value: 'No', remediationRequired: 'yes' }),
    'one Yes is enough'
  );
});

test('an editable stored Responsible Party disappears when remediation is withdrawn', () => {
  assert.equal(
    ResponsiblePartyField(
      props({
        answers: {},
        canEditIssues: true,
        responsibleParty: { loginName: 'jsmith', displayName: 'Jane Smith' },
      })
    ),
    null
  );
});

test('a read-only stored Responsible Party remains visible when remediation is withdrawn', () => {
  const node = ResponsiblePartyField(
    props({
      answers: {},
      canEditIssues: false,
      responsibleParty: { loginName: 'jsmith', displayName: 'Jane Smith' },
    })
  );
  const root = host(node ? [node] : []);
  assert.equal(
    findByClass(root, 'cora-responsible-party-value').textContent,
    'Responsible Party: Jane Smith'
  );
});

test('the Responsible Party field is the last thing on the Issues tab', () => {
  const nodes = RemediationSection(
    props({
      answers: { q1: { value: 'No', remediationRequired: 'yes' } },
      canEditIssues: true,
    })
  );
  const last = /** @type {any} */ (nodes[nodes.length - 1]);
  assert.equal(last.className, 'cora-responsible-party-field');
});

test('a set Responsible Party reads back as plain text once the field is read-only', () => {
  const node = ResponsiblePartyField(
    props({
      responsibleParty: { loginName: 'jsmith', displayName: 'Jane Smith' },
    })
  );
  const root = host(node ? [node] : []);
  assert.equal(
    findByClass(root, 'cora-responsible-party-value').textContent,
    'Responsible Party: Jane Smith'
  );
  assert.equal(queryByRole(root, 'combobox'), null);
});

test('a read-only field with no Responsible Party renders nothing at all', () => {
  assert.equal(ResponsiblePartyField(props()), null);
});

test('typing in the Responsible Party picker asks the route to search', () => {
  /** @type {string[]} */
  const queries = [];
  const node = ResponsiblePartyField(
    props({
      canEditIssues: true,
      dispatchResponsiblePartySearch: (query) => queries.push(query),
    })
  );
  const root = host(node ? [node] : []);
  assert.ok(findByClass(root, 'cora-responsible-party-label'));
  const input = getByRole(root, 'combobox', { name: PICKER_NAME });
  input.value = 'Jane';
  fireEvent(input, 'input');
  assert.deepEqual(queries, ['Jane']);
});

test('choosing a search result hands the whole Party to the route', () => {
  /** @type {any[]} */
  const chosen = [];
  const person = { loginName: 'jsmith', displayName: 'Jane Smith' };
  const node = ResponsiblePartyField(
    props({
      canEditIssues: true,
      responsibleParty: { loginName: 'old', displayName: 'Old Owner' },
      responsiblePartySearch: {
        query: 'Jane',
        people: [person],
        status: 'success',
      },
      dispatchResponsibleParty: (party) => chosen.push(party),
    })
  );
  const root = host(node ? [node] : []);
  assert.equal(
    findByClass(root, 'cora-responsible-party-name').textContent,
    'Old Owner'
  );
  const [option] = queryAllByRole(root, 'option');
  fireEvent(option, 'click');
  assert.deepEqual(chosen, [person]);
});

test('a chosen Responsible Party can be cleared back to nobody', () => {
  // Choosing again only ever swaps one person for another, so without this a
  // Party named by mistake could never be taken off the Case before sending.
  let cleared = 0;
  const node = ResponsiblePartyField(
    props({
      canEditIssues: true,
      responsibleParty: { loginName: 'jsmith', displayName: 'Jane Smith' },
      dispatchResponsiblePartyClear: () => cleared++,
    })
  );
  const root = host(node ? [node] : []);
  fireEvent(
    getByRole(root, 'button', { name: 'Clear Responsible Party' }),
    'click'
  );
  assert.equal(cleared, 1);
});

test('there is nothing to clear until a Responsible Party is chosen', () => {
  const node = ResponsiblePartyField(props({ canEditIssues: true }));
  const root = host(node ? [node] : []);
  assert.equal(
    queryByRole(root, 'button', { name: 'Clear Responsible Party' }),
    null
  );
});

test('a read-only Responsible Party cannot be cleared', () => {
  const node = ResponsiblePartyField(
    props({
      responsibleParty: { loginName: 'jsmith', displayName: 'Jane Smith' },
    })
  );
  const root = host(node ? [node] : []);
  assert.equal(queryByRole(root, 'button'), null);
});

test('a Responsible Party search that finds nobody offers no account, and says so', () => {
  // This one field resolves a Role and gates completion, and it is read-only
  // once the actions are sent, so a typo would be unrecoverable from the page.
  const node = ResponsiblePartyField(
    props({
      canEditIssues: true,
      responsiblePartySearch: {
        query: 'nobody',
        people: [],
        status: 'success',
      },
    })
  );
  const root = host(node ? [node] : []);
  assert.deepEqual(queryAllByRole(root, 'option'), []);
  assert.equal(
    root.querySelector('.cora-people-picker-status')?.textContent ?? null,
    'No matches'
  );
});

test('a Responsible Party search that failed names the failure and offers nothing', () => {
  const node = ResponsiblePartyField(
    props({
      canEditIssues: true,
      responsiblePartySearch: { query: 'nobody', people: [], status: 'error' },
    })
  );
  const root = host(node ? [node] : []);
  assert.deepEqual(queryAllByRole(root, 'option'), []);
  assert.equal(
    root.querySelector('.cora-people-picker-status')?.textContent ?? null,
    'Directory search is unavailable'
  );
});

test('a Case Type with a frontline team names the team where the picker would be', () => {
  for (const canEditIssues of [true, false]) {
    const root = host(
      RemediationSection(
        props({ canEditIssues, frontlineTeam: 'Payments Operations' })
      )
    );
    assert.equal(
      queryByRole(root, 'combobox', { name: PICKER_NAME }),
      null,
      'there is nobody to choose, so no picker is offered'
    );
    assert.equal(findByClass(root, 'cora-responsible-party-field'), null);
    assert.ok(
      getByText(root, 'Frontline team: Payments Operations'),
      'editor and reader alike see who the actions go to'
    );
  }
});

test('the frontline team line follows the remediation decision like the picker does', () => {
  /** @param {any} q1 */
  const line = (q1) =>
    ResponsiblePartyField(
      props({
        answers: { q1 },
        canEditIssues: true,
        frontlineTeam: 'Payments Operations',
      })
    );

  assert.equal(line({ value: 'No' }), null, 'nothing is being sent yet');
  assert.equal(line({ value: 'No', remediationRequired: 'no' }), null);
  assert.ok(line({ value: 'No', remediationRequired: 'yes' }));
});
