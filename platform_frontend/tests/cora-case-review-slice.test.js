// @ts-check
import './_register-example-review.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  installDom,
  flush,
  waitFor,
  findAllByClass,
  findByClass,
} from './_dom-stub.js';
import {
  fireEvent,
  getByRole,
  getByTag,
  queryAllByRole,
  queryAllByTag,
  queryByRole,
} from './helpers/semantic-dom.js';
import { registerCaseType } from '../case-types/manifest.js';
import { makeCaseRow, makeChrome } from './helpers/fixtures.js';
import { configureAppSections } from './helpers/configure-sections.js';

configureAppSections();
installDom();

// A second fixture Case Type whose config never arrives. `CaseLoader.load()`
// awaits `loadCaseTypeConfig(params.caseType)` before it reaches
// `client.getCase(params.id)`, so mounting with this slug parks the load at its
// first await: the loader — the one legitimate reader of the route param —
// never runs, and a test that supplies its own store state can assert on the
// route param without racing it. `getCurrentUser: () => never` cannot achieve
// this: it shares a `Promise.all` with `getCase`, which has already been
// called by then.
registerCaseType({
  slug: 'pending-config-review',
  displayName: 'Pending Config Review',
  importer: () => new Promise(() => {}),
});

const {
  caseReviewReducer,
  caseReviewTitleParts,
  conversationPanelMode,
  createRouteSlice,
  createInitialCaseReviewState,
} = await import('../src/pages/cora-case-review.js');
const { caseDetailsView } =
  await import('../src/pages/cora-case-review/details-view.js');
const { createCaseReviewSaveEffect, observeSaveStatus } =
  await import('../src/pages/cora-case-review/case-actions.js');
const { SaveQueue } = await import('../src/services/save-queue.js');
const { render } = await import('../src/core/render.js');
const { default: exampleReviewConfig } =
  await import('./_example-review-case-type.js');
const { default: complaintsConfig } =
  await import('../case-types/complaints.js');
const { evaluateAccess, sectionIds } =
  await import('../src/services/section-access.js');
const { resolveSectionLabels } = await import('../src/lib/section-labels.js');
const { COPY: OUTCOME_COPY } =
  await import('../src/pages/cora-case-review/outcome-view.js');
// Appeals are switched off in this build, so `evaluateAccess` answers `hidden`
// for both Appeal Sections. The panels themselves are not gated — they are pure
// views of whatever `access` they are handed — so the tests below that are about
// the Appeal *panels* keep rendering them, sourcing the mode from the access
// policy through `matrixMode` rather than from the switched-off resolver.
const { matrixMode } = await import('./helpers/section-access.js');

/**
 * The radio a Reviewer clicks to answer a Question. Several Questions offer the
 * same option wording, so the Question's own fieldset scopes the lookup.
 *
 * @param {any} root
 * @param {string} questionId
 * @param {string} option
 */
function answerOption(root, questionId, option) {
  const fieldset = queryAllByTag(root, 'fieldset').find(
    (/** @type {any} */ element) => element.id === `cora-q-${questionId}`
  );
  assert.ok(fieldset, `${questionId} renders`);
  return getByRole(fieldset, 'radio', { name: option });
}

const chrome = makeChrome({
  currentUser: { id: 'u1', displayName: 'User 1' },
});

// `assignedReviewer` matches `chrome.currentUser.id`, which is what makes the
// default posture "the Assigned Reviewer is looking at their own Case".
const caseRow = makeCaseRow({
  id: 'c1',
  caseType: 'example-review',
  title: 'Config-driven Case',
  assignedReviewer: 'u1',
  responsibleParty: 'u2',
  onHold: false,
  placedOnHoldAt: null,
  etag: 'e1',
  details: { customerName: 'Ada Lovelace', accountNumber: '' },
});

function snapshot() {
  const catalogue = [
    {
      id: 'q1',
      text: 'Question one',
      responseType: 'yes-no-na',
      deprecated: false,
    },
  ];
  return /** @type {any} */ ({
    loaded: true,
    error: null,
    accessDenied: false,
    caseRow,
    currentUser: chrome.currentUser,
    config: {
      detailFields: [
        { key: 'customerName', label: 'Customer name' },
        { key: 'accountNumber', label: 'Account number' },
      ],
      captureGroups: [],
      outcomeOptions: [
        { id: 'pass', wording: 'Compliant', severity: 0 },
        { id: 'fail', wording: 'Non-compliant', severity: 100 },
      ],
      computeOutcome: () => ({ outcome: 'pass' }),
    },
    catalogue,
    applicableQuestions: catalogue,
    answers: caseRow.answers,
    allAnswered: false,
    summarySections: ['details', 'questions', 'issues'],
    machine: null,
    bankVersion: null,
    caseListOptions: {},
    access: {
      details: 'read-only',
      questions: 'edit',
      issues: 'edit',
      remediation: 'hidden',
      summary: 'read-only',
      notes: 'edit',
      conversation: 'edit',
      appealRequest: 'read-only',
      appealReview: 'read-only',
      amendOutcome: 'hidden',
    },
    sectionLabels: resolveSectionLabels(null),
  });
}

/**
 * A `tools.listen` that records the route's document-level handlers by event
 * type, so a test can invoke them directly.
 *
 * Keyed by type alone: two listeners of one type would silently overwrite. That
 * is fine today — the route registers exactly one `keydown` and one
 * `visibilitychange`.
 *
 * @param {Map<string, Function>} listeners
 */
function captureListeners(listeners) {
  return (
    /** @type {any} */ _target,
    /** @type {string} */ type,
    /** @type {Function} */ listener
  ) => listeners.set(type, listener);
}

/**
 * Render through the same route-slice path production mounts, in the same
 * order: a first render, then `start()`. The store state is supplied directly,
 * so the load hangs deliberately and never overwrites it — but the route's
 * effects are built, which is where every write path now lives.
 *
 * @param {any} initialState
 * @param {Record<string, any>} [contextOverrides]
 * @param {(container: any) => void} [seedContainer]
 * @param {{ caseType: string, id: string }} [routeParams]
 */
function renderShippedState(
  initialState,
  contextOverrides = {},
  seedContainer = undefined,
  routeParams = { caseType: 'example-review', id: 'c1' }
) {
  const never = new Promise(() => {});
  const slice = createRouteSlice(
    routeParams,
    /** @type {any} */ ({
      currentUser: chrome.currentUser,
      capabilities: chrome.permissions,
      chrome,
      ...contextOverrides,
      client: {
        getCase: () => never,
        getCurrentUser: () => never,
        getBankVersion: () => never,
        resolveUsers: () => never,
        searchPeople: () => never,
        ...contextOverrides.client,
      },
      saveQueue: {
        subscribeStatus: () => () => {},
        ...contextOverrides.saveQueue,
      },
    })
  );
  let state = initialState;
  let active = true;
  /** @type {any[]} */
  const actions = [];
  const container = document.createElement('main');
  seedContainer?.(container);
  /** @type {Map<string, Function>} */
  const listeners = new Map();
  /** @type {any} */
  let tools;
  tools = {
    render,
    listen: captureListeners(listeners),
    dispatch(/** @type {any} */ action) {
      actions.push(action);
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
      // The real `tools.dispatch` is `(action) => store.dispatch(action)`, and
      // the store returns the state it just produced. A caller that reads a
      // merged value back off it — the Section blob write seam does — needs
      // this stand-in to keep that half of the contract.
      return state;
    },
    isActive: () => active,
  };
  slice.render(container, state, tools);
  const dispose = slice.start(tools);
  return {
    dispose,
    // Stand in for `createStoreRoute` disposing the mount: after this,
    // `tools.isActive()` reports false exactly as it would after the reviewer
    // navigated away mid-effect.
    deactivate() {
      active = false;
      dispose?.();
    },
    actions,
    container,
    listeners,
    dispatch(/** @type {any} */ action) {
      tools.dispatch(action);
    },
    get state() {
      return state;
    },
  };
}

test('state: route state owns loading, save status, and selected tab under routes.caseReview', () => {
  const initial = createInitialCaseReviewState(chrome);
  assert.equal(initial.chrome, chrome);
  assert.deepEqual(initial.routes.caseReview, {
    activeTab: '',
    conversationHidden: true,
    completionPending: false,
    voidPanelOpen: false,
    voidReason: '',
    voidReasonNote: '',
    voidPending: false,
    captureCollapsed: {},
    captureSearch: {},
    responsiblePartySearch: { query: '', people: [], status: 'idle' },
    saveStatus: 'saved',
    saveFailures: [],
    saveLongOutage: false,
    responsiblePartyBeforePick: null,
    actionFailure: null,
    sections: {},
    snapshot: null,
  });

  const loaded = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  assert.equal(loaded.routes.caseReview.activeTab, 'details');
  assert.equal(loaded.routes.caseReview.snapshot?.caseRow, caseRow);

  const saving = caseReviewReducer(loaded, {
    type: 'case/save-status-changed',
    status: 'saving',
  });
  assert.equal(saving.routes.caseReview.saveStatus, 'saving');

  const pending = caseReviewReducer(loaded, {
    type: 'case/completion-pending',
    pending: true,
  });
  assert.equal(pending.routes.caseReview.completionPending, true);
  assert.equal(
    caseReviewReducer(pending, {
      type: 'case/completion-pending',
      pending: true,
    }),
    pending,
    'an unchanged completion state is referentially stable'
  );
});

test('state: the Conversation panel starts collapsed on every load', () => {
  // The loader's snapshot carries no conversation-visibility field: the
  // reducer owns "collapsed on load", not the handover.
  const loadSnapshot = () => ({
    ...snapshot(),
    machine: { canToggleConversation: true },
  });

  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadSnapshot(),
  });
  assert.equal(state.routes.caseReview.conversationHidden, true);

  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });
  assert.equal(state.routes.caseReview.conversationHidden, false);

  // Loading again re-collapses the panel, whatever the reader had revealed.
  state = caseReviewReducer(state, {
    type: 'case/load-finished',
    snapshot: loadSnapshot(),
  });
  assert.equal(state.routes.caseReview.conversationHidden, true);
});

test('state: the Conversation opens on load when it is the only Section the viewer may see', () => {
  // A Responsible Party on a pre-reportable Case: every tabbed Section resolves
  // `hidden`, so the page has no tabs and the Conversation is the whole of it.
  // That viewer arrives from the Responsible Party dashboard's conversation
  // link, which since #790 opens the Case rather than a route of its own — a
  // collapsed panel behind no tabs would read as an empty Case.
  const allHidden = Object.fromEntries(
    Object.keys(snapshot().access).map((id) => [id, 'hidden'])
  );
  const loadSnapshot = (/** @type {any} */ access) => ({
    ...snapshot(),
    machine: { canToggleConversation: access.conversation !== 'hidden' },
    access,
  });

  const onlyConversation = caseReviewReducer(
    createInitialCaseReviewState(chrome),
    {
      type: 'case/load-finished',
      snapshot: loadSnapshot({ ...allHidden, conversation: 'read-only' }),
    }
  );
  assert.equal(onlyConversation.routes.caseReview.activeTab, '');
  assert.equal(onlyConversation.routes.caseReview.conversationHidden, false);

  // The negative the auto-open must not widen: no accessible Section at all
  // leaves the panel shut. `accessDenied` owns that page, and this reducer
  // must not be the thing that opens a thread to a role-less viewer.
  const nothing = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadSnapshot(allHidden),
  });
  assert.equal(nothing.routes.caseReview.conversationHidden, true);

  // And one visible tab is enough to restore the collapsed default.
  const withTabs = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadSnapshot({
      ...allHidden,
      details: 'read-only',
      conversation: 'read-only',
    }),
  });
  assert.equal(withTabs.routes.caseReview.activeTab, 'details');
  assert.equal(withTabs.routes.caseReview.conversationHidden, true);
});

test('On hold reducer: updates both hold fields in the loaded Case snapshot', () => {
  const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const placedOnHoldAt = '2026-07-23T09:30:00.000Z';

  const held = caseReviewReducer(loaded, {
    type: 'case/on-hold-changed',
    onHold: true,
    placedOnHoldAt,
  });
  assert.equal(held.routes.caseReview.snapshot?.caseRow?.onHold, true);
  assert.equal(
    held.routes.caseReview.snapshot?.caseRow?.placedOnHoldAt,
    placedOnHoldAt
  );

  const resumed = caseReviewReducer(held, {
    type: 'case/on-hold-changed',
    onHold: false,
    placedOnHoldAt: null,
  });
  assert.equal(resumed.routes.caseReview.snapshot?.caseRow?.onHold, false);
  assert.equal(
    resumed.routes.caseReview.snapshot?.caseRow?.placedOnHoldAt,
    null
  );
});

test('state: expanding a capture group preserves an override of a collapsed case-type default', () => {
  const initial = createInitialCaseReviewState(chrome);

  const expanded = caseReviewReducer(initial, {
    type: 'case/capture-group-toggled',
    questionId: 'q-needs',
    groupKey: 'customer-impact',
    collapsed: false,
  });

  assert.deepEqual(
    expanded.routes.caseReview.captureCollapsed['q-needs'],
    new Map([['customer-impact', false]])
  );
});

test('state: capture person search is held per failed Question and per field', () => {
  let state = createInitialCaseReviewState(chrome);
  state = caseReviewReducer(state, {
    type: 'case/capture-search-input',
    questionId: 'q1',
    fieldKey: 'attributedTo',
    query: 'Jane',
  });
  state = caseReviewReducer(state, {
    type: 'case/capture-search-input',
    questionId: 'q1',
    fieldKey: 'reviewedBy',
    query: 'Alex',
  });
  state = caseReviewReducer(state, {
    type: 'case/capture-search-results',
    questionId: 'q1',
    fieldKey: 'attributedTo',
    search: {
      query: 'Jane',
      people: [{ loginName: 'jsmith', displayName: 'Jane Smith' }],
      status: 'success',
    },
  });
  state = caseReviewReducer(state, {
    type: 'case/capture-search-input',
    questionId: 'q1',
    fieldKey: 'attributedTo',
    query: 'Janet',
  });

  assert.deepEqual(state.routes.caseReview.captureSearch, {
    q1: {
      attributedTo: {
        query: 'Janet',
        people: [{ loginName: 'jsmith', displayName: 'Jane Smith' }],
        status: 'idle',
      },
      reviewedBy: { query: 'Alex', people: [], status: 'idle' },
    },
  });

  for (const stale of [
    { questionId: 'q1', fieldKey: 'attributedTo', query: 'Ja' },
    { questionId: 'q1', fieldKey: 'unknown', query: 'Jane' },
    { questionId: 'q2', fieldKey: 'attributedTo', query: 'Jane' },
  ]) {
    for (const status of /** @type {const} */ (['success', 'error'])) {
      assert.equal(
        caseReviewReducer(state, {
          type: 'case/capture-search-results',
          questionId: stale.questionId,
          fieldKey: stale.fieldKey,
          search: { query: stale.query, people: [], status },
        }),
        state,
        'an outcome the Reviewer has typed past is dropped'
      );
    }
  }

  const cleared = caseReviewReducer(state, {
    type: 'case/capture-search-cleared',
    questionId: 'q1',
    fieldKey: 'attributedTo',
  });
  assert.deepEqual(cleared.routes.caseReview.captureSearch, {
    q1: { reviewedBy: { query: 'Alex', people: [], status: 'idle' } },
  });
  for (const absent of [
    { questionId: 'q1', fieldKey: 'attributedTo' },
    { questionId: 'missing', fieldKey: 'attributedTo' },
  ]) {
    assert.equal(
      caseReviewReducer(cleared, {
        type: 'case/capture-search-cleared',
        ...absent,
      }),
      cleared,
      'clearing a search that is not open changes nothing'
    );
  }
});

/**
 * Mount the shipped Issues panel over a Case Type whose capture groups declare
 * a `person` field, with a Reviewer who may edit the tab and the Case load left
 * pending, so the person search is exercised only through the route's public
 * render/start seams.
 *
 * @param {(query: string) => Promise<any[]>} searchPeople
 */
function renderCaptureSearchRoute(searchPeople) {
  const failedSnapshot = snapshot();
  failedSnapshot.catalogue[0].failureValues = ['No'];
  failedSnapshot.answers = { q1: { value: 'No' } };
  failedSnapshot.caseRow = {
    ...failedSnapshot.caseRow,
    answers: failedSnapshot.answers,
  };
  failedSnapshot.config.captureGroups = [
    {
      key: 'blame',
      label: 'Blame',
      fields: [{ key: 'attributedTo', label: 'Attributed to', type: 'person' }],
    },
  ];
  failedSnapshot.machine = {
    canEditIssues: true,
    canToggleConversation: false,
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: failedSnapshot,
  });
  state = caseReviewReducer(state, { type: 'case/tab-selected', id: 'issues' });
  const never = new Promise(() => {});
  const client = /** @type {any} */ ({
    getCase: () => never,
    getCurrentUser: async () => chrome.currentUser,
    getBankVersion: async () => null,
    resolveUsers: async () => ({}),
    searchPeople,
  });
  const saveQueue = new SaveQueue(client, { debounceMs: 0 });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    /** @type {any} */ ({ client, saveQueue, chrome })
  );
  const container = document.createElement('main');
  let active = true;
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen() {},
    isActive: () => active,
  };
  slice.render(container, state, tools);
  const teardown = slice.start(tools);
  return {
    container,
    dispose() {
      active = false;
      teardown?.();
    },
    get state() {
      return state;
    },
  };
}

test('route: a person capture field searches, records the person, and closes its search', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {string[]} */
  const searches = [];
  const route = renderCaptureSearchRoute(async (query) => {
    searches.push(query);
    return [{ loginName: 'jsmith', displayName: 'Jane Smith' }];
  });

  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Attributed to',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.query,
    'Jane'
  );

  t.mock.timers.tick(200);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(searches, ['Jane']);

  fireEvent(
    getByRole(route.container, 'option', { name: /Jane Smith/ }),
    'click'
  );
  assert.deepEqual(
    route.state.routes.caseReview.snapshot?.answers.q1.capture,
    { attributedTo: { loginName: 'jsmith', displayName: 'Jane Smith' } },
    'the chosen person is recorded on the Answer'
  );
  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo,
    undefined,
    'choosing someone closes the search that found them'
  );
  assert.equal(
    getByRole(route.container, 'button', { name: 'Clear Attributed to' })
      .tagName,
    'BUTTON'
  );
  route.dispose();
});

/**
 * Mount the shipped Issues panel with the Case-level Responsible Party picker
 * editable, so the field is exercised only through the route's public
 * render/start seams. The queue is real and un-debounced, so a selection can be
 * followed all the way to the PATCH.
 *
 * @param {(query: string) => Promise<any[]>} searchPeople
 * @param {string} [responsibleParty]
 */
function renderResponsiblePartyRoute(
  searchPeople,
  responsibleParty = '',
  configOverrides = {}
) {
  const editableSnapshot = snapshot();
  Object.assign(editableSnapshot.config, configOverrides);
  // The picker only appears once a failure has been decided as needing
  // remediation, so the Case is put in that state before the tab is opened.
  editableSnapshot.catalogue[0].failureValues = ['No'];
  editableSnapshot.answers = {
    q1: { value: 'No', remediationRequired: 'yes' },
  };
  editableSnapshot.caseRow = {
    ...editableSnapshot.caseRow,
    responsibleParty,
  };
  editableSnapshot.machine = {
    canEditIssues: true,
    canToggleConversation: false,
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: editableSnapshot,
  });
  state = caseReviewReducer(state, { type: 'case/tab-selected', id: 'issues' });
  const never = new Promise(() => {});
  /** @type {any[]} */
  const patches = [];
  const client = /** @type {any} */ ({
    getCase: () => never,
    getCurrentUser: async () => chrome.currentUser,
    getBankVersion: async () => null,
    resolveUsers: async () => ({}),
    searchPeople,
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      return { ok: true, status: 200, data: { ...caseRow, ...fields } };
    },
  });
  const saveQueue = new SaveQueue(client, { debounceMs: 0 });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    /** @type {any} */ ({ client, saveQueue, chrome })
  );
  const container = document.createElement('main');
  let active = true;
  /** @type {any[]} */
  const actions = [];
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      actions.push(action);
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen() {},
    isActive: () => active,
  };
  slice.render(container, state, tools);
  const teardown = slice.start(tools);
  return {
    container,
    patches,
    actions,
    dispose() {
      active = false;
      teardown?.();
    },
    get state() {
      return state;
    },
  };
}

test('state: the Case-level Responsible Party search is one query, not one per Question', () => {
  let state = createInitialCaseReviewState(chrome);
  state = caseReviewReducer(state, {
    type: 'case/responsible-party-search-input',
    query: 'Jane',
  });
  assert.deepEqual(state.routes.caseReview.responsiblePartySearch, {
    query: 'Jane',
    people: [],
    status: 'idle',
  });

  const found = caseReviewReducer(state, {
    type: 'case/responsible-party-search-results',
    search: {
      query: 'Jane',
      people: [{ loginName: 'jsmith', displayName: 'Jane Smith' }],
      status: 'success',
    },
  });
  assert.deepEqual(found.routes.caseReview.responsiblePartySearch, {
    query: 'Jane',
    people: [{ loginName: 'jsmith', displayName: 'Jane Smith' }],
    status: 'success',
  });

  for (const status of /** @type {const} */ (['success', 'error'])) {
    assert.equal(
      caseReviewReducer(found, {
        type: 'case/responsible-party-search-results',
        search: { query: 'Jan', people: [], status },
      }),
      found,
      'an outcome for a query the Reviewer has typed past must not re-render'
    );
  }

  const typedAgain = caseReviewReducer(found, {
    type: 'case/responsible-party-search-input',
    query: 'Janet',
  });
  assert.deepEqual(typedAgain.routes.caseReview.responsiblePartySearch, {
    query: 'Janet',
    people: [{ loginName: 'jsmith', displayName: 'Jane Smith' }],
    status: 'idle',
  });

  const blank = caseReviewReducer(typedAgain, {
    type: 'case/responsible-party-search-input',
    query: '  ',
  });
  assert.deepEqual(blank.routes.caseReview.responsiblePartySearch, {
    query: '  ',
    people: [],
    status: 'idle',
  });

  const cleared = caseReviewReducer(blank, {
    type: 'case/responsible-party-search-cleared',
  });
  assert.deepEqual(cleared.routes.caseReview.responsiblePartySearch, {
    query: '',
    people: [],
    status: 'idle',
  });
  assert.equal(
    caseReviewReducer(cleared, {
      type: 'case/responsible-party-search-cleared',
    }),
    cleared,
    'clearing a search that is already empty must not re-render'
  );

  // A failed search holds no people and, once the box is emptied, no query
  // either — so without the status the clear would read as already-cleared and
  // the failure message would stay on screen.
  const failed = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/responsible-party-search-results',
    search: { query: '', people: [], status: 'error' },
  });
  assert.equal(
    caseReviewReducer(failed, { type: 'case/responsible-party-search-cleared' })
      .routes.caseReview.responsiblePartySearch.status,
    'idle',
    'clearing an errored empty search returns it to idle'
  );
});

test('state: setting the Responsible Party advances the Case Row and leaves the access matrix alone', () => {
  // The matrix is a load-time evaluation: it is built from the row the load
  // handed over, and every `can*` getter reads that frozen copy. Re-deriving it
  // from an optimistic edit would change the permission surface mid-session.
  const loaded = snapshot();
  loaded.caseRow = { ...loaded.caseRow, responsibleParty: '' };
  loaded.machine = { canEditIssues: true };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loaded,
  });

  const set = caseReviewReducer(state, {
    type: 'case/responsible-party-changed',
    loginName: 'jsmith',
    displayName: 'John Smith',
  });
  assert.equal(
    set.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    'jsmith'
  );
  assert.equal(
    set.routes.caseReview.snapshot?.caseRow?.responsiblePartyDisplayName,
    'John Smith',
    'the person just chosen is named on the spot, not on the next read'
  );
  assert.equal(
    set.routes.caseReview.snapshot?.machine,
    loaded.machine,
    'the machine the load built is the machine the page keeps'
  );
  assert.equal(
    caseReviewReducer(set, {
      type: 'case/responsible-party-changed',
      loginName: 'jsmith',
      displayName: 'John Smith',
    }),
    set,
    're-selecting the same person must not re-render'
  );
});

test('state: clearing the Responsible Party removes its display name and preserves the snapshot machine', () => {
  const loaded = snapshot();
  loaded.caseRow = {
    ...loaded.caseRow,
    responsibleParty: 'jsmith',
    responsiblePartyDisplayName: 'John Smith',
  };
  loaded.machine = { canEditIssues: true, marker: 'same machine' };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loaded,
  });

  const cleared = caseReviewReducer(state, {
    type: 'case/responsible-party-cleared',
  });
  assert.equal(
    cleared.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    ''
  );
  assert.equal(
    cleared.routes.caseReview.snapshot?.caseRow?.responsiblePartyDisplayName,
    undefined
  );
  assert.equal(cleared.routes.caseReview.snapshot?.machine, loaded.machine);
  assert.equal(
    caseReviewReducer(cleared, { type: 'case/responsible-party-cleared' }),
    cleared,
    'clearing an absent party is a no-op'
  );

  loaded.machine = { canEditIssues: false };
  const readOnlyState = caseReviewReducer(
    createInitialCaseReviewState(chrome),
    { type: 'case/load-finished', snapshot: loaded }
  );
  assert.equal(
    caseReviewReducer(readOnlyState, {
      type: 'case/responsible-party-cleared',
    }),
    readOnlyState,
    'read-only Cases do not clear their stored party'
  );
});

test('the reducer refuses a Section write naming the Responsible Party', () => {
  // The field has its own action and its own writer precisely because a
  // Section's write seam would be the wrong path for a value that resolves a
  // Role: access resolution matches it against the current user, from the copy
  // of the row it was built with at load.
  const loaded = snapshot();
  loaded.caseRow = { ...loaded.caseRow, responsibleParty: '' };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loaded,
  });

  assert.equal(
    caseReviewReducer(state, {
      type: 'case/section-write',
      section: 'notes',
      field: 'responsibleParty',
      value: 'jsmith',
    }),
    state
  );
});

test('route: the Responsible Party search is debounced and its choice is persisted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {string[]} */
  const searches = [];
  const route = renderResponsiblePartyRoute(async (query) => {
    searches.push(query);
    return [{ loginName: 'jsmith', displayName: 'Jane Smith' }];
  });
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  input.value = 'Ja';
  fireEvent(input, 'input');
  const retyped = getByRole(route.container, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  retyped.value = 'Jane';
  fireEvent(retyped, 'input');
  assert.equal(
    route.state.routes.caseReview.responsiblePartySearch.query,
    'Jane'
  );
  assert.equal(
    route.state.routes.caseReview.responsiblePartySearch.status,
    'idle'
  );

  t.mock.timers.tick(199);
  assert.deepEqual(searches, []);
  t.mock.timers.tick(1);
  assert.equal(
    route.state.routes.caseReview.responsiblePartySearch.status,
    'loading'
  );
  assert.equal(pickerStatusText(route.container), 'Searching…');
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(searches, ['Jane']);

  fireEvent(
    getByRole(route.container, 'option', { name: /Jane Smith/ }),
    'click'
  );
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    'jsmith'
  );
  assert.deepEqual(route.state.routes.caseReview.responsiblePartySearch, {
    query: '',
    people: [],
    status: 'idle',
  });
  t.mock.timers.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(route.patches, [{ responsibleParty: 'jsmith' }]);
  route.dispose();
});

test('route: clearing the chosen Responsible Party persists nobody and keeps the picker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderResponsiblePartyRoute(async () => [], 'jsmith');
  const panel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );
  assert.ok(panel);

  fireEvent(
    getByRole(panel, 'button', { name: 'Clear Responsible Party' }),
    'click'
  );
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    ''
  );
  assert.deepEqual(
    route.actions.filter(
      (action) => action.type === 'case/responsible-party-cleared'
    ),
    [{ type: 'case/responsible-party-cleared' }]
  );
  t.mock.timers.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(route.patches, [{ responsibleParty: '' }]);

  const after = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );
  assert.ok(
    getByRole(after, 'combobox', {
      name: 'Search people for Responsible Party',
    }),
    'remediation is still required, so a new Party can be named'
  );
  assert.equal(
    queryByRole(after, 'button', { name: 'Clear Responsible Party' }),
    null
  );
  route.dispose();
});

test('route: withdrawing the last remediation decision clears the party and resets its search', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {(people: any[]) => void} */
  let resolveSearch = () => {};
  const route = renderResponsiblePartyRoute(
    () => new Promise((resolve) => (resolveSearch = resolve)),
    'jsmith'
  );
  const panel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );
  assert.ok(panel);

  const input = getByRole(panel, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  assert.equal(
    route.state.routes.caseReview.responsiblePartySearch.status,
    'loading'
  );

  fireEvent(getByRole(panel, 'radio', { name: 'No' }), 'change');
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    ''
  );
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow
      ?.responsiblePartyDisplayName,
    undefined
  );
  assert.deepEqual(route.state.routes.caseReview.responsiblePartySearch, {
    query: '',
    people: [],
    status: 'idle',
  });
  assert.deepEqual(
    route.actions.filter(
      (action) => action.type === 'case/responsible-party-cleared'
    ),
    [{ type: 'case/responsible-party-cleared' }]
  );
  t.mock.timers.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    route.patches.some(
      (fields) => fields.answers?.q1?.remediationRequired === 'no'
    ),
    true,
    'the Answer edit is queued'
  );
  assert.equal(
    route.patches.some((fields) => fields.responsibleParty === ''),
    true,
    'the Responsible Party clear is queued'
  );

  resolveSearch([{ loginName: 'jsmith', displayName: 'Jane Smith' }]);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(route.state.routes.caseReview.responsiblePartySearch, {
    query: '',
    people: [],
    status: 'idle',
  });

  const yesPanel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );
  fireEvent(getByRole(yesPanel, 'radio', { name: 'Yes' }), 'change');
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    ''
  );
  assert.equal(
    getByRole(yesPanel, 'combobox', {
      name: 'Search people for Responsible Party',
    }).value,
    ''
  );
  route.dispose();
});

test('route: withdrawing remediation with no stored party resets active and late search without queuing a clear', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {(people: any[]) => void} */
  let resolveSearch = () => {};
  const route = renderResponsiblePartyRoute(
    () => new Promise((resolve) => (resolveSearch = resolve)),
    ''
  );
  const panel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );

  const input = getByRole(panel, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  assert.equal(
    route.state.routes.caseReview.responsiblePartySearch.status,
    'loading'
  );

  fireEvent(getByRole(panel, 'radio', { name: 'No' }), 'change');
  assert.deepEqual(route.state.routes.caseReview.responsiblePartySearch, {
    query: '',
    people: [],
    status: 'idle',
  });
  assert.deepEqual(
    route.actions.filter(
      (action) => action.type === 'case/responsible-party-cleared'
    ),
    []
  );
  resolveSearch([{ loginName: 'jsmith', displayName: 'Jane Smith' }]);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(route.state.routes.caseReview.responsiblePartySearch, {
    query: '',
    people: [],
    status: 'idle',
  });

  const yesPanel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );
  fireEvent(getByRole(yesPanel, 'radio', { name: 'Yes' }), 'change');
  assert.equal(
    getByRole(yesPanel, 'combobox', {
      name: 'Search people for Responsible Party',
    }).value,
    ''
  );
  t.mock.timers.tick(1);
  assert.equal(
    route.patches.some((fields) => Object.hasOwn(fields, 'responsibleParty')),
    false
  );
  route.dispose();
});

test('route: selecting a party before an Answer becomes passing still clears it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderResponsiblePartyRoute(
    async () => [{ loginName: 'jsmith', displayName: 'Jane Smith' }],
    ''
  );

  const issuesPanel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.id === 'case-panel-issues'
  );
  const input = getByRole(issuesPanel, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  await Promise.resolve();
  await Promise.resolve();
  fireEvent(getByRole(issuesPanel, 'option', { name: /Jane Smith/ }), 'click');
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    'jsmith'
  );

  fireEvent(getByRole(route.container, 'tab', { name: 'Review' }), 'click');
  fireEvent(answerOption(route.container, 'q1', 'Yes'), 'change');

  assert.equal(
    route.state.routes.caseReview.snapshot?.answers.q1?.value,
    'Yes'
  );
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    ''
  );
  assert.deepEqual(
    route.actions.filter(
      (action) => action.type === 'case/responsible-party-cleared'
    ),
    [{ type: 'case/responsible-party-cleared' }]
  );
  route.dispose();
});

test('route: a Party set at creation is read-only and survives withdrawing the last remediation decision', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderResponsiblePartyRoute(async () => [], 'jsmith', {
    responsiblePartySetBy: 'creation',
  });
  const issuesPanel = () =>
    queryAllByRole(route.container, 'tabpanel').find(
      (candidate) => candidate.id === 'case-panel-issues'
    );
  const assertReadOnly = () => {
    const panel = issuesPanel();
    assert.equal(
      findByClass(panel, 'cora-responsible-party-value').textContent,
      'Responsible Party: jsmith'
    );
    assert.equal(
      queryByRole(panel, 'combobox', {
        name: 'Search people for Responsible Party',
      }),
      null
    );
    assert.equal(
      queryByRole(panel, 'button', { name: 'Clear Responsible Party' }),
      null
    );
  };
  assertReadOnly();

  fireEvent(getByRole(issuesPanel(), 'radio', { name: 'No' }), 'change');
  assertReadOnly();
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
    'jsmith'
  );
  t.mock.timers.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(
    route.patches.flatMap((fields) => Object.keys(fields)),
    ['answers']
  );
  route.dispose();
});

test('action: a Party set at creation cannot be chosen or cleared', async () => {
  const log = /** @type {any[]} */ ([]);
  await withFixtureSections(async () => {
    const { registerSectionPlugin } =
      await import('../src/sections/registry.js');
    registerSectionPlugin(
      /** @type {any} */ ({
        id: 'grabsActions',
        tab: true,
        tabOrder: 99,
        defaultLabels: { tab: 'Grabs', heading: 'Grabs' },
        evaluateAccess: () => 'edit',
        view: (/** @type {any} */ { actions }) => {
          log.push(actions);
          return null;
        },
      })
    );
    const enqueued = /** @type {string[]} */ ([]);
    const reviewSnapshot = snapshot();
    reviewSnapshot.config.responsiblePartySetBy = 'creation';
    reviewSnapshot.caseRow = {
      ...reviewSnapshot.caseRow,
      responsibleParty: 'jsmith',
    };
    reviewSnapshot.machine = { canEditIssues: true };
    reviewSnapshot.access.grabsActions = 'edit';
    let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: reviewSnapshot,
    });
    state = caseReviewReducer(state, {
      type: 'case/tab-selected',
      id: 'grabsActions',
    });
    const route = renderShippedState(state, {
      saveQueue: {
        enqueue: (/** @type {string} */ _id, /** @type {string} */ field) =>
          enqueued.push(field),
      },
    });
    const actions = log.at(-1);
    actions.selectResponsibleParty({
      loginName: 'other',
      displayName: 'Other Person',
    });
    actions.clearResponsibleParty();

    assert.equal(
      route.state.routes.caseReview.snapshot?.caseRow?.responsibleParty,
      'jsmith'
    );
    assert.deepEqual(enqueued, []);
    assert.deepEqual(route.actions, []);
    route.dispose?.();
  });
});

test('route: disposal drops a pending Responsible Party search', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {string[]} */
  const searches = [];
  const route = renderResponsiblePartyRoute(async (query) => {
    searches.push(query);
    return [];
  });
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  input.value = 'Never sent';
  fireEvent(input, 'input');
  route.dispose();
  t.mock.timers.tick(200);

  assert.deepEqual(searches, []);
});

/**
 * What the picker says beneath the box: an empty string when it makes no
 * claim; the status line itself is always present.
 * @param {any} container
 */
function pickerStatusText(container) {
  return container.querySelector('.cora-people-picker-status').textContent;
}

/** @param {any} container */
function pickerOptionCount(container) {
  return queryAllByRole(container, 'option').length;
}

test('route: a capture search still in flight says so and offers nothing', (t) => {
  // Only directory results are selectable, and loading makes that boundary
  // explicit once the debounced request has started.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderCaptureSearchRoute(() => new Promise(() => {}));
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Attributed to',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');

  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.status,
    'idle'
  );
  assert.equal(pickerOptionCount(route.container), 0);
  assert.equal(pickerStatusText(route.container), '');

  t.mock.timers.tick(200);
  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.status,
    'loading'
  );
  assert.equal(pickerStatusText(route.container), 'Searching…');
  route.dispose();
});

test('route: a capture search the directory answers with nobody says no matches', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderCaptureSearchRoute(async () => []);
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Attributed to',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.status,
    'success'
  );
  assert.equal(pickerOptionCount(route.container), 0);
  assert.equal(pickerStatusText(route.container), 'No matches');
  route.dispose();
});

test('route: a capture search that fails is named as a failure and offers nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderCaptureSearchRoute(async () => {
    throw new Error('HTTP Error: 400');
  });
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Attributed to',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.status,
    'error'
  );
  assert.equal(pickerOptionCount(route.container), 0);
  assert.equal(
    pickerStatusText(route.container),
    'Directory search is unavailable'
  );
  route.dispose();
});

test('route: a failure for a query the Reviewer has typed past leaves the open search alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {Array<{ query: string, reject: (reason: any) => void }>} */
  const pending = [];
  const route = renderCaptureSearchRoute(
    (query) =>
      new Promise((_resolve, reject) => pending.push({ query, reject }))
  );
  const field = () =>
    getByRole(route.container, 'combobox', {
      name: 'Search people for Attributed to',
    });

  const first = field();
  first.value = 'Ja';
  fireEvent(first, 'input');
  t.mock.timers.tick(200);

  const second = field();
  second.value = 'Jane';
  fireEvent(second, 'input');

  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.status,
    'idle',
    'a retyped query waits through its debounce before showing loading'
  );
  t.mock.timers.tick(200);

  pending[0].reject(new Error('HTTP Error: 400'));
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(
    route.state.routes.caseReview.captureSearch.q1.attributedTo.status,
    'loading',
    'the search the Reviewer is waiting on is untouched'
  );
  assert.equal(pickerStatusText(route.container), 'Searching…');
  route.dispose();
});

test('route: a failure arriving after the mount ends changes nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {Array<(reason: any) => void>} */
  const rejecters = [];
  const route = renderCaptureSearchRoute(
    () => new Promise((_resolve, reject) => rejecters.push(reject))
  );
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Attributed to',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  const before = route.state;

  route.dispose();
  rejecters[0](new Error('HTTP Error: 400'));
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(route.state, before);
});

test('route: a failed Responsible Party search is named as a failure and offers nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const route = renderResponsiblePartyRoute(async () => {
    throw new Error('HTTP Error: 400');
  });
  const input = getByRole(route.container, 'combobox', {
    name: 'Search people for Responsible Party',
  });
  input.value = 'Jane';
  fireEvent(input, 'input');
  t.mock.timers.tick(200);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(
    route.state.routes.caseReview.responsiblePartySearch.status,
    'error'
  );
  assert.equal(pickerOptionCount(route.container), 0);
  assert.equal(
    pickerStatusText(route.container),
    'Directory search is unavailable'
  );
  route.dispose();
});

test('state: tab selection is store-owned and rejects hidden Sections', () => {
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'notes',
  });
  assert.equal(state.routes.caseReview.activeTab, 'notes');

  const unchanged = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'remediation',
  });
  assert.equal(unchanged, state, 'hidden Section cannot become active');
});

test('route: the conversation host is a direct child the scoped popover CSS can target', () => {
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const { container } = renderShippedState(state);
  const root = container.querySelector('.cora-case-review');
  assert.ok(root, 'the case-review root is rendered');
  assert.equal(root.getAttribute('data-conversation-mode'), 'popover');
  // The popover/sidebar CSS selects
  // `.cora-case-review[data-conversation-mode='…'] > .cora-case-review__conversation`.
  // The conversation host must therefore carry that class and be a *direct*
  // child of the root, else it renders inline instead of as a floating panel.
  const conversation = container.querySelector(
    '.cora-case-review__conversation'
  );
  assert.ok(conversation, 'conversation host carries the scoped class');
  assert.equal(
    conversation.parentNode,
    root,
    'conversation host is a direct child of the root'
  );
});

test('route: mounting over a previous route’s leftover DOM keeps the conversation host live', () => {
  const toggleSnapshot = snapshot();
  toggleSnapshot.machine = {
    ...toggleSnapshot.machine,
    canToggleConversation: true,
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: toggleSnapshot,
  });
  // The router does not clear the container between routes; the incoming
  // route's first render replaces whatever the previous page left behind.
  // Seed a tree render() would happily patch in place (a div of divs, the
  // same shape as the case shell) so node reuse is exercised.
  const rendered = renderShippedState(state, {}, (container) => {
    const leftover = document.createElement('div');
    for (let i = 0; i < 5; i += 1) {
      leftover.appendChild(document.createElement('div'));
    }
    container.appendChild(leftover);
  });
  const { container } = rendered;
  const conversation = /** @type {any} */ (
    container.querySelector('.cora-case-review__conversation')
  );
  assert.ok(conversation, 'conversation host is rendered into the container');
  assert.equal(
    conversation.hidden,
    true,
    'the in-document conversation host starts hidden'
  );

  rendered.dispatch({ type: 'case/conversation-toggled' });
  assert.equal(
    conversation.hidden,
    false,
    'toggling reveals the same in-document conversation host'
  );
  assert.ok(
    conversation.querySelector('.cora-conversation-panel'),
    'the in-document conversation host receives the panel content'
  );
});

test('route: the conversation panel’s close control hides the panel and returns focus to the toggle', () => {
  const toggleSnapshot = snapshot();
  toggleSnapshot.machine = {
    ...toggleSnapshot.machine,
    canToggleConversation: true,
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: toggleSnapshot,
  });
  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });
  const view = renderShippedState(state);
  const conversation = /** @type {any} */ (
    view.container.querySelector('.cora-case-review__conversation')
  );
  assert.equal(conversation.hidden, false, 'the panel opens');

  const close = getByRole(view.container, 'button', {
    name: 'Close conversation panel',
  });
  fireEvent(close, 'click');

  assert.equal(conversation.hidden, true, 'the close control hides the host');
  assert.equal(
    document.activeElement,
    view.container.querySelector('.cora-conversation-toggle-btn'),
    'focus returns to the header toggle'
  );
});

test('route: Appeal renders directly from store state without legacy controller wiring', () => {
  const appealSnapshot = snapshot();
  appealSnapshot.access = {
    ...appealSnapshot.access,
    appealRequest: 'edit',
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: appealSnapshot,
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'appealRequest',
  });

  const { container } = renderShippedState(state);
  const panel = queryAllByRole(container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealRequest'
  );
  assert.ok(panel);
  assert.equal(panel.querySelectorAll('.cora-appeal').length, 1);
  assert.equal(
    getByRole(panel, 'button', { name: 'Raise Appeal' }).textContent,
    'Raise Appeal'
  );
});

test('route: configured Journey Owner and alternative Manager raisers reach the converted Appeal surface', () => {
  const configurations = [
    {
      label: 'Complaints Journey Owner',
      config: complaintsConfig,
      roles:
        /** @type {import('../src/services/section-access.js').Role[]} */ ([
          'journeyOwner',
        ]),
    },
    {
      label: 'alternative Responsible Party Manager',
      config: {
        ...complaintsConfig,
        appeal: {
          raisedBy: /** @type {const} */ ('responsiblePartyManager'),
        },
      },
      roles:
        /** @type {import('../src/services/section-access.js').Role[]} */ ([
          'responsiblePartyManager',
        ]),
    },
  ];

  for (const { label, config, roles } of configurations) {
    const appealSnapshot = snapshot();
    appealSnapshot.caseRow = {
      ...appealSnapshot.caseRow,
      status: 'Completed',
    };
    appealSnapshot.access = {
      ...appealSnapshot.access,
      appealRequest: matrixMode(
        'appealRequest',
        roles[0],
        appealSnapshot.caseRow,
        config
      ),
    };
    let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: appealSnapshot,
    });
    state = caseReviewReducer(state, {
      type: 'case/tab-selected',
      id: 'appealRequest',
    });

    const { container } = renderShippedState(state);
    const panel = queryAllByRole(container, 'tabpanel').find(
      (candidate) => candidate.getAttribute('id') === 'case-panel-appealRequest'
    );
    assert.ok(panel, label);
    assert.equal(
      getByRole(panel, 'button', { name: 'Raise Appeal' }).textContent,
      'Raise Appeal',
      label
    );
  }
});

test('route: raising an Appeal persists through the store-owned panel', () => {
  const appealSnapshot = snapshot();
  appealSnapshot.access = {
    ...appealSnapshot.access,
    appealRequest: 'edit',
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: appealSnapshot,
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'appealRequest',
  });
  /** @type {Array<{id: string, fields: any}>} */
  const writes = [];
  const { container } = renderShippedState(state, {
    saveQueue: {
      enqueueFields(/** @type {string} */ id, /** @type {any} */ fields) {
        writes.push({ id, fields });
      },
    },
  });
  const panel = queryAllByRole(container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealRequest'
  );
  assert.ok(panel);
  getByRole(panel, 'textbox', { name: 'Appeal rationale' }).value =
    'The result is wrong.';
  fireEvent(getByRole(panel, 'button', { name: 'Raise Appeal' }), 'click');

  assert.equal(writes.length, 1);
  assert.equal(writes[0].fields.appeals[0].state, 'raised');
  assert.equal(writes[0].fields.hasOpenAppeal, true);
});

test('route: a raised Appeal is resolvable in the same mount from the store-owned Case Row', () => {
  const appealSnapshot = snapshot();
  appealSnapshot.caseRow = {
    ...appealSnapshot.caseRow,
    status: 'Completed',
    outcomeAtCompletion: 'fail',
    appeals: [],
  };
  appealSnapshot.access = {
    ...appealSnapshot.access,
    appealRequest: 'edit',
    appealReview: 'edit',
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: appealSnapshot,
  });
  /** @type {Array<{id: string, fields: any}>} */
  const writes = [];
  const route = renderShippedState(state, {
    saveQueue: {
      enqueueFields(/** @type {string} */ id, /** @type {any} */ fields) {
        writes.push({ id, fields });
      },
    },
  });

  fireEvent(getByRole(route.container, 'tab', { name: 'Appeal' }), 'click');
  const raisePanel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealRequest'
  );
  assert.ok(raisePanel);
  getByRole(raisePanel, 'textbox', { name: 'Appeal rationale' }).value =
    'The result is wrong.';
  fireEvent(getByRole(raisePanel, 'button', { name: 'Raise Appeal' }), 'click');
  assert.equal(writes.length, 1);
  const raisedId = writes[0].fields.appeals[0].id;

  // The Appeal exists only in the store now. Resolving it in the same mount is
  // the read-back that would fail if the loader still held a competing copy —
  // and the proof the loader's copy is not needed.
  fireEvent(
    getByRole(route.container, 'tab', { name: 'Appeal Review' }),
    'click'
  );
  const reviewPanel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealReview'
  );
  assert.ok(reviewPanel);
  getByRole(reviewPanel, 'radio', { name: 'Reject' }).checked = true;
  getByRole(reviewPanel, 'textbox', { name: 'Resolution rationale' }).value =
    'The original outcome stands.';
  fireEvent(
    getByRole(reviewPanel, 'button', { name: 'Resolve Appeal' }),
    'click'
  );

  assert.equal(writes.length, 2);
  assert.equal(writes[1].fields.appeals[0].id, raisedId);
  assert.equal(writes[1].fields.appeals[0].state, 'resolved');
  assert.equal(
    route.state.routes.caseReview.snapshot?.caseRow?.appeals?.[0].state,
    'resolved'
  );
});

test('route: Appeal action remains live after switching from another tab', () => {
  const appealSnapshot = snapshot();
  appealSnapshot.caseRow = { ...appealSnapshot.caseRow, appeals: [] };
  appealSnapshot.access = {
    ...appealSnapshot.access,
    appealRequest: 'edit',
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: appealSnapshot,
  });
  /** @type {Array<{id: string, fields: any}>} */
  const writes = [];
  const route = renderShippedState(state, {
    saveQueue: {
      enqueueFields(/** @type {string} */ id, /** @type {any} */ fields) {
        writes.push({ id, fields });
      },
    },
  });

  fireEvent(getByRole(route.container, 'tab', { name: 'Appeal' }), 'click');
  const panel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealRequest'
  );
  assert.ok(panel);
  getByRole(panel, 'textbox', { name: 'Appeal rationale' }).value =
    'The result is wrong.';
  const raise = getByRole(panel, 'button', { name: 'Raise Appeal' });
  fireEvent(raise, 'click');

  assert.equal(writes.length, 1);
});

test('route: Controls resolves an Appeal and amends an Outcome through state-derived edit access', () => {
  const controlsSnapshot = snapshot();
  controlsSnapshot.caseRow = {
    ...controlsSnapshot.caseRow,
    status: 'Completed',
    outcomeAtCompletion: 'fail',
    appeals: [
      {
        id: 'appeal-1',
        appellant: 'u2',
        at: '2026-07-19T10:00:00Z',
        rationale: 'Wrong result.',
        state: 'raised',
      },
    ],
  };
  controlsSnapshot.access = {
    ...controlsSnapshot.access,
    appealReview: 'edit',
    amendOutcome: 'edit',
  };
  controlsSnapshot.config.outcomeOptions = [
    { id: 'pass', wording: 'Pass', severity: 0 },
    { id: 'fail', wording: 'Fail', severity: 100 },
  ];
  /** @type {Array<{id: string, fields: any}>} */
  const fieldWrites = [];
  const saveQueue = {
    enqueue() {},
    enqueueFields(/** @type {string} */ id, /** @type {any} */ fields) {
      fieldWrites.push({ id, fields });
    },
  };

  let reviewState = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: controlsSnapshot,
  });
  reviewState = caseReviewReducer(reviewState, {
    type: 'case/tab-selected',
    id: 'appealReview',
  });
  const review = renderShippedState(reviewState, { saveQueue });
  const reviewPanel = queryAllByRole(review.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealReview'
  );
  assert.ok(reviewPanel);
  getByRole(reviewPanel, 'radio', { name: 'Agree' }).checked = true;
  getByRole(reviewPanel, 'textbox', { name: 'Resolution rationale' }).value =
    'Agreed.';
  getByRole(reviewPanel, 'combobox', { name: 'Amended outcome' }).value =
    'pass';
  getByRole(reviewPanel, 'textbox', {
    name: 'Amendment justification',
  }).value = 'Corrected.';
  fireEvent(
    getByRole(reviewPanel, 'button', { name: 'Resolve Appeal' }),
    'click'
  );
  assert.equal(fieldWrites[0].fields.amendedOutcome.fromAppealId, 'appeal-1');

  controlsSnapshot.caseRow.appeals = [];
  let amendState = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: controlsSnapshot,
  });
  amendState = caseReviewReducer(amendState, {
    type: 'case/tab-selected',
    id: 'amendOutcome',
  });
  const amend = renderShippedState(amendState, { saveQueue });
  const amendPanel = queryAllByRole(amend.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-amendOutcome'
  );
  assert.ok(amendPanel);
  getByRole(amendPanel, 'combobox', { name: 'Amended outcome' }).value = 'fail';
  getByRole(amendPanel, 'combobox', { name: 'Amendment reason' }).value =
    'qa-check';
  getByRole(amendPanel, 'textbox', {
    name: 'Amendment justification',
  }).value = 'Reconsidered.';
  fireEvent(
    getByRole(amendPanel, 'button', { name: 'Amend Outcome' }),
    'click'
  );
  assert.equal(fieldWrites[1].fields.amendedOutcome.outcome, 'fail');
});

test('route: Appeal Review action remains live after switching from another tab', () => {
  const controlsSnapshot = snapshot();
  controlsSnapshot.caseRow = {
    ...controlsSnapshot.caseRow,
    status: 'Completed',
    outcomeAtCompletion: 'fail',
    appeals: [
      {
        id: 'appeal-1',
        appellant: 'u2',
        at: '2026-07-19T10:00:00Z',
        rationale: 'Wrong result.',
        state: 'raised',
      },
    ],
  };
  controlsSnapshot.access = {
    ...controlsSnapshot.access,
    appealReview: 'edit',
    amendOutcome: 'edit',
  };
  /** @type {Array<{id: string, fields: any}>} */
  const writes = [];
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: controlsSnapshot,
  });
  const route = renderShippedState(state, {
    saveQueue: {
      enqueue() {},
      enqueueFields(/** @type {string} */ id, /** @type {any} */ fields) {
        writes.push({ id, fields });
      },
    },
  });

  fireEvent(
    getByRole(route.container, 'tab', { name: 'Appeal Review' }),
    'click'
  );
  const panel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-appealReview'
  );
  assert.ok(panel);
  getByRole(panel, 'radio', { name: 'Agree' }).checked = true;
  getByRole(panel, 'textbox', { name: 'Resolution rationale' }).value =
    'Agreed.';
  getByRole(panel, 'combobox', { name: 'Amended outcome' }).value = 'pass';
  getByRole(panel, 'textbox', { name: 'Amendment justification' }).value =
    'Corrected.';
  fireEvent(getByRole(panel, 'button', { name: 'Resolve Appeal' }), 'click');

  assert.equal(writes.length, 1);
  assert.equal(writes[0].fields.amendedOutcome.fromAppealId, 'appeal-1');
});

test('route: Amend Outcome action remains live after switching from another tab', () => {
  const controlsSnapshot = snapshot();
  controlsSnapshot.caseRow = {
    ...controlsSnapshot.caseRow,
    status: 'Completed',
    outcomeAtCompletion: 'fail',
  };
  controlsSnapshot.access = {
    ...controlsSnapshot.access,
    amendOutcome: 'edit',
  };
  /** @type {Array<{id: string, fields: any}>} */
  const writes = [];
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: controlsSnapshot,
  });
  const route = renderShippedState(state, {
    saveQueue: {
      enqueue() {},
      enqueueFields(/** @type {string} */ id, /** @type {any} */ fields) {
        writes.push({ id, fields });
      },
    },
  });

  fireEvent(
    getByRole(route.container, 'tab', { name: 'Amend Outcome' }),
    'click'
  );
  const panel = queryAllByRole(route.container, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-amendOutcome'
  );
  assert.ok(panel);
  getByRole(panel, 'combobox', { name: 'Amended outcome' }).value = 'pass';
  getByRole(panel, 'combobox', { name: 'Amendment reason' }).value = 'qa-check';
  getByRole(panel, 'textbox', { name: 'Amendment justification' }).value =
    'Corrected.';
  fireEvent(getByRole(panel, 'button', { name: 'Amend Outcome' }), 'click');

  assert.equal(writes.length, 1);
  assert.equal(writes[0].fields.amendedOutcome.outcome, 'pass');
});

test('route: appeal views keep empty Case Type configuration defaults', () => {
  const minimal = snapshot();
  minimal.caseRow = { ...minimal.caseRow, responsibleParty: '' };
  delete minimal.config.detailFields;
  delete minimal.config.captureGroups;
  delete minimal.config.placeholders;
  delete minimal.config.outcomeOptions;
  minimal.access = {
    ...minimal.access,
    appealRequest: 'hidden',
    appealReview: 'read-only',
    amendOutcome: 'read-only',
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: minimal,
  });
  const { container } = renderShippedState(state);

  assert.equal(
    queryAllByRole(container, 'tab').some(
      (tab) => tab.textContent === 'Appeal'
    ),
    false
  );
  assert.equal(
    getByRole(container, 'tab', { name: 'Appeal Review' }).hidden,
    false
  );
  assert.equal(
    getByRole(container, 'tab', { name: 'Amend Outcome' }).hidden,
    false
  );
});

test('case page reducer: every identity guard returns the same state reference', () => {
  const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const activeTab = loaded.routes.caseReview.activeTab;

  assert.strictEqual(
    caseReviewReducer(loaded, { type: 'case/tab-selected', id: activeTab }),
    loaded,
    're-selecting the active Section must not re-render'
  );
  assert.strictEqual(
    caseReviewReducer(loaded, { type: 'case/tab-selected', id: 'remediation' }),
    loaded,
    'a hidden Section cannot become active'
  );
  assert.strictEqual(
    caseReviewReducer(loaded, {
      type: 'case/completion-pending',
      pending: loaded.routes.caseReview.completionPending,
    }),
    loaded,
    'an unchanged completion flag must not re-render'
  );
  assert.strictEqual(
    caseReviewReducer(loaded, {
      type: 'case/save-status-changed',
      status: loaded.routes.caseReview.saveStatus,
    }),
    loaded,
    'an unchanged save status must not re-render'
  );
  assert.strictEqual(
    caseReviewReducer(loaded, {
      type: 'case/void-pending',
      pending: loaded.routes.caseReview.voidPending,
    }),
    loaded,
    'an unchanged void flag must not re-render'
  );

  assert.strictEqual(
    caseReviewReducer(loaded, { type: 'case/conversation-toggled' }),
    loaded,
    'toggling the Conversation the machine forbids must not re-render'
  );
});

test('case page reducer: a patch preserves chrome and unrelated route fields', () => {
  const initial = createInitialCaseReviewState(chrome);
  const loaded = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const next = caseReviewReducer(loaded, {
    type: 'case/save-status-changed',
    status: 'saving',
  });

  assert.strictEqual(next.chrome, chrome);
  assert.strictEqual(
    next.routes.caseReview.snapshot,
    loaded.routes.caseReview.snapshot
  );
  assert.equal(
    next.routes.caseReview.activeTab,
    loaded.routes.caseReview.activeTab
  );
});

test('state: model refreshes and Answer edits preserve valid selection and fall back when access changes', () => {
  const initial = createInitialCaseReviewState(chrome);
  assert.equal(
    caseReviewReducer(initial, {
      type: 'case/answers-edited',
      answers: {},
    }),
    initial,
    'Answer action before load is inert'
  );
  assert.equal(
    caseReviewReducer(initial, {
      type: 'case/save-status-changed',
      status: 'saved',
    }),
    initial,
    'unchanged save status is referentially stable'
  );

  let state = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'notes',
  });
  state = caseReviewReducer(state, {
    type: 'case/answers-edited',
    answers: { q1: { value: 'Yes' } },
  });
  assert.equal(state.routes.caseReview.activeTab, 'notes');
  assert.deepEqual(state.routes.caseReview.snapshot?.caseRow?.answers, {
    q1: { value: 'Yes' },
  });

  const restricted = {
    ...snapshot(),
    access: { ...snapshot().access, notes: 'hidden' },
  };
  state = caseReviewReducer(state, {
    type: 'case/model-changed',
    snapshot: restricted,
  });
  assert.equal(state.routes.caseReview.activeTab, 'details');
  assert.equal(caseReviewReducer(state, { type: 'unknown' }), state);
});

test('case page reducer keeps conversation and field state behind loaded access', () => {
  const initial = createInitialCaseReviewState(chrome);
  assert.equal(
    caseReviewReducer(initial, {
      type: 'case/conversation-changed',
      messages: [],
    }),
    initial
  );
  assert.equal(
    caseReviewReducer(initial, {
      type: 'case/section-write',
      section: 'notes',
      field: 'notes',
      value: 'x',
    }),
    initial
  );

  const grouped = {
    ...snapshot(),
    machine: { canToggleConversation: true, roles: ['assignedReviewer'] },
    applicableQuestions: [
      ...snapshot().applicableQuestions,
      {
        id: 'q2',
        text: 'Question two',
        questionGroup: 'Follow-up',
        responseType: 'yes-no-na',
        deprecated: false,
      },
    ],
  };
  let state = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: grouped,
  });

  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });
  assert.equal(state.routes.caseReview.conversationHidden, false);
  state = caseReviewReducer(state, {
    type: 'case/conversation-changed',
    messages: [{ body: 'Updated message' }],
  });
  assert.deepEqual(state.routes.caseReview.snapshot?.caseRow?.conversation, [
    { body: 'Updated message' },
  ]);
  state = caseReviewReducer(state, {
    type: 'case/section-write',
    section: 'notes',
    field: 'notes',
    value: 'Updated note',
  });
  assert.equal(
    state.routes.caseReview.snapshot?.caseRow?.notes,
    'Updated note'
  );

  const hiddenConversation = /** @type {any} */ ({
    ...state,
    routes: {
      caseReview: {
        ...state.routes.caseReview,
        snapshot: {
          ...state.routes.caseReview.snapshot,
          access: {
            ...state.routes.caseReview.snapshot?.access,
            conversation: 'hidden',
          },
        },
      },
    },
  });
  assert.equal(
    caseReviewReducer(hiddenConversation, {
      type: 'case/conversation-toggled',
    }),
    hiddenConversation
  );

  const lifecycleBlockedConversation = /** @type {any} */ ({
    ...state,
    routes: {
      caseReview: {
        ...state.routes.caseReview,
        snapshot: {
          ...state.routes.caseReview.snapshot,
          machine: { canToggleConversation: false },
          access: {
            ...state.routes.caseReview.snapshot?.access,
            conversation: 'read-only',
          },
        },
      },
    },
  });
  assert.equal(
    caseReviewReducer(lifecycleBlockedConversation, {
      type: 'case/conversation-toggled',
    }),
    lifecycleBlockedConversation,
    'a visible conversation remains closed when the lifecycle gate blocks toggling'
  );
});

test('case page reducer refreshes only Conversation access when a thread starts', () => {
  const initial = createInitialCaseReviewState(chrome);
  for (const [initiatedBy, roles] of /** @type {const} */ ([
    ['responsibleParty', ['assignedReviewer']],
    ['reviewer', ['responsibleParty']],
  ])) {
    const loaded = snapshot();
    loaded.caseRow = { ...loaded.caseRow, conversation: [] };
    loaded.config = {
      ...loaded.config,
      sections: { conversation: { initiatedBy } },
    };
    loaded.machine = { roles };
    loaded.access = {
      ...loaded.access,
      details: 'read-only',
      conversation: 'read-only',
    };
    let state = caseReviewReducer(initial, {
      type: 'case/load-finished',
      snapshot: loaded,
    });
    state = caseReviewReducer(state, {
      type: 'case/conversation-changed',
      messages: [{ body: 'First message' }],
    });
    assert.equal(
      state.routes.caseReview.snapshot?.access.conversation,
      'edit',
      initiatedBy
    );
    assert.equal(
      state.routes.caseReview.snapshot?.access.details,
      'read-only',
      'unrelated access is preserved'
    );
  }
});

test('case page reducer updates Conversation safely when an error snapshot has no config', () => {
  const initial = createInitialCaseReviewState(chrome);
  const incomplete = snapshot();
  incomplete.error = 'Case Type configuration unavailable';
  incomplete.config = null;
  incomplete.access = { ...incomplete.access, conversation: 'read-only' };
  let state = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: incomplete,
  });
  state = caseReviewReducer(state, {
    type: 'case/conversation-changed',
    messages: [{ body: 'Message received during refresh' }],
  });
  assert.deepEqual(state.routes.caseReview.snapshot?.caseRow?.conversation, [
    { body: 'Message received during refresh' },
  ]);
  assert.equal(
    state.routes.caseReview.snapshot?.access.conversation,
    'read-only'
  );
});

test('Details view mirrors today: config-driven values are read-only with empty fallback', () => {
  const view = caseDetailsView(
    caseRow,
    snapshot().config.detailFields,
    'Case Details'
  );
  assert.equal(getByTag(view, 'h2').textContent, 'Case Details');
  assert.match(view.textContent, /Customer nameAda Lovelace/);
  assert.match(view.textContent, /Account number—/);
  assert.equal(queryAllByRole(view, 'textbox').length, 0);
  assert.equal(view.getAttribute('data-access'), 'read-only');
});

test('Details view captions the completedAt date "Completed on"', () => {
  const view = caseDetailsView(
    {
      .../** @type {any} */ (caseRow),
      completedAt: '2026-05-04',
    },
    [],
    'Case Details'
  );
  assert.match(view.textContent, /Completed on4 May 2026/);
});

test('Details view writes a stored date as a date and a stored instant as a time', () => {
  const view = caseDetailsView(
    {
      .../** @type {any} */ (caseRow),
      dueDate: '2026-05-04',
      relatedDate: '2026-04-30',
      created: '2026-04-28T09:15:00Z',
    },
    [{ key: 'complaintDate', label: 'Complaint date' }],
    'Case Details'
  );
  // A due date is a day, so it is written as one; the creation stamp is a
  // moment, so it keeps its clock. Neither is shown as the ISO text stored.
  assert.match(view.textContent, /Due date04\/05\/2026/);
  assert.match(view.textContent, /Related date30\/04\/2026/);
  assert.match(view.textContent, /Created28 Apr 2026, \d{2}:\d{2}/);
  assert.doesNotMatch(view.textContent, /2026-0/);
});

test('a configured Case Details field is formatted only when it holds a date', () => {
  const view = caseDetailsView(
    {
      .../** @type {any} */ (caseRow),
      details: { complaintDate: '2026-06-18', complaintRef: 'CMP-2026-0001' },
    },
    [
      { key: 'complaintDate', label: 'Complaint date' },
      { key: 'complaintRef', label: 'Complaint reference' },
    ],
    'Case Details'
  );
  assert.match(view.textContent, /Complaint date18\/06\/2026/);
  // A reference that merely starts with digits is not a date and must survive
  // exactly as stored.
  assert.match(view.textContent, /Complaint referenceCMP-2026-0001/);
});

test('Details view takes its heading from the resolved section labels', () => {
  const view = caseDetailsView(caseRow, [], 'About this Case');
  assert.equal(getByTag(view, 'h2').textContent, 'About this Case');
});

test('view: shipped tab shell renders only permitted tabs and dispatches selection', async () => {
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const view = renderShippedState(state);

  const tabs = queryAllByRole(view.container, 'tab');
  assert.equal(tabs.length, 7);
  assert.ok(tabs.every((tab) => tab.getAttribute('type') === 'button'));
  fireEvent(getByRole(view.container, 'tab', { name: 'Notes' }), 'click');
  const keyEvent = fireEvent(
    getByRole(view.container, 'tab', { name: 'Notes' }),
    'keydown',
    {
      key: 'ArrowRight',
    }
  );
  assert.deepEqual(view.actions, [
    { type: 'case/tab-selected', id: 'notes' },
    { type: 'case/tab-selected', id: 'appealRequest' },
  ]);
  assert.equal(keyEvent.defaultPrevented, true);
  await flush();
  assert.equal(
    document.activeElement?.getAttribute('id'),
    'case-tab-appealRequest'
  );
  const visiblePanel = queryAllByRole(view.container, 'tabpanel').find(
    (panel) => !panel.hidden
  );
  assert.equal(visiblePanel?.getAttribute('id'), 'case-panel-appealRequest');
});

test('On hold view: only Reviewers with an In-progress Case see the current hold state', () => {
  const reviewerState = caseReviewReducer(
    createInitialCaseReviewState(chrome),
    { type: 'case/load-finished', snapshot: snapshot() }
  );
  const reviewerView = renderShippedState(reviewerState);
  const toggle = getByRole(reviewerView.container, 'button', {
    name: 'On hold',
  });

  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(toggle.getAttribute('aria-label'), null);

  const held = caseReviewReducer(reviewerState, {
    type: 'case/on-hold-changed',
    onHold: true,
    placedOnHoldAt: '2026-07-23T09:30:00.000Z',
  });
  assert.equal(
    getByRole(renderShippedState(held).container, 'button', {
      name: 'On hold',
    }).getAttribute('aria-pressed'),
    'true'
  );

  const nonReviewerChrome = {
    ...chrome,
    permissions: { ...chrome.permissions, isReviewer: false },
  };
  const nonReviewerState = caseReviewReducer(
    createInitialCaseReviewState(nonReviewerChrome),
    { type: 'case/load-finished', snapshot: snapshot() }
  );
  assert.equal(
    queryAllByRole(
      renderShippedState(nonReviewerState).container,
      'button'
    ).some((button) => button.textContent === 'On hold'),
    false
  );

  for (const status of ['Actions In Progress', 'Completed']) {
    const reportableState = caseReviewReducer(
      createInitialCaseReviewState(chrome),
      {
        type: 'case/load-finished',
        snapshot: {
          ...snapshot(),
          caseRow: { ...caseRow, status },
        },
      }
    );
    assert.equal(
      queryAllByRole(
        renderShippedState(reportableState).container,
        'button'
      ).some((button) => button.textContent === 'On hold'),
      false,
      `${status} Cases must not expose the On hold control`
    );
  }
});

test('view: Summary is rendered from store state and configured sections', () => {
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'summary',
  });

  const view = renderShippedState(state).container;
  const panel = queryAllByRole(view, 'tabpanel').find(
    (candidate) => candidate.getAttribute('id') === 'case-panel-summary'
  );
  assert.ok(panel);
  assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /Summary/);
  assert.ok(
    panel.textContent.includes(OUTCOME_COPY.awaitingAnswers),
    "the Summary panel renders the Outcome view's awaiting-answer copy"
  );
  assert.match(panel.textContent, /Case Details/);
  assert.match(panel.textContent, /Questions/);
  assert.match(panel.textContent, /Issues/);
  const summaryHosts = panel.querySelectorAll('.cora-summary');
  assert.equal(
    summaryHosts.length,
    1,
    'the Summary keeps the light-DOM host targeted by its shipped CSS'
  );
  assert.equal(
    summaryHosts[0].querySelectorAll('.cora-outcome').length,
    1,
    'the Outcome keeps the nested host targeted by its Summary card CSS'
  );
});

test('view: Summary shows the live Outcome after every Outcome question is answered', () => {
  const outcomeSnapshot = snapshot();
  outcomeSnapshot.catalogue = [
    {
      id: 'q1',
      text: 'First outcome',
      responseType: 'outcome',
      options: ['Compliant', 'Non-compliant'],
      optionOutcomes: { Compliant: 'pass', 'Non-compliant': 'fail' },
      deprecated: false,
    },
    {
      id: 'q2',
      text: 'Second outcome',
      responseType: 'outcome',
      options: ['Compliant', 'Non-compliant'],
      optionOutcomes: { Compliant: 'pass', 'Non-compliant': 'fail' },
      deprecated: false,
    },
  ];
  outcomeSnapshot.applicableQuestions = outcomeSnapshot.catalogue;
  outcomeSnapshot.config.computeOutcome = (
    /** @type {Record<string, import('../src/sharepoint-client.js').Answer>} */ answers
  ) => ({
    outcome: Object.values(answers).some(
      (answer) => answer.value === 'Non-compliant'
    )
      ? 'fail'
      : 'pass',
  });

  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: outcomeSnapshot,
  });
  state = caseReviewReducer(state, {
    type: 'case/answers-edited',
    answers: {
      q1: { value: 'Compliant' },
      q2: { value: 'Non-compliant' },
    },
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'summary',
  });

  const view = renderShippedState(state).container;
  const panel = view.querySelector('#case-panel-summary');
  assert.equal(state.routes.caseReview.snapshot?.allAnswered, true);
  assert.match(panel?.textContent ?? '', /Non-compliant/);
  assert.ok(
    !(panel?.textContent ?? '').includes(OUTCOME_COPY.awaitingAnswers),
    "the Summary panel removes the Outcome view's awaiting-answer copy once answered"
  );
});

test('view: Summary applies empty config defaults and incomplete snapshots stay inert', () => {
  const baseSnapshot = snapshot();
  const minimalSummarySnapshot = {
    ...baseSnapshot,
    config: {
      computeOutcome: baseSnapshot.config.computeOutcome,
    },
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: minimalSummarySnapshot,
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'summary',
  });
  const view = renderShippedState(state).container;
  assert.ok(
    view.textContent.includes(OUTCOME_COPY.awaitingAnswers),
    "the Summary uses the Outcome view's awaiting-answer copy with default config"
  );

  const incomplete = {
    ...minimalSummarySnapshot,
    currentUser: null,
  };
  const incompleteState = caseReviewReducer(
    createInitialCaseReviewState(chrome),
    { type: 'case/load-finished', snapshot: incomplete }
  );
  assert.doesNotThrow(() => renderShippedState(incompleteState));
});

test('view: completion belongs only to Summary and Void belongs only to Case Details', () => {
  const loadedSnapshot = {
    ...snapshot(),
    allAnswered: true,
    machine: /** @type {any} */ ({
      canComplete: true,
      canVoid: true,
      mayResolveRemediation: false,
      catalogue: [],
      transitionToCompleted: () => ({ status: 'Completed' }),
      transitionToVoid: (/** @type {string} */ reasonKey) => ({
        status: 'Void',
        voidReason: reasonKey,
      }),
    }),
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  const { container } = renderShippedState(state);
  const summary = container.querySelector('#case-panel-summary');
  const details = container.querySelector('#case-panel-details');

  assert.equal(container.querySelector('.cora-case-review__completion'), null);
  assert.equal(container.querySelectorAll('.cora-complete-btn').length, 1);
  assert.equal(container.querySelectorAll('.cora-void-btn').length, 1);
  assert.equal(summary?.querySelectorAll('.cora-complete-btn').length, 1);
  assert.equal(summary?.querySelector('.cora-void'), null);
  assert.equal(details?.querySelectorAll('.cora-void-btn').length, 1);
  assert.equal(details?.querySelector('.cora-complete-btn'), null);
});

test('view: Issues renders failed Answers directly from route state', () => {
  const answers = {
    q1: {
      value: 'No',
      remediationRequired: 'yes',
      remediationActions: [{ id: 'q1-ra-0', text: 'Fix it' }],
    },
  };
  const loadedSnapshot = {
    ...snapshot(),
    answers,
    caseRow: { ...caseRow, answers },
    catalogue: [
      {
        id: 'q1',
        text: 'Question one',
        responseType: 'yes-no-na',
        failureValues: ['No'],
        remediationActions: ['Fix it'],
        deprecated: false,
      },
    ],
    applicableQuestions: [
      {
        id: 'q1',
        text: 'Question one',
        responseType: 'yes-no-na',
        failureValues: ['No'],
        remediationActions: ['Fix it'],
        deprecated: false,
      },
    ],
    access: { ...snapshot().access, issues: 'read-only' },
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'issues',
  });

  const { container } = renderShippedState(state);
  const panel = container.querySelector('#case-panel-issues');

  assert.ok(panel);
  assert.match(panel.textContent, /Question one/);
  assert.match(panel.textContent, /Fix it/);
  assert.equal(panel.querySelector('cora-remediation-section'), null);
});

test('action: completion flushes saves and persists the transition, and only that', async () => {
  const machine = /** @type {any} */ ({
    canComplete: true,
    mayResolveRemediation: false,
  });
  const loadedSnapshot = {
    ...snapshot(),
    machine,
    allAnswered: true,
    bankVersion: 'bank-hash',
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  /** @type {any[]} */
  const calls = [];
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase(/** @type {string} */ id) {
        calls.push(['flush', id]);
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase(/** @type {any[]} */ ...args) {
        calls.push(['patch', ...args]);
        return { ok: true, status: 200 };
      },
    },
  });

  const button = getByRole(view.container, 'button', {
    name: 'Complete Case',
  });
  fireEvent(button, 'click');
  await flush();

  // Flush first, then one PATCH carrying the transition the builder produced —
  // the machine supplies the permission and nothing else now, so the fields are
  // the real close rather than a stub's.
  assert.deepEqual(calls[0], ['flush', 'c1']);
  const [, caseId, fields, etag, options] = calls[1];
  assert.equal(calls.length, 2, 'nothing else is written');
  assert.deepEqual([caseId, etag, options], ['c1', 'e1', {}]);
  assert.equal(fields.status, 'Completed');
  assert.equal(fields.questionBankVersion, 'bank-hash');
  assert.equal(typeof fields.completedAt, 'string');
  assert.equal(fields.completedAt, fields.reportableAt);
  assert.ok(
    view.actions.some(
      (action) => action.type === 'case/completion-pending' && action.pending
    )
  );
  assert.equal(view.state.routes.caseReview.completionPending, false);
  assert.equal(location.hash, '#/dashboard');
});

test('action: completion folds the persisted transition into the store Case Row', async () => {
  // The transition the Case Row must carry afterwards. Correctness here must not
  // rest on the navigation: the route reads its Case Row from the store, and
  // completing is the one transition whose fields never reached it — invisible
  // only because the mount ends. Remove the navigation and this is the
  // assertion that fails.
  const transitionPatch = {
    status: 'Completed',
    completedAt: '2026-07-19T12:00:00Z',
    outcomeAtCompletion: 'pass',
    hadRemediation: false,
    questionBankVersion: 'bank-hash',
  };
  const loadedSnapshot = {
    ...snapshot(),
    machine: /** @type {any} */ ({
      canComplete: true,
      mayResolveRemediation: false,
      catalogue: [],
      transitionToCompleted: () => transitionPatch,
    }),
    allAnswered: true,
    bankVersion: 'bank-hash',
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  /** @type {any} */
  let persistedFields = null;
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
        persistedFields = fields;
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();

  const stored = view.state.routes.caseReview.snapshot.caseRow;
  assert.equal(persistedFields?.status, 'Completed');
  assert.equal(
    stored.status,
    persistedFields.status,
    'the store Case Row carries the status that was persisted'
  );
  assert.equal(stored.completedAt, persistedFields.completedAt);
  assert.equal(stored.outcomeAtCompletion, persistedFields.outcomeAtCompletion);
  // The rest of the row and the rest of the snapshot are carried through, not
  // replaced by the patch.
  assert.equal(stored.id, caseRow.id);
  assert.equal(stored.assignedReviewer, caseRow.assignedReviewer);
  assert.equal(
    view.state.routes.caseReview.snapshot.catalogue,
    loadedSnapshot.catalogue
  );
});

test('action: the Send Actions transition folds into the store Case Row too', async () => {
  // The non-terminal half of the same path: sending Remediation Actions is not
  // the end of the Case, yet it goes through `completeCase` and navigates away.
  // A Case Type that kept the Reviewer in the Remediation loop would read a
  // pre-transition row on the very next render.
  const catalogue = [
    {
      id: 'q1',
      text: 'Question one',
      responseType: 'yes-no-na',
      failureValues: ['No'],
      remediationActions: ['Fix it'],
      deprecated: false,
    },
  ];
  const answers = {
    q1: {
      value: 'No',
      remediationRequired: 'yes',
      remediationActions: [{ id: 'q1-ra-0', text: 'Fix it' }],
    },
  };
  const transitionPatch = {
    status: 'Actions In Progress',
    hadRemediation: true,
    outcomeAtCompletion: 'fail',
    questionBankVersion: 'bank-hash',
  };
  const loadedSnapshot = {
    ...snapshot(),
    catalogue,
    applicableQuestions: catalogue,
    answers,
    caseRow: { ...caseRow, answers },
    machine: /** @type {any} */ ({
      canComplete: true,
      mayResolveRemediation: false,
      catalogue,
      transitionToActionsInProgress: () => transitionPatch,
    }),
    allAnswered: true,
    bankVersion: 'bank-hash',
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  /** @type {any} */
  let persistedFields = null;
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
        persistedFields = fields;
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Send Actions' }),
    'click'
  );
  await flush();

  const stored = view.state.routes.caseReview.snapshot.caseRow;
  assert.equal(persistedFields?.status, 'Actions In Progress');
  assert.equal(
    stored.status,
    persistedFields.status,
    'the store Case Row carries the sent-actions status that was persisted'
  );
  assert.equal(stored.hadRemediation, true);
  assert.equal(
    stored.answers,
    answers,
    'the Answers on the row are untouched by the lifecycle patch'
  );
});

// --- Voiding a Case ---

/**
 * A snapshot whose machine permits the void and stamps a fixed patch.
 * @param {Partial<import('../src/sharepoint-client.js').CaseRow>} fields
 */
function voidableSnapshot(fields) {
  return {
    ...snapshot(),
    machine: /** @type {any} */ ({
      canVoid: true,
      catalogue: [],
      transitionToVoid: (
        /** @type {string} */ reasonKey,
        /** @type {string} */ note
      ) => ({
        ...fields,
        voidReason: reasonKey,
        voidReasonNote: note ? note.trim() : null,
      }),
    }),
  };
}

test('void: the panel toggles open and closed, forgetting a chosen reason on close', () => {
  const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: voidableSnapshot({}),
  });

  const opened = caseReviewReducer(loaded, {
    type: 'case/void-panel-toggled',
  });
  assert.equal(opened.routes.caseReview.voidPanelOpen, true);

  const chosen = caseReviewReducer(opened, {
    type: 'case/void-reason-selected',
    reasonKey: 'duplicate',
  });
  assert.equal(chosen.routes.caseReview.voidReason, 'duplicate');

  const closed = caseReviewReducer(chosen, {
    type: 'case/void-panel-toggled',
  });
  assert.equal(closed.routes.caseReview.voidPanelOpen, false);
  assert.equal(
    closed.routes.caseReview.voidReason,
    '',
    'a reason chosen and then abandoned does not survive the panel'
  );
});

test('void: what was written under one reason does not survive choosing another', () => {
  const opened = caseReviewReducer(
    caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: voidableSnapshot({}),
    }),
    { type: 'case/void-panel-toggled' }
  );

  const written = caseReviewReducer(
    caseReviewReducer(opened, {
      type: 'case/void-reason-selected',
      reasonKey: 'other',
    }),
    { type: 'case/void-note-changed', note: 'the file was destroyed' }
  );
  assert.equal(
    written.routes.caseReview.voidReasonNote,
    'the file was destroyed'
  );

  const switched = caseReviewReducer(written, {
    type: 'case/void-reason-selected',
    reasonKey: 'duplicate',
  });
  assert.equal(
    switched.routes.caseReview.voidReasonNote,
    '',
    'a note written under one reason must not describe the next one'
  );

  // And abandoning the panel forgets it too, for the same reason the chosen
  // reason does not survive.
  const abandoned = caseReviewReducer(written, {
    type: 'case/void-panel-toggled',
  });
  assert.equal(abandoned.routes.caseReview.voidReasonNote, '');
});

test('action: voiding a Case PATCHes the transition and folds only those fields into the store Case Row', async () => {
  /** @type {Partial<import('../src/sharepoint-client.js').CaseRow>} */
  const transitionPatch = {
    status: 'Void',
    voidedAt: '2026-07-19T12:00:00Z',
    voidedBy: 'u1',
    onHold: false,
    placedOnHoldAt: null,
  };
  const loadedSnapshot = voidableSnapshot(transitionPatch);
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  /** @type {any} */
  let persistedFields = null;
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
        persistedFields = fields;
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Void Case…' }),
    'click'
  );
  const select = getByRole(view.container, 'combobox', {
    name: 'Reason for voiding',
  });
  select.value = 'raised-in-error';
  fireEvent(select, 'change');
  assert.equal(view.state.routes.caseReview.voidReason, 'raised-in-error');

  fireEvent(
    getByRole(view.container, 'button', { name: 'Void Case' }),
    'click'
  );
  await flush();

  assert.equal(persistedFields?.status, 'Void');
  assert.equal(persistedFields?.voidReason, 'raised-in-error');
  const stored = view.state.routes.caseReview.snapshot.caseRow;
  assert.equal(stored.status, 'Void');
  assert.equal(stored.voidReason, 'raised-in-error');
  assert.equal(stored.id, caseRow.id, 'the rest of the row is carried through');
  assert.equal(view.state.routes.caseReview.voidPending, false);
  assert.equal(location.hash, '#/dashboard');
});

test('action: "Other" holds the void until it is written out, then sends what was written', async () => {
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: voidableSnapshot({
      status: 'Void',
      voidedAt: '2026-07-19T12:00:00Z',
      voidedBy: 'u1',
    }),
  });
  /** @type {any} */
  let persistedFields = null;
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
        persistedFields = fields;
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Void Case…' }),
    'click'
  );
  assert.equal(
    queryAllByRole(view.container, 'textbox', { name: 'Say why' }).length,
    0,
    'the box is not on screen before a reason that needs it is chosen'
  );

  const select = getByRole(view.container, 'combobox', {
    name: 'Reason for voiding',
  });
  select.value = 'other';
  fireEvent(select, 'change');

  const confirm = () =>
    getByRole(view.container, 'button', { name: 'Void Case' });
  assert.equal(
    confirm().disabled,
    true,
    'an unexplained "Other" is not a reason to void a Case'
  );

  const box = getByRole(view.container, 'textbox', { name: 'Say why' });
  box.value = 'the file was destroyed';
  fireEvent(box, 'input');
  assert.equal(confirm().disabled, false);

  fireEvent(confirm(), 'click');
  await flush();

  assert.equal(persistedFields?.voidReason, 'other');
  assert.equal(persistedFields?.voidReasonNote, 'the file was destroyed');
  assert.equal(
    view.state.routes.caseReview.snapshot.caseRow.voidReasonNote,
    'the file was destroyed'
  );
});

test('view: a voided Case names the reason, who voided it and when', () => {
  const voided = {
    ...snapshot(),
    caseRow: {
      ...caseRow,
      status: 'Void',
      voidReason: 'duplicate',
      voidedBy: 'u7',
      voidedAt: '2026-07-19T12:00:00Z',
    },
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: voided,
  });
  const view = renderShippedState(state);

  const banner = getByTag(view.container, 'header').textContent;
  assert.match(banner, /Voided/);
  assert.match(banner, /Duplicate of another Case/);
  assert.match(banner, /u7/);
  assert.match(banner, /2026-07-19/);
  assert.equal(
    queryAllByRole(view.container, 'button', { name: 'Void Case…' }).length,
    0,
    'a Case cannot be voided twice'
  );
});

test('view: a Case voided under "Other" reads back the words, not just the label', () => {
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: {
      ...snapshot(),
      caseRow: {
        ...caseRow,
        status: 'Void',
        voidReason: 'other',
        voidReasonNote: 'the file was destroyed in the flood',
        voidedBy: 'u7',
        voidedAt: '2026-07-19T12:00:00Z',
      },
    },
  });

  const banner = getByTag(
    renderShippedState(state).container,
    'header'
  ).textContent;
  assert.match(banner, /Other: the file was destroyed in the flood/);
});

test('action: a failed completion PATCH leaves the store Case Row as it was', async () => {
  const loadedSnapshot = {
    ...snapshot(),
    machine: /** @type {any} */ ({
      canComplete: true,
      mayResolveRemediation: false,
      catalogue: [],
      transitionToCompleted: () => ({ status: 'Completed' }),
    }),
    allAnswered: true,
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  let attempted = false;
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase() {
        attempted = true;
        return { ok: false, status: 412 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();

  // Without this the assertion below would also pass if `completionPatch`
  // returned null and no write was ever attempted — a rejected write is only
  // the subject if a write happened.
  assert.equal(attempted, true, 'the completion PATCH was attempted');
  assert.equal(
    view.state.routes.caseReview.snapshot.caseRow.status,
    'In-progress',
    'a rejected write must not leave the store claiming the Case is Completed'
  );
});

test('action: an Answer edited while the completion PATCH is in flight survives', async () => {
  // The whole reason the transition is folded in as a *field patch* rather than
  // as a replayed snapshot. The click handler's `snapshot`/`caseRow` are as of
  // the last render — two network round-trips (`flushCase`, then `patchCase`)
  // before this dispatch lands. Anything that reached the store in that window
  // would be reverted by a whole-snapshot replace, and the Answer-action owner
  // re-synced from the stale map on the next render, so the *next* edit would be
  // built on the stale base and enqueued — losing the edit in SharePoint too.
  const editedAnswers = { q1: { value: 'Yes' } };
  const loadedSnapshot = {
    ...snapshot(),
    machine: /** @type {any} */ ({
      canComplete: true,
      mayResolveRemediation: false,
      catalogue: [],
      transitionToCompleted: () => ({
        status: 'Completed',
        completedAt: '2026-07-19T12:00:00Z',
      }),
    }),
    allAnswered: true,
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  /** @type {any} */
  let view;
  view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase() {
        // Mid-flight: the Reviewer answers a Question while the write is out.
        view.dispatch({
          type: 'case/answers-edited',
          answers: editedAnswers,
        });
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();

  const stored = view.state.routes.caseReview.snapshot;
  assert.equal(
    stored.caseRow.status,
    'Completed',
    'the lifecycle patch still lands'
  );
  assert.deepEqual(
    stored.answers,
    editedAnswers,
    'the concurrent Answer edit is not reverted by the completion dispatch'
  );
  assert.deepEqual(
    stored.caseRow.answers,
    editedAnswers,
    'and the row the next Answer edit is built from carries it too'
  );
});

test('action: a completion resolving after the mount is disposed dispatches nothing', async () => {
  const loadedSnapshot = {
    ...snapshot(),
    machine: /** @type {any} */ ({
      canComplete: true,
      mayResolveRemediation: false,
      catalogue: [],
      transitionToCompleted: () => ({ status: 'Completed' }),
    }),
    allAnswered: true,
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  /** @type {() => void} */
  let release = () => {};
  const inFlight = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase() {
        await inFlight;
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();
  // The Reviewer navigates away while the write is still out.
  view.deactivate();
  const dispatched = view.actions.length;
  release();
  await flush();

  assert.equal(
    view.actions.length,
    dispatched,
    'neither the row patch nor the pending flag reaches a disposed mount'
  );
  assert.equal(
    view.state.routes.caseReview.snapshot.caseRow.status,
    'In-progress'
  );
});

test('action: a void resolving after the mount is disposed dispatches nothing', async () => {
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: voidableSnapshot({ status: 'Void' }),
  });
  /** @type {() => void} */
  let release = () => {};
  const inFlight = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase() {
        await inFlight;
        return { ok: true, status: 200 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Void Case…' }),
    'click'
  );
  const select = getByRole(view.container, 'combobox', {
    name: 'Reason for voiding',
  });
  select.value = 'raised-in-error';
  fireEvent(select, 'change');
  fireEvent(
    getByRole(view.container, 'button', { name: 'Void Case' }),
    'click'
  );
  await flush();

  view.deactivate();
  const dispatched = view.actions.length;
  release();
  await flush();

  assert.equal(view.actions.length, dispatched);
  assert.equal(
    view.state.routes.caseReview.snapshot.caseRow.status,
    'In-progress'
  );
});

test('action: a viewer the machine says may not complete is offered no control', async () => {
  // There is no such thing as a missing transition any more — a transition is a
  // pure builder, always callable — so the route's guard is the permission, and
  // it stops at the control rather than at the write. That the write itself
  // refuses too is `completionPatch`'s own test.
  const loadedSnapshot = {
    ...snapshot(),
    machine: /** @type {any} */ ({
      canComplete: false,
      mayResolveRemediation: false,
    }),
    allAnswered: true,
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  let patches = 0;
  const view = renderShippedState(state, {
    saveQueue: {
      async flushCase() {
        return true;
      },
      getEtag: () => 'e1',
    },
    client: {
      async patchCase() {
        patches++;
        return { ok: true, status: 200 };
      },
    },
  });

  assert.equal(
    queryByRole(view.container, 'button', { name: 'Complete Case' }),
    null
  );
  await flush();
  assert.equal(patches, 0);
  assert.equal(
    view.actions.some((action) => action.type === 'case/completion-pending'),
    false
  );
});

test('view: the completion button is disabled with its reason while remediation is unresolved', () => {
  const catalogue = [
    {
      id: 'q1',
      text: 'Question one',
      responseType: 'yes-no-na',
      failureValues: ['No'],
      deprecated: false,
    },
  ];
  const answers = {
    q1: {
      value: 'No',
      remediationActions: [{ id: 'a1', text: 'Call back' }],
    },
  };
  const loadedSnapshot = {
    ...snapshot(),
    catalogue,
    applicableQuestions: catalogue,
    answers,
    machine: /** @type {any} */ ({
      canComplete: false,
      mayResolveRemediation: true,
    }),
    allAnswered: true,
  };
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loadedSnapshot,
  });
  const view = renderShippedState(state);

  const button = /** @type {HTMLButtonElement} */ (
    getByRole(view.container, 'button', { name: 'Complete Case' })
  );
  assert.equal(button.disabled, true);
  // The reason travels with the button, so the gate is legible on Summary.
  assert.match(
    view.container.textContent ?? '',
    /before this Case can be completed/
  );
});

test('view: conflict state is surfaced with the existing reload warning', () => {
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  state = caseReviewReducer(state, {
    type: 'case/save-status-changed',
    status: 'conflict',
  });
  const view = renderShippedState(state).container;
  assert.match(getByRole(view, 'alert').textContent, /edited in another tab/);
  assert.equal(
    getByRole(view, 'button', { name: 'Reload' }).textContent,
    'Reload'
  );
  // The banner's placement is a stylesheet concern; what the page owes it
  // is the hook the stylesheet pins, and the banner rendered inside it.
  const status = view.querySelector('.cora-case-review__save-status');
  assert.ok(status, 'the save-status host carries its styling class');
  assert.ok(status.querySelector('.cora-banner-conflict'));
  assert.equal(status.getAttribute('style'), null, 'no inline positioning');
});

test('view: loading, error, denied, saving, and reconnecting states are explicit', () => {
  const initial = createInitialCaseReviewState(chrome);
  assert.match(renderShippedState(initial).container.textContent, /Loading/);

  const loaded = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const errorState = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: { ...snapshot(), error: 'Case not found.' },
  });
  assert.match(
    renderShippedState(errorState).container.textContent,
    /Case not found/
  );
  const deniedState = caseReviewReducer(initial, {
    type: 'case/load-finished',
    snapshot: { ...snapshot(), accessDenied: true },
  });
  assert.match(
    renderShippedState(deniedState).container.textContent,
    /Access denied/
  );

  for (const [status, label] of /** @type {const} */ ([
    ['saving', /^Saving…$/],
    ['reconnecting', /Can't reach SharePoint\. Retrying…/],
  ])) {
    const statusState = caseReviewReducer(loaded, {
      type: 'case/save-status-changed',
      status,
    });
    assert.match(
      getByRole(renderShippedState(statusState).container, 'status')
        .textContent,
      label
    );
  }
});

test('route: Notes and Conversation write through store-owned callbacks', async () => {
  const interactive = snapshot();
  interactive.machine = { canToggleConversation: true };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: interactive,
  });
  state = caseReviewReducer(state, { type: 'case/tab-selected', id: 'notes' });
  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });

  /** @type {Array<{id: string, field: string, value: any}>} */
  const queued = [];
  /** @type {any[]} */
  const patches = [];
  const saveQueue = {
    enqueue(
      /** @type {string} */ id,
      /** @type {string} */ field,
      /** @type {any} */ value
    ) {
      queued.push({ id, field, value });
    },
    getEtag() {
      return 'e1';
    },
    loadCase() {},
  };
  const client = {
    async patchCase(
      /** @type {string} */ id,
      /** @type {any} */ fields,
      /** @type {string} */ etag
    ) {
      patches.push({ id, fields, etag });
      return { ok: true, status: 200, data: { ...caseRow, ...fields } };
    },
  };
  const view = renderShippedState(state, { client, saveQueue });
  const message = getByRole(view.container, 'textbox', {
    name: 'Message to Responsible Party',
  });
  message.value = 'Please review this.';
  fireEvent(
    getByRole(view.container, 'button', { name: 'Send message' }),
    'click'
  );
  await flush();
  assert.equal(patches[0].fields.conversation[0].body, 'Please review this.');
  assert.equal(
    view.state.routes.caseReview.snapshot.caseRow.conversation[0].body,
    'Please review this.'
  );

  const notes = getByRole(view.container, 'textbox', { name: 'Case notes' });
  notes.value = 'Store-owned note';
  fireEvent(notes, 'input');
  assert.deepEqual(queued, [
    { id: 'c1', field: 'notes', value: 'Store-owned note' },
  ]);
});

test('save effect: a write dispatches then enqueues against the loaded Case id', () => {
  /** @type {any[]} */
  const queued = [];
  /** @type {any[]} */
  const dispatched = [];
  let loadedCaseId = 'route-param';
  const save = createCaseReviewSaveEffect({
    saveQueue: /** @type {any} */ ({
      enqueue: (
        /** @type {string} */ id,
        /** @type {string} */ field,
        /** @type {any} */ value
      ) => queued.push({ id, field, value }),
    }),
    caseId: () => loadedCaseId,
    dispatch: (action) => dispatched.push(action),
  });

  // The effect is built before the Case loads, so the id it writes to is
  // whatever the getter resolves to at write time — not what it resolved to at
  // construction.
  loadedCaseId = 'c1';
  save.answersEdited({ q1: { value: 'Yes' } });

  assert.deepEqual(queued, [
    { id: 'c1', field: 'answers', value: { q1: { value: 'Yes' } } },
  ]);
  assert.deepEqual(dispatched, [
    { type: 'case/answers-edited', answers: { q1: { value: 'Yes' } } },
  ]);
});

test('Responsible Party effect: its own action and its own field write', () => {
  /** @type {any[]} */
  const queued = [];
  /** @type {any[]} */
  const dispatched = [];
  const save = createCaseReviewSaveEffect({
    saveQueue: /** @type {any} */ ({
      enqueue: (
        /** @type {string} */ id,
        /** @type {string} */ field,
        /** @type {any} */ value
      ) => queued.push({ id, field, value }),
    }),
    caseId: () => 'c1',
    dispatch: (action) => dispatched.push(action),
  });

  save.responsiblePartyChanged('jsmith', 'John Smith');

  assert.deepEqual(
    queued,
    [{ id: 'c1', field: 'responsibleParty', value: 'jsmith' }],
    'only the account is persisted — the name comes back with the next read'
  );
  assert.deepEqual(dispatched, [
    {
      type: 'case/responsible-party-changed',
      loginName: 'jsmith',
      displayName: 'John Smith',
    },
  ]);
});

test('Responsible Party clear effect: dispatches its action and queues an empty account', () => {
  /** @type {any[]} */
  const queued = [];
  /** @type {any[]} */
  const dispatched = [];
  const save = createCaseReviewSaveEffect({
    saveQueue: /** @type {any} */ ({
      enqueue: (
        /** @type {string} */ id,
        /** @type {string} */ field,
        /** @type {any} */ value
      ) => queued.push({ id, field, value }),
    }),
    caseId: () => 'c1',
    dispatch: (action) => dispatched.push(action),
  });

  save.responsiblePartyCleared();

  assert.deepEqual(queued, [
    { id: 'c1', field: 'responsibleParty', value: '' },
  ]);
  assert.deepEqual(dispatched, [{ type: 'case/responsible-party-cleared' }]);
});

test('the route writes to the loaded Case row id, not the route param that found it', () => {
  const loaded = snapshot();
  loaded.caseRow = { ...loaded.caseRow, id: 'c1' };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loaded,
  });
  state = caseReviewReducer(state, { type: 'case/tab-selected', id: 'notes' });

  /** @type {any[]} */
  const queued = [];
  const saveQueue = {
    enqueue: (
      /** @type {string} */ id,
      /** @type {string} */ field,
      /** @type {any} */ value
    ) => queued.push({ id, field, value }),
  };
  // A route param that addresses the same row without being byte-identical to
  // its id — the only way the two can diverge (`#/case/…/C1` for item `c1`).
  const view = renderShippedState(state, { saveQueue }, undefined, {
    caseType: 'example-review',
    id: 'C1',
  });

  const notes = getByRole(view.container, 'textbox', { name: 'Case notes' });
  notes.value = 'Written against the loaded row';
  fireEvent(notes, 'input');

  // Without the re-sync in renderRoute this writes to 'C1', and SaveQueue would
  // create fresh state for that unknown id with an empty ETag — a write with no
  // concurrency guard rather than a loud failure.
  assert.deepEqual(queued, [
    { id: 'c1', field: 'notes', value: 'Written against the loaded row' },
  ]);
});

test('every persistence path addresses the loaded Case id, not the route param that found it', async () => {
  // The assertion that could not be made while the spellings disagreed: one
  // mount where the loaded row's id differs from `params.id`, driving every path
  // that names a Case id. The Conversation post was the live defect — it is
  // inline in the render function rather than in an effect, so the move onto the
  // accessor passed it by, and it posted a Message against the unresolved route
  // param. The Notes write is deliberately absent: it is already locked by the
  // test above, which owns that path.
  //
  // The mount uses `pending-config-review`, so the Case load parks before
  // `client.getCase` and never contributes a call of its own — the loader is
  // otherwise a legitimate reader of the route param, and every call recorded
  // below would be racing it.
  const transitionPatch = { status: 'Completed', completedAt: '2026-01-01' };
  const interactive = snapshot();
  interactive.caseRow = { ...interactive.caseRow, id: 'c1' };
  interactive.allAnswered = true;
  interactive.machine = /** @type {any} */ ({
    canToggleConversation: true,
    canComplete: true,
    mayResolveRemediation: false,
    transitionToCompleted: () => transitionPatch,
  });
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: interactive,
  });
  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });

  /** @type {Array<[string, string]>} */
  const addressed = [];
  let read = 0;
  /** Every id addressed since the previous step, in call order. */
  const sinceLastStep = () => {
    const calls = addressed.slice(read);
    read = addressed.length;
    return calls;
  };
  const saveQueue = {
    async flushCase(/** @type {string} */ id) {
      addressed.push(['flushCase', id]);
      return true;
    },
    // Recorded, because the ETag read is the sharpest consequence of the bug:
    // an unknown id yields `''`, i.e. `If-Match: ''` — an unguarded write
    // rather than a loud failure.
    getEtag: (/** @type {string} */ id) => {
      addressed.push(['getEtag', id]);
      return 'e1';
    },
    loadCase: () => {},
  };
  const client = {
    async patchCase(/** @type {string} */ id, /** @type {any} */ fields) {
      addressed.push(['patchCase', id]);
      return { ok: true, status: 200, data: { ...caseRow, ...fields } };
    },
    async getCase(/** @type {string} */ id) {
      addressed.push(['getCase', id]);
      return { ...caseRow, conversation: [] };
    },
  };
  // A route param that addresses the same row without being byte-identical to
  // its id — `#/case/…/C1` for item `c1`.
  const view = renderShippedState(state, { client, saveQueue }, undefined, {
    caseType: 'pending-config-review',
    id: 'C1',
  });

  // 1. The Conversation Message post (the defect): a write.
  const message = getByRole(view.container, 'textbox', {
    name: 'Message to Responsible Party',
  });
  message.value = 'Please review this.';
  fireEvent(
    getByRole(view.container, 'button', { name: 'Send message' }),
    'click'
  );
  await flush();
  assert.deepEqual(
    sinceLastStep(),
    [
      ['getEtag', 'c1'],
      ['patchCase', 'c1'],
    ],
    'the Conversation Message is posted against the loaded row, not `params.id`'
  );

  // 2. Completion: the SaveQueue flush, the ETag read and the lifecycle PATCH.
  // Order-free: whether `completeCase` flushes before it PATCHes is its own
  // business, not this test's subject.
  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();
  assert.deepEqual(
    sinceLastStep()
      .map((call) => call.join(' '))
      .sort(),
    ['flushCase c1', 'getEtag c1', 'patchCase c1'],
    'completion flushes, guards and PATCHes the loaded row, not `params.id`'
  );

  // 3. The Conversation refresh on tab focus: a read of the same row.
  const onVisibilityChange = view.listeners.get('visibilitychange');
  assert.equal(typeof onVisibilityChange, 'function');
  /** @type {any} */ (onVisibilityChange)();
  await flush();
  assert.deepEqual(
    sinceLastStep(),
    [['getCase', 'c1']],
    'the Conversation refresh reads the loaded row, not `params.id`'
  );

  assert.equal(
    addressed.some(([, id]) => id === 'C1'),
    false,
    'no path anywhere reached for the route param'
  );
  view.dispose();
});

test('save effect: rapid Answer dispatches coalesce through unchanged SaveQueue', async () => {
  /** @type {any[]} */
  const patches = [];
  const client = {
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      return {
        ok: true,
        status: 200,
        data: { ...caseRow, ...fields, etag: 'e2' },
      };
    },
    async getCase() {
      return caseRow;
    },
  };
  const queue = new SaveQueue(/** @type {any} */ (client), { debounceMs: 0 });
  queue.loadCase(/** @type {any} */ (caseRow));
  /** @type {any[]} */
  const dispatched = [];
  const save = createCaseReviewSaveEffect({
    saveQueue: queue,
    caseId: () => 'c1',
    dispatch: (action) => dispatched.push(action),
  });

  save.answersEdited({ q1: { value: 'Yes' } });
  save.answersEdited({ q1: { value: 'No' } });
  await queue.whenIdle();

  assert.deepEqual(patches, [{ answers: { q1: { value: 'No' } } }]);
  assert.deepEqual(
    dispatched.map((action) => action.type),
    ['case/answers-edited', 'case/answers-edited']
  );
});

test('On hold effect: queues the paired fields as one PATCH and clears the timestamp on release', async () => {
  /** @type {any[]} */
  const patches = [];
  const client = {
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      return {
        ok: true,
        status: 200,
        data: { ...caseRow, ...fields, etag: `e${patches.length + 1}` },
      };
    },
    async getCase() {
      return caseRow;
    },
  };
  const queue = new SaveQueue(/** @type {any} */ (client), { debounceMs: 0 });
  queue.loadCase(/** @type {any} */ (caseRow));
  /** @type {any[]} */
  const dispatched = [];
  const save = createCaseReviewSaveEffect({
    saveQueue: queue,
    caseId: () => 'c1',
    dispatch: (action) => dispatched.push(action),
    now: () => new Date('2026-07-23T09:30:00.000Z'),
  });

  save.onHoldChanged(true);
  await queue.whenIdle();
  save.onHoldChanged(false);
  await queue.whenIdle();

  assert.deepEqual(patches, [
    {
      onHold: true,
      placedOnHoldAt: '2026-07-23T09:30:00.000Z',
    },
    { onHold: false, placedOnHoldAt: null },
  ]);
  assert.deepEqual(dispatched, [
    {
      type: 'case/on-hold-changed',
      onHold: true,
      placedOnHoldAt: '2026-07-23T09:30:00.000Z',
    },
    {
      type: 'case/on-hold-changed',
      onHold: false,
      placedOnHoldAt: null,
    },
  ]);
});

test('save effect: conflict status re-enters route state through dispatch', async () => {
  const queue = new SaveQueue(
    /** @type {any} */ ({
      async patchCase() {
        return { ok: false, status: 412 };
      },
      async getCase() {
        return {
          ...caseRow,
          answers: { remote: { value: 'changed' } },
          etag: 'e2',
        };
      },
    }),
    { debounceMs: 0 }
  );
  queue.loadCase(/** @type {any} */ (caseRow));
  /** @type {import('../src/services/save-queue.js').SaveStatus[]} */
  const statuses = [];
  const dispose = observeSaveStatus(queue, (action) =>
    statuses.push(action.status)
  );

  queue.enqueue('c1', 'answers', { q1: { value: 'Yes' } });
  await queue.whenIdle();
  await flush();
  dispose();

  assert.deepEqual(statuses, ['saved', 'saving', 'conflict']);
});

test('route: mock-mode store shell keeps Review working at the existing URL', async () => {
  const qNeeds = exampleReviewConfig.questions.find(
    (question) => question.id === 'q-needs'
  );
  assert.ok(qNeeds);
  let storedRow = {
    ...caseRow,
    caseType: 'example-review',
    answers: { 'q-needs': { value: 'No' } },
  };
  /** @type {any[]} */
  const patches = [];
  const client = {
    async getCase() {
      return storedRow;
    },
    async getCurrentUser() {
      return chrome.currentUser;
    },
    async getBankVersion() {
      return null;
    },
    async resolveUsers() {
      return {};
    },
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      storedRow = { ...storedRow, ...fields, etag: 'e2' };
      return { ok: true, status: 200, data: storedRow };
    },
  };
  const saveQueue = new SaveQueue(/** @type {any} */ (client), {
    debounceMs: 0,
  });
  const context = /** @type {any} */ ({
    client,
    saveQueue,
    currentUser: chrome.currentUser,
    capabilities: chrome.permissions,
    chrome,
  });
  const previousSearch = location.search;
  const previousHash = location.hash;
  location.search = '?mock=1';
  location.hash = '#/case/example-review/c1';
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    context
  );
  let state = slice.initialState;
  const container = document.createElement('main');
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen(
      /** @type {EventTarget} */ target,
      /** @type {string} */ type,
      /** @type {EventListenerOrEventListenerObject} */ listener
    ) {
      target.addEventListener(type, listener);
    },
    isActive: () => true,
  };
  slice.render(container, state, tools);
  const dispose = slice.start?.(tools);
  await waitFor(
    () => state.routes.caseReview.snapshot?.loaded === true,
    'store-driven Case Review load'
  );

  assert.equal(state.routes.caseReview.snapshot?.loaded, true);
  // The tab is retitled with the Case Reference and Case Type once the Case
  // loads: it is the text Edge pastes for a copied link to this Case.
  assert.equal(document.title, 'Config-driven Case · Example Review — CORA');
  // Appeal Review is not among them: this persona is a Reviewer, and the
  // Section is Controls-only. Neither is Appeal Request: that tab belongs to
  // the Case Type's configured appeal raiser, and a Reviewer never raises one.
  assert.equal(queryAllByRole(container, 'tab').length, 5);
  assert.match(container.textContent, /Ada Lovelace/);
  fireEvent(getByRole(container, 'tab', { name: 'Notes' }), 'click');
  assert.equal(state.routes.caseReview.activeTab, 'notes');
  assert.equal(location.hash, '#/case/example-review/c1');

  const reviewPanel = queryAllByRole(container, 'tabpanel').find(
    (panel) => panel.getAttribute('id') === 'case-panel-questions'
  );
  assert.ok(reviewPanel, 'store-driven Review panel remains mounted');
  fireEvent(answerOption(reviewPanel, 'q-welcome', 'Yes'), 'change');
  await saveQueue.whenIdle();
  await flush();

  assert.deepEqual(patches, [
    {
      answers: {
        'q-needs': { value: 'No' },
        'q-welcome': { value: 'Yes' },
      },
    },
  ]);
  assert.equal(state.routes.caseReview.saveStatus, 'saved');
  const allAnsweredBeforeGeneralQuestion =
    state.routes.caseReview.snapshot?.allAnswered;

  // A General Question travels the same Answer path: one namespaced key added
  // to the Answers blob, written by the same SaveQueue, leaving the Question
  // Definition answers and the computed Outcome untouched.
  const outcomeOf = () => {
    const snapshot = state.routes.caseReview.snapshot;
    assert.ok(snapshot?.config, 'loaded snapshot carries its Case Type config');
    return snapshot.config.computeOutcome(snapshot.answers);
  };
  const outcomeBefore = outcomeOf();
  const channel = getByRole(reviewPanel, 'combobox', {
    name: 'How was this Case reviewed?',
  });
  channel.value = 'Call recording';
  fireEvent(channel, 'change');
  await saveQueue.whenIdle();
  await flush();

  assert.deepEqual(patches[1], {
    answers: {
      'q-needs': { value: 'No' },
      'q-welcome': { value: 'Yes' },
      'general:reviewChannel': { value: 'Call recording' },
    },
  });
  assert.deepEqual(outcomeOf(), outcomeBefore);
  assert.equal(
    state.routes.caseReview.snapshot?.allAnswered,
    allAnsweredBeforeGeneralQuestion
  );

  fireEvent(getByRole(container, 'tab', { name: 'Issues' }), 'click');
  const issuesPanel = container.querySelector('#case-panel-issues');
  assert.equal(issuesPanel?.querySelector('cora-capture-groups'), null);
  const capture = /** @type {any} */ (
    issuesPanel?.querySelector('.cora-capture-input')
  );
  assert.ok(capture, 'configured Issue Capture field is rendered directly');
  capture.value = 'Agent rushed';
  fireEvent(capture, 'change');
  await saveQueue.whenIdle();
  await flush();

  assert.equal(
    issuesPanel?.querySelector('.cora-remediation-freeform-input'),
    null,
    'nothing to record until the Reviewer says remediation is required'
  );
  const requiredYes = /** @type {any} */ (
    issuesPanel?.querySelector('.cora-remediation-required-radio')
  );
  assert.ok(requiredYes, 'the Remediation Required decision is rendered');
  fireEvent(requiredYes, 'change');
  await saveQueue.whenIdle();
  await flush();

  const freeForm = /** @type {any} */ (
    issuesPanel?.querySelector('.cora-remediation-freeform-input')
  );
  assert.ok(freeForm, 'free-form Remediation Action input is rendered');
  freeForm.value = 'Coach the agent';
  fireEvent(freeForm, 'change');
  await saveQueue.whenIdle();
  await flush();

  const action = /** @type {any} */ (
    issuesPanel?.querySelector('.cora-remediation-action-checkbox')
  );
  assert.ok(action, 'configured Remediation Action is rendered');
  action.checked = true;
  fireEvent(action, 'change');
  await saveQueue.whenIdle();
  await flush();

  const savedAnswer = /** @type {any} */ (patches.at(-1)?.answers?.['q-needs']);
  assert.ok(savedAnswer);
  assert.deepEqual(savedAnswer.remediationActions, [
    {
      id: 'q-needs-ra-0',
      text: 'Retrain agent on needs-identification protocol.',
    },
  ]);
  assert.deepEqual(savedAnswer.capture, {
    rootCause: 'Agent rushed',
  });
  assert.equal(savedAnswer.freeFormRemediation, 'Coach the agent');
  assert.equal(savedAnswer.remediationRequired, 'yes');

  const onHold = getByRole(container, 'button', { name: 'On hold' });
  assert.equal(onHold.getAttribute('aria-pressed'), 'false');
  fireEvent(onHold, 'click');
  await saveQueue.whenIdle();
  await flush();
  const holdPatch = /** @type {any} */ (patches.at(-1));
  assert.equal(holdPatch?.onHold, true);
  assert.equal(typeof holdPatch?.placedOnHoldAt, 'string');
  assert.equal(
    getByRole(container, 'button', { name: 'On hold' }).getAttribute(
      'aria-pressed'
    ),
    'true'
  );

  fireEvent(getByRole(container, 'button', { name: 'On hold' }), 'click');
  await saveQueue.whenIdle();
  await flush();
  assert.deepEqual(patches.at(-1), {
    onHold: false,
    placedOnHoldAt: null,
  });

  const patchCountBeforeRapidToggle = patches.length;
  const rapidToggle = getByRole(container, 'button', { name: 'On hold' });
  fireEvent(rapidToggle, 'click');
  fireEvent(rapidToggle, 'click');
  await saveQueue.whenIdle();
  await flush();
  assert.equal(patches.length, patchCountBeforeRapidToggle + 1);
  assert.deepEqual(patches.at(-1), {
    onHold: false,
    placedOnHoldAt: null,
  });
  assert.equal(
    getByRole(container, 'button', { name: 'On hold' }).getAttribute(
      'aria-pressed'
    ),
    'false'
  );

  if (typeof dispose === 'function') dispose();
  location.search = previousSearch;
  location.hash = previousHash;
});

test('route: a rejected save surfaces the conflict banner in the mounted page', async () => {
  let storedRow = {
    ...caseRow,
    caseType: 'example-review',
    answers: { 'q-needs': { value: 'No' } },
  };
  const client = {
    async getCase() {
      return storedRow;
    },
    async getCurrentUser() {
      return chrome.currentUser;
    },
    async getBankVersion() {
      return null;
    },
    async resolveUsers() {
      return {};
    },
    async patchCase() {
      return { ok: false, status: 412 };
    },
  };
  const saveQueue = new SaveQueue(/** @type {any} */ (client), {
    debounceMs: 0,
  });
  const context = /** @type {any} */ ({
    client,
    saveQueue,
    currentUser: chrome.currentUser,
    capabilities: chrome.permissions,
    chrome,
  });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    context
  );
  let state = slice.initialState;
  const container = document.createElement('main');
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen(
      /** @type {EventTarget} */ target,
      /** @type {string} */ type,
      /** @type {EventListenerOrEventListenerObject} */ listener
    ) {
      target.addEventListener(type, listener);
    },
    isActive: () => true,
  };

  let dispose;
  try {
    slice.render(container, state, tools);
    dispose = slice.start?.(tools);
    await waitFor(
      () => state.routes.caseReview.snapshot?.loaded === true,
      'store-driven Case Review load'
    );

    // Divergent remote Answers are what make the stale ETag a conflict the
    // Reviewer must see, rather than a write the queue can silently retry.
    storedRow = {
      ...storedRow,
      answers: { 'q-needs': { value: 'Yes' } },
      etag: 'e2',
    };

    fireEvent(answerOption(container, 'q-welcome', 'Yes'), 'change');
    await saveQueue.whenIdle();
    await flush();

    assert.equal(state.routes.caseReview.saveStatus, 'conflict');
    const banner = container.querySelector('.cora-banner-conflict');
    assert.ok(banner, 'the rejected write reaches the page as a banner');
    assert.equal(banner.getAttribute('role'), 'alert');
    assert.equal(banner.getAttribute('aria-live'), 'assertive');
    assert.match(container.textContent, /edited in another tab/);
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});

test('route: the Remediation tab resolves a Question through the store seam', async () => {
  let storedRow = {
    ...caseRow,
    status: 'Actions In Progress',
    caseType: 'example-review',
    answers: {
      'q-needs': {
        value: 'No',
        remediationActions: [{ id: 'sent-1', text: 'Coach the agent' }],
      },
    },
  };
  /** @type {any[]} */
  const patches = [];
  const client = {
    async getCase() {
      return storedRow;
    },
    async getCurrentUser() {
      return chrome.currentUser;
    },
    async getBankVersion() {
      return null;
    },
    async resolveUsers() {
      return {};
    },
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      storedRow = { ...storedRow, ...fields, etag: 'e2' };
      return { ok: true, status: 200, data: storedRow };
    },
  };
  const saveQueue = new SaveQueue(/** @type {any} */ (client), {
    debounceMs: 0,
  });
  const context = /** @type {any} */ ({
    client,
    saveQueue,
    currentUser: chrome.currentUser,
    capabilities: chrome.permissions,
    chrome,
  });
  const previousSearch = location.search;
  const previousHash = location.hash;
  location.search = '?mock=1';
  location.hash = '#/case/example-review/c1';
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    context
  );
  let state = slice.initialState;
  const container = document.createElement('main');
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen(
      /** @type {EventTarget} */ target,
      /** @type {string} */ type,
      /** @type {EventListenerOrEventListenerObject} */ listener
    ) {
      target.addEventListener(type, listener);
    },
    isActive: () => true,
  };

  let dispose;
  try {
    slice.render(container, state, tools);
    dispose = slice.start?.(tools);
    await waitFor(
      () => state.routes.caseReview.snapshot?.loaded === true,
      'store-driven remediation tracking load'
    );

    fireEvent(getByRole(container, 'tab', { name: 'Remediation' }), 'click');
    const status = /** @type {any} */ (
      container.querySelector('.cora-tracking-status-select')
    );
    assert.ok(status, 'the resolution control is rendered');
    status.value = 'complete';
    fireEvent(status, 'change');
    await saveQueue.whenIdle();
    await flush();

    assert.deepEqual(
      patches.at(-1)?.answers?.['q-needs']?.remediationStatus,
      { status: 'complete' },
      JSON.stringify(patches)
    );
  } finally {
    if (typeof dispose === 'function') dispose();
    location.search = previousSearch;
    location.hash = previousHash;
  }
});

test('route: a read-only Reviewer on a reportable Case writes no Answer', async () => {
  // The single Answer writer is only as safe as the guards it is handed. A
  // Completed Case is read-only for its Reviewer, so the Review tab still
  // renders its controls — disabled — and firing one must reach neither the
  // store nor the SaveQueue.
  const storedRow = {
    ...caseRow,
    status: 'Completed',
    completedAt: '2026-01-01T00:00:00Z',
    caseType: 'example-review',
    answers: { 'q-needs': { value: 'No' } },
  };
  /** @type {any[]} */
  const patches = [];
  const client = {
    async getCase() {
      return storedRow;
    },
    async getCurrentUser() {
      return chrome.currentUser;
    },
    async getBankVersion() {
      return null;
    },
    async getVersionedExport() {
      return null;
    },
    async resolveUsers() {
      return {};
    },
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      return { ok: true, status: 200, data: storedRow };
    },
  };
  const saveQueue = new SaveQueue(/** @type {any} */ (client), {
    debounceMs: 0,
  });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    /** @type {any} */ ({
      client,
      saveQueue,
      currentUser: chrome.currentUser,
      capabilities: chrome.permissions,
      chrome,
    })
  );
  let state = slice.initialState;
  const container = document.createElement('main');
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen() {},
    isActive: () => true,
  };

  let dispose;
  try {
    slice.render(container, state, tools);
    dispose = slice.start?.(tools);
    await waitFor(
      () => state.routes.caseReview.snapshot?.loaded === true,
      'store-driven read-only Case Review load'
    );

    const snapshot = state.routes.caseReview.snapshot;
    assert.equal(snapshot?.access.questions, 'read-only');
    assert.equal(snapshot?.machine?.canEditIssues, false);

    // The Review tab still renders its (disabled) controls.
    const option = answerOption(container, 'q-welcome', 'Yes');
    fireEvent(option, 'change');
    await saveQueue.whenIdle();
    await flush();

    assert.deepEqual(patches, [], 'no Answer reaches the SaveQueue');
    assert.deepEqual(
      state.routes.caseReview.snapshot?.answers,
      storedRow.answers,
      'and none reaches the store'
    );
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});

test('route: sequential Answer edits accumulate', async () => {
  // The main reviewer flow: answer one Question, then another, then another.
  // Question cards are memoised on `[answer, access]`, so an edit rebuilds only
  // its own card; every other card keeps the `onchange` closure from the
  // previous render. A callback that captured that render's Answers would
  // compute each edit against Answers as they stood before the *first* one and
  // write the result straight through the whole-blob PATCH.
  //
  // Three edits, starting from one pre-answered Question, because the loss has
  // two shapes and only the second is obvious:
  //   - `q-channel` is already answered, so re-answering it silently reverts to
  //     the stored value — the key survives, which hides the bug from any
  //     key-only assertion.
  //   - `q-welcome` is then dropped outright by the `q-needs` edit.
  // The three Questions are independent in the fixture bank, which is what
  // keeps the untouched cards cached.
  let storedRow = {
    ...caseRow,
    caseType: 'example-review',
    answers: { 'q-channel': { value: 'Email' } },
  };
  /** @type {any[]} */
  const patches = [];
  const client = {
    async getCase() {
      return storedRow;
    },
    async getCurrentUser() {
      return chrome.currentUser;
    },
    async getBankVersion() {
      return null;
    },
    async resolveUsers() {
      return {};
    },
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      storedRow = { ...storedRow, ...fields, etag: 'e2' };
      return { ok: true, status: 200, data: storedRow };
    },
  };
  const saveQueue = new SaveQueue(/** @type {any} */ (client), {
    debounceMs: 0,
  });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    /** @type {any} */ ({
      client,
      saveQueue,
      currentUser: chrome.currentUser,
      capabilities: chrome.permissions,
      chrome,
    })
  );
  let state = slice.initialState;
  const container = document.createElement('main');
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen() {},
    isActive: () => true,
  };

  let dispose;
  try {
    slice.render(container, state, tools);
    dispose = slice.start?.(tools);
    await waitFor(
      () => state.routes.caseReview.snapshot?.loaded === true,
      'store-driven Case Review load'
    );

    for (const [questionId, option] of [
      ['q-channel', 'Phone'], // over the stored Email
      ['q-welcome', 'Yes'],
      ['q-needs', 'Yes'],
    ]) {
      fireEvent(answerOption(container, questionId, option), 'change');
      await saveQueue.whenIdle();
      await flush();
    }

    const accumulated = {
      'q-channel': { value: 'Phone' },
      'q-welcome': { value: 'Yes' },
      'q-needs': { value: 'Yes' },
    };
    assert.deepEqual(
      patches.at(-1),
      { answers: accumulated },
      'each edit is written on top of the last, not instead of it'
    );
    assert.deepEqual(state.routes.caseReview.snapshot?.answers, accumulated);
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});

test('route: the Remediation Required decision writes through the single Answer effect', async () => {
  // The decision is an Answer edit like any other, and "No" is the one edit
  // that takes something away: the actions the Reviewer had already ticked go
  // with it, so the stored Answer never claims remediation the Reviewer has
  // said is not needed.
  let storedRow = {
    ...caseRow,
    caseType: 'example-review',
    answers: { 'q-needs': { value: 'No' } },
  };
  /** @type {any[]} */
  const patches = [];
  const client = {
    async getCase() {
      return storedRow;
    },
    async getCurrentUser() {
      return chrome.currentUser;
    },
    async getBankVersion() {
      return null;
    },
    async resolveUsers() {
      return {};
    },
    async patchCase(/** @type {string} */ _id, /** @type {any} */ fields) {
      patches.push(fields);
      storedRow = { ...storedRow, ...fields, etag: 'e2' };
      return { ok: true, status: 200, data: storedRow };
    },
  };
  const saveQueue = new SaveQueue(/** @type {any} */ (client), {
    debounceMs: 0,
  });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    /** @type {any} */ ({
      client,
      saveQueue,
      currentUser: chrome.currentUser,
      capabilities: chrome.permissions,
      chrome,
    })
  );
  let state = slice.initialState;
  const container = document.createElement('main');
  /** @type {any} */
  let tools;
  tools = {
    render,
    dispatch(/** @type {any} */ action) {
      state = slice.reducer(state, action);
      slice.render(container, state, tools);
    },
    listen() {},
    isActive: () => true,
  };

  let dispose;
  try {
    slice.render(container, state, tools);
    dispose = slice.start?.(tools);
    await waitFor(
      () => state.routes.caseReview.snapshot?.loaded === true,
      'store-driven Case Review load'
    );
    tools.dispatch({ type: 'case/tab-selected', id: 'issues' });

    const radio = (/** @type {number} */ index) => {
      const radios = container
        .querySelector('#case-panel-issues')
        ?.querySelectorAll('.cora-remediation-required-radio');
      assert.ok(radios);
      assert.equal(radios.length, 2, 'the decision renders for the failure');
      return /** @type {any} */ (radios[index]);
    };

    fireEvent(radio(0), 'change');
    await saveQueue.whenIdle();
    await flush();
    assert.equal(
      state.routes.caseReview.snapshot?.answers['q-needs']?.remediationRequired,
      'yes'
    );

    const action = /** @type {any} */ (
      container
        .querySelector('#case-panel-issues')
        ?.querySelector('.cora-remediation-action-checkbox')
    );
    assert.ok(action, 'Yes reveals the configured Remediation Actions');
    action.checked = true;
    fireEvent(action, 'change');
    await saveQueue.whenIdle();
    await flush();
    assert.equal(
      patches.at(-1)?.answers?.['q-needs']?.remediationActions?.length,
      1
    );

    fireEvent(radio(1), 'change');
    await saveQueue.whenIdle();
    await flush();
    const answerPatch = [...patches].reverse().find((fields) => fields.answers);
    assert.deepEqual(answerPatch?.answers?.['q-needs'], {
      value: 'No',
      remediationRequired: 'no',
    });
  } finally {
    if (typeof dispose === 'function') dispose();
  }
});

test('view: the Summary rolls up the Reviewer’s General Question answers', () => {
  const generalSnapshot = snapshot();
  generalSnapshot.config.generalQuestions = [
    { key: 'reviewChannel', label: 'How was this reviewed?', type: 'select' },
    { key: 'observations', label: 'Observations', type: 'textarea' },
  ];
  generalSnapshot.answers = {
    ...generalSnapshot.answers,
    'general:observations': { value: 'Nothing systemic here' },
  };

  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: generalSnapshot,
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'summary',
  });

  const panel = renderShippedState(state).container.querySelector(
    '#case-panel-summary'
  );
  assert.match(panel?.textContent ?? '', /ObservationsNothing systemic here/);
  // Unanswered ones stay out rather than showing an empty row.
  assert.doesNotMatch(panel?.textContent ?? '', /How was this reviewed\?/);
});

test('the Review tab and the Summary put General Questions on the same side, for every placement value', () => {
  // One resolver, two consumers. The interesting inputs are the two legal
  // values, an absent one (the default), and an out-of-vocabulary one — which
  // used to be the case where the two views could disagree, because the Review
  // tab passed a typo straight through while the Summary read it as 'after'.
  /** @param {unknown} placement */
  const sidesFor = (placement) => {
    const generalSnapshot = snapshot();
    generalSnapshot.config.generalQuestions = [
      { key: 'observations', label: 'Observations', type: 'textarea' },
    ];
    generalSnapshot.config.generalQuestionsPlacement = placement;
    generalSnapshot.answers = {
      ...generalSnapshot.answers,
      'general:observations': { value: 'Nothing systemic here' },
    };

    const { container } = renderShippedState(
      caseReviewReducer(createInitialCaseReviewState(chrome), {
        type: 'case/load-finished',
        snapshot: generalSnapshot,
      })
    );

    /**
     * Document-order position of the first element carrying `className`, or -1.
     * @param {any} root
     * @param {string} className
     */
    const positionOf = (root, className) => {
      let seen = 0;
      let found = -1;
      /** @param {any} node */
      const walk = (node) => {
        for (const child of node.childNodes ?? []) {
          seen += 1;
          if (
            found === -1 &&
            String(child.className ?? '')
              .split(' ')
              .includes(className)
          ) {
            found = seen;
          }
          walk(child);
        }
      };
      walk(root);
      return found;
    };

    /**
     * Which side of the anchor block the General Questions sit on, read from
     * the rendered order rather than from any placement value.
     * @param {string} panelId
     * @param {string} generalClass
     * @param {string} anchorClass
     */
    const side = (panelId, generalClass, anchorClass) => {
      const panel = container.querySelector(`#case-panel-${panelId}`);
      const general = positionOf(panel, generalClass);
      const anchor = positionOf(panel, anchorClass);
      assert.ok(general > 0, `${panelId} renders the General Questions`);
      assert.ok(anchor > 0, `${panelId} renders the anchor block`);
      return general < anchor ? 'before' : 'after';
    };

    return {
      review: side(
        'questions',
        'cora-general-questions',
        'cora-question-panel'
      ),
      summary: side(
        'summary',
        'cora-summary-general-questions',
        'cora-summary-details'
      ),
    };
  };

  assert.deepEqual(sidesFor('before'), { review: 'before', summary: 'before' });
  assert.deepEqual(sidesFor('after'), { review: 'after', summary: 'after' });
  assert.deepEqual(sidesFor(undefined), { review: 'after', summary: 'after' });
  assert.deepEqual(sidesFor('beneath'), { review: 'after', summary: 'after' });
});

test('panel map: a tab switch keeps every panel mounted and its nodes identical', () => {
  const view = renderShippedState(
    caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: snapshot(),
    })
  );
  view.dispatch({ type: 'case/tab-selected', id: 'notes' });
  const notesPanel = /** @type {any} */ (
    view.container.querySelector('#case-panel-notes')
  );
  const notesField = queryAllByRole(
    /** @type {any} */ (notesPanel),
    'textbox'
  )[0];
  assert.ok(notesField, 'the Notes panel renders an editable field');

  // Caret and focus survive a tab switch only because panels stay in the DOM
  // and render() patches them in place. Node identity is the mechanism: a
  // re-created field would render identically and lose the caret silently.
  view.dispatch({ type: 'case/tab-selected', id: 'summary' });
  assert.equal(notesPanel?.hidden, true, 'the Notes panel is hidden, not gone');
  view.dispatch({ type: 'case/tab-selected', id: 'notes' });
  assert.equal(
    view.container.querySelector('#case-panel-notes'),
    notesPanel,
    'the same panel element comes back'
  );
  assert.equal(
    queryAllByRole(/** @type {any} */ (notesPanel), 'textbox')[0],
    notesField,
    'the same field element comes back'
  );
  assert.equal(notesPanel?.hidden, false);
  view.dispose();
});

// The banner is present from the first render and never changes, so the
// live-region attributes will not announce anything — a live region has to be in
// the DOM before its contents change. They are kept because they cost nothing and
// correctly describe the node's role; what this test checks is the banner's
// presence, copy and attributes, not an announcement.
test('a Case whose as-reviewed Question Bank is unavailable renders a status-role warning banner', () => {
  const warned = snapshot();
  warned.caseRow = { ...warned.caseRow, status: 'Reported' };
  warned.versionWarning = 'as-reviewed version unavailable';
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: warned,
  });
  const view = renderShippedState(state);
  const banner = view.container.querySelector('.cora-banner-warning');
  assert.ok(banner, 'the version warning is rendered');
  assert.equal(banner.getAttribute('role'), 'status');
  assert.equal(banner.getAttribute('aria-live'), 'polite');
  assert.match(banner.textContent, /as-reviewed Question Bank/);
  assert.match(banner.textContent, /current Question Bank/);
  view.dispose();
});

test('a Case with a resolved as-reviewed snapshot renders no warning', () => {
  const resolved = snapshot();
  resolved.caseRow = { ...resolved.caseRow, status: 'Reported' };
  resolved.versionWarning = null;
  resolved.bankVersion = 'abc123';
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: resolved,
  });
  const view = renderShippedState(state);
  assert.equal(view.container.querySelector('.cora-banner-warning'), null);
  view.dispose();
});

test('an In-progress Case renders no version warning', () => {
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  const view = renderShippedState(state);
  assert.equal(view.container.querySelector('.cora-banner-warning'), null);
  view.dispose();
});

/**
 * Start the real route slice against a Case load the test releases by hand, so
 * the mount lifetime can be ended while the load is still in flight.
 * @param {{ getCase: (...args: any[]) => Promise<any> }} clientOverrides
 */
function startPendingLoadRoute(clientOverrides) {
  const client = /** @type {any} */ ({
    getCurrentUser: async () => chrome.currentUser,
    getBankVersion: async () => null,
    getVersionedExport: async () => null,
    resolveUsers: async () => ({}),
    searchPeople: async () => [],
    ...clientOverrides,
  });
  const saveQueue = new SaveQueue(client, { debounceMs: 0 });
  const slice = createRouteSlice(
    { caseType: 'example-review', id: 'c1' },
    /** @type {any} */ ({ client, saveQueue, chrome })
  );
  /** @type {any[]} */
  const actions = [];
  /** @type {Map<string, Function>} */
  const listeners = new Map();
  let active = true;
  const teardown = slice.start(
    /** @type {any} */ ({
      render,
      dispatch: (/** @type {any} */ action) => actions.push(action),
      listen: captureListeners(listeners),
      isActive: () => active,
    })
  );
  return {
    actions,
    listeners,
    dispose() {
      active = false;
      teardown?.();
    },
  };
}

/** A promise the test releases by hand, created before the route asks for it. */
function deferred() {
  /** @type {(value: any) => void} */
  let release = () => {};
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * Drain the awaited turns of the Case load. Microtasks only, and every test
 * using it also asserts the still-mounted control route did dispatch, so a
 * drain that were too short would fail the test rather than fake a pass.
 */
async function drain() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

test('Alt+C toggles the Conversation panel from the document keydown shortcut', () => {
  const route = startPendingLoadRoute({ getCase: () => new Promise(() => {}) });
  const onKeydown = route.listeners.get('keydown');
  assert.equal(typeof onKeydown, 'function');
  const press = (/** @type {any} */ event) =>
    /** @type {any} */ (onKeydown)(event);

  press({ altKey: true, code: 'KeyC' });
  // Neither half of the shortcut alone toggles anything.
  press({ altKey: false, code: 'KeyC' });
  press({ altKey: true, code: 'KeyD' });

  assert.deepEqual(
    route.actions.filter(
      (action) => action.type === 'case/conversation-toggled'
    ),
    [{ type: 'case/conversation-toggled' }],
    'only Alt+C toggles, and it toggles once per press'
  );
  route.dispose();
});

test('a Case load resolving after unmount dispatches nothing', async () => {
  const pendingMounted = deferred();
  const mounted = startPendingLoadRoute({
    getCase: () => pendingMounted.promise,
  });
  const pendingUnmounted = deferred();
  const unmounted = startPendingLoadRoute({
    getCase: () => pendingUnmounted.promise,
  });
  unmounted.dispose();

  pendingMounted.release({ ...caseRow });
  pendingUnmounted.release({ ...caseRow });
  await drain();

  assert.equal(
    mounted.actions.some((action) => action.type === 'case/load-finished'),
    true,
    'the still-mounted route must finish its load'
  );
  assert.deepEqual(
    unmounted.actions.filter((action) => action.type === 'case/load-finished'),
    []
  );
  mounted.dispose();
});

test('a conversation refresh resolving after unmount dispatches nothing', async () => {
  // The visibilitychange handler is invoked synchronously below, before the
  // Case load has finished awaiting its Case Type config — so the refresh is
  // the first `getCase` and the load, which stays pending, is the second.
  /** @param {Promise<any>} refresh */
  const startRefreshRoute = (refresh) => {
    let calls = 0;
    return startPendingLoadRoute({
      getCase: () => (++calls === 1 ? refresh : new Promise(() => {})),
    });
  };
  const pendingMounted = deferred();
  const mounted = startRefreshRoute(pendingMounted.promise);
  const pendingUnmounted = deferred();
  const unmounted = startRefreshRoute(pendingUnmounted.promise);

  for (const route of [mounted, unmounted]) {
    const onVisibilityChange = route.listeners.get('visibilitychange');
    assert.equal(typeof onVisibilityChange, 'function');
    /** @type {any} */ (onVisibilityChange)();
  }
  unmounted.dispose();

  const row = { ...caseRow, conversation: [{ id: 'm1' }] };
  pendingMounted.release(row);
  pendingUnmounted.release(row);
  await drain();

  assert.equal(
    mounted.actions.some(
      (action) => action.type === 'case/conversation-changed'
    ),
    true,
    'the still-mounted route must apply the refreshed Conversation'
  );
  assert.deepEqual(
    unmounted.actions.filter(
      (action) => action.type === 'case/conversation-changed'
    ),
    []
  );
  mounted.dispose();
});

test('conversationPanelMode reads the query string it is given', () => {
  assert.equal(conversationPanelMode('?conversation=sidebar'), 'sidebar');
  assert.equal(
    conversationPanelMode('?mock=1'),
    'popover',
    'no ?conversation= is the popover default'
  );
  assert.equal(conversationPanelMode(''), 'popover');
});

test('conversationPanelMode defaults to the current page query string', () => {
  // The `globalThis.location?.` default is what replaced the
  // `typeof location === 'undefined'` sniff, so the no-location case is
  // the branch that has to be exercised — a Node harness driving Case Review
  // has no `location` at all. Same shape as tests/question-bank-flags.test.js,
  // the precedent this default follows.
  const original = /** @type {any} */ (globalThis).location;
  try {
    /** @type {any} */ (globalThis).location = {
      search: '?conversation=sidebar',
    };
    assert.equal(conversationPanelMode(), 'sidebar');
    /** @type {any} */ (globalThis).location = { search: '' };
    assert.equal(conversationPanelMode(), 'popover');
    /** @type {any} */ (globalThis).location = undefined;
    assert.equal(
      conversationPanelMode(),
      'popover',
      'no location at all still resolves the Conversation default'
    );
  } finally {
    /** @type {any} */ (globalThis).location = original;
  }
});

test('route: the header Conversation button toggles the Conversation panel', () => {
  const toggleSnapshot = snapshot();
  toggleSnapshot.machine = { canToggleConversation: true };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: toggleSnapshot,
  });

  const { container, actions } = renderShippedState(state);
  const host = /** @type {any} */ (
    container.querySelector('.cora-case-review__conversation')
  );
  // The Conversation starts collapsed on every load, so the button is
  // the only way in.
  assert.equal(host.hidden, true);

  fireEvent(
    getByRole(container, 'button', {
      name: 'Toggle conversation panel (⌥C / Alt+C)',
    }),
    'click'
  );
  assert.deepEqual(actions, [{ type: 'case/conversation-toggled' }]);
  assert.equal(host.hidden, false, 'the panel the button dispatched for opens');
});

/** A Case whose one applicable Question failed and carries a Remediation Action. */
function remediationSnapshot() {
  const answers = {
    q1: {
      value: 'No',
      remediationRequired: 'yes',
      remediationActions: [{ id: 'q1-ra-0', text: 'Fix it' }],
    },
  };
  const catalogue = [
    {
      id: 'q1',
      text: 'Question one',
      responseType: 'yes-no-na',
      failureValues: ['No'],
      remediationActions: ['Fix it'],
      deprecated: false,
    },
  ];
  const base = snapshot();
  return {
    ...base,
    answers,
    catalogue,
    applicableQuestions: catalogue,
    caseRow: { ...caseRow, status: 'Actions In Progress', answers },
    access: { ...base.access, remediation: 'read-only' },
    machine: { canToggleConversation: true, roles: ['responsibleParty'] },
  };
}

test('route: the Remediation tab’s Open conversation button opens the Conversation panel', () => {
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: remediationSnapshot(),
  });
  state = caseReviewReducer(state, {
    type: 'case/tab-selected',
    id: 'remediation',
  });

  const { container, actions } = renderShippedState(state);
  const host = /** @type {any} */ (
    container.querySelector('.cora-case-review__conversation')
  );
  assert.equal(host.hidden, true);

  const open = container
    .querySelector('#case-panel-remediation')
    ?.querySelector('.cora-remediation-conversation-btn');
  assert.ok(open, 'the Remediation pointer to the Conversation is rendered');
  fireEvent(open, 'click');
  assert.deepEqual(actions, [{ type: 'case/conversation-toggled' }]);
  assert.equal(host.hidden, false);
});

test('route: collapsing an Issue Capture Group dispatches the route’s toggle action', () => {
  const base = remediationSnapshot();
  const captureSnapshot = {
    ...base,
    access: { ...base.access, issues: 'edit' },
    machine: { canEditIssues: true },
    config: {
      ...base.config,
      captureGroups: [
        {
          key: 'context',
          label: 'Context',
          collapsed: false,
          fields: [{ key: 'summary', label: 'What happened', type: 'text' }],
        },
      ],
    },
  };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: captureSnapshot,
  });
  state = caseReviewReducer(state, { type: 'case/tab-selected', id: 'issues' });

  const { container, actions } = renderShippedState(state);
  /** @returns {any} */
  const group = () =>
    container
      .querySelector('#case-panel-issues')
      ?.querySelector('.cora-capture-group-header');
  assert.equal(group()?.getAttribute('aria-expanded'), 'true');

  fireEvent(group(), 'click');
  assert.deepEqual(actions, [
    {
      type: 'case/capture-group-toggled',
      questionId: 'q1',
      groupKey: 'context',
      collapsed: true,
    },
  ]);
  assert.equal(
    group()?.getAttribute('aria-expanded'),
    'false',
    'the group the click dispatched for is the group that collapsed'
  );
});

test('case review slice: navigating away aborts the in-flight Case read with no error UI', async () => {
  const controller = new AbortController();
  let aborted = false;
  /** @type {any[]} */
  const actions = [];
  // No `caseType` param, so `CaseLoader.load()` skips the manifest and parks on
  // the Case read itself — which settles only when the caller aborts.
  const context = /** @type {any} */ ({
    client: {
      getCase: (/** @type {any} */ _id, /** @type {any} */ opts = {}) =>
        new Promise((_resolve, reject) => {
          opts.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(opts.signal.reason);
          });
        }),
      getCurrentUser: async () => ({ id: 'reviewer', groups: [] }),
    },
    saveQueue: { subscribeStatus: () => () => {} },
    chrome: { currentUser: { id: 'reviewer' }, permissions: {} },
  });
  const slice = createRouteSlice({ id: 'c1' }, context);

  slice.start(
    /** @type {any} */ ({
      context,
      params: { id: 'c1' },
      dispatch: (/** @type {any} */ action) => actions.push(action),
      listen: () => {},
      isActive: () => !controller.signal.aborted,
      signal: controller.signal,
    })
  );
  controller.abort();

  // An unhandled AbortError rejection fails the run under `node --test`, so
  // draining here also proves the load handles its own abort.
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(aborted, true, 'the in-flight Case read was cancelled');
  assert.equal(
    actions.some((action) => action.type === 'case/load-finished'),
    false,
    'the aborted load hands no snapshot to the store'
  );
});

test('case review slice: the read carries the signal while the write path keeps the raw client', async () => {
  /** @type {any} */
  let readOptions = null;
  /** @type {any[]} */
  const loadedByQueue = [];
  const readRow = makeCaseRow({
    id: 'c1',
    caseType: 'example-review',
    assignedReviewer: 'reviewer',
  });
  const context = /** @type {any} */ ({
    client: {
      getCase: async (/** @type {any} */ _id, /** @type {any} */ opts = {}) => {
        readOptions = opts;
        return readRow;
      },
      getCurrentUser: async () => ({ id: 'reviewer', groups: [] }),
      getBankVersion: async () => null,
    },
    // Writes are never cancelled: the queue is handed the Case Row
    // by the loader and holds the boot-built client, not the read wrapper.
    saveQueue: {
      subscribeStatus: () => () => {},
      loadCase: (/** @type {any} */ row) => loadedByQueue.push(row),
    },
    chrome: {
      currentUser: chrome.currentUser,
      permissions: chrome.permissions,
    },
  });
  const signal = new AbortController().signal;
  const slice = createRouteSlice({ id: 'c1' }, context);
  slice.start(
    /** @type {any} */ ({
      context,
      params: { id: 'c1' },
      dispatch: () => {},
      listen: () => {},
      isActive: () => true,
      signal,
    })
  );
  for (let i = 0; i < 20; i += 1) await Promise.resolve();

  assert.equal(readOptions?.signal, signal, 'the Case read carries the signal');
  assert.deepEqual(
    loadedByQueue,
    [readRow],
    'the SaveQueue still receives the loaded Case Row'
  );
});

// --- End-to-end: a Case Type renames every Section ---

/**
 * A Case whose roles and status leave no Section hidden, so one render can
 * check every caption at once: the viewer is the Assigned Reviewer (Details,
 * Review, Issues, Notes), the Journey Owner the Case Type routes appeals to
 * (Appeal), and Controls (Appeal Review, Amend Outcome); the Case is Completed
 * with an open Appeal and one failed Question carrying remediation, which is
 * what opens the Remediation tab.
 */
function everySectionVisibleCase() {
  /** @type {any[]} */
  const catalogue = [
    {
      id: 'q1',
      text: 'Question one',
      responseType: 'yes-no-na',
      failureValues: ['No'],
      deprecated: false,
    },
  ];
  /** @type {any} */
  const row = {
    ...caseRow,
    status: 'Completed',
    completedAt: '2026-05-04',
    notes: 'Reviewer note',
    managerCheckRequired: true,
    answers: {
      q1: {
        value: 'No',
        remediationRequired: 'yes',
        freeFormRemediation: 'Write to the customer',
      },
    },
    appeals: [
      {
        id: 'a1',
        state: 'open',
        rationale: 'Please look again',
        raisedBy: 'u1',
        raisedAt: '2026-05-05',
      },
    ],
  };
  /** @type {any} */
  const config = {
    detailFields: [{ key: 'customerName', label: 'Customer name' }],
    captureGroups: [],
    appeal: { raisedBy: 'journeyOwner' },
    outcomeOptions: [{ id: 'pass', wording: 'Compliant', severity: 0 }],
    computeOutcome: () => ({ outcome: 'pass' }),
  };
  /** @type {any[]} */
  const roles = ['assignedReviewer', 'journeyOwner', 'controls'];
  /** @type {any} */
  const access = {};
  for (const section of sectionIds()) {
    access[section] = evaluateAccess(section, roles, row, config, catalogue);
  }
  // The two Appeal Sections come from the access policy rather than the
  // switched-off resolver, so this fixture keeps its name: every Section
  // visible, so the renaming assertions below cover all nine panels.
  for (const section of /** @type {any[]} */ ([
    'appealRequest',
    'appealReview',
  ])) {
    access[section] = roles
      .map((role) => matrixMode(section, role, row, config))
      .find((mode) => mode !== 'hidden');
  }
  return { row, config, catalogue, access };
}

test('a Case Type that renames every Section renames every tab and every heading', () => {
  const { row, config, catalogue, access } = everySectionVisibleCase();

  assert.deepEqual(
    Object.entries(access).filter(([, mode]) => mode === 'hidden'),
    [],
    'the fixture must leave every Section visible, or the render skips its panel'
  );

  const sectionLabels = resolveSectionLabels({
    sectionLabels: {
      details: 'Background',
      questions: { tab: 'Assess', heading: 'Assessment' },
      issues: 'Findings',
      remediation: 'Fix-ups',
      summary: 'Wrap-up',
      notes: 'Scribbles',
      conversation: 'Chat',
      appealRequest: 'Challenge',
      appealReview: 'Challenge Review',
      amendOutcome: 'Correct Outcome',
      managerCheck: 'Manager review',
    },
  });

  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: /** @type {any} */ ({
      ...snapshot(),
      caseRow: row,
      config,
      catalogue,
      applicableQuestions: catalogue,
      answers: row.answers,
      allAnswered: true,
      summarySections: ['details', 'questions', 'issues', 'notes'],
      access,
      sectionLabels,
    }),
  });
  const { container } = renderShippedState(state);

  // Compared as sets: this test is about renaming, so it asserts that every
  // tab carries its configured caption and none keeps its default. Tab order
  // is `tabEntries`' contract, held by section-registry.test.js alone.
  const tabNames = queryAllByRole(container, 'tab').map(
    (tab) => tab.textContent
  );
  assert.deepEqual(
    [...tabNames].sort(),
    [
      'Background',
      'Assess',
      'Findings',
      'Fix-ups',
      'Wrap-up',
      'Scribbles',
      'Challenge',
      'Challenge Review',
      'Correct Outcome',
      'Manager review',
    ].sort()
  );

  const headings = queryAllByTag(container, 'h2').map(
    (node) => node.textContent
  );
  for (const expected of [
    'Background',
    'Assessment',
    'Findings',
    'Fix-ups',
    'Wrap-up',
    'Scribbles',
    'Challenge',
    'Challenge Review',
    'Correct Outcome',
    'Manager review',
    'Chat',
  ]) {
    assert.ok(
      headings.includes(expected),
      `expected an h2 reading "${expected}", got ${JSON.stringify(headings)}`
    );
  }

  const blockTitles = queryAllByTag(container, 'h3').map(
    (node) => node.textContent
  );
  for (const expected of [
    'Background',
    'Assessment',
    'Findings',
    'Scribbles',
  ]) {
    assert.ok(
      blockTitles.includes(expected),
      `expected a Summary block titled "${expected}", got ${JSON.stringify(blockTitles)}`
    );
  }
});

// --- A Section's own state ---

test("section state: a Section's slice survives a re-render and starts empty on the next mount", () => {
  // The store is what survives a re-render; a callback holding this instead
  // would lose it the moment the view was rebuilt, which is how an edit was
  // dropped before.
  const seeded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
  seeded.routes.caseReview.sections.someSection = { draft: 'half typed' };

  // Any unrelated action: the page rebuilds its view from every one of these,
  // and none of them may take a Section's state with it.
  let state = seeded;
  for (const action of [
    { type: 'case/tab-selected', id: 'notes' },
    { type: 'case/save-status-changed', status: 'saving' },
    { type: 'case/conversation-toggled' },
  ]) {
    state = caseReviewReducer(state, action);
    assert.deepEqual(
      state.routes.caseReview.sections.someSection,
      { draft: 'half typed' },
      `survives ${action.type}`
    );
  }

  // Teardown is the store being disposed with the mount, so the next mount
  // begins from here: no Section carries anything over from the last Case.
  assert.deepEqual(
    createInitialCaseReviewState(chrome).routes.caseReview.sections,
    {}
  );
});

// --- A Section's own reducer ---

/**
 * A Section that holds a counter and a note, so a test can watch its slice and
 * only its slice move.
 *
 * @param {string} id
 * @returns {any}
 */
function countingSection(id) {
  return {
    id,
    tab: false,
    tabOrder: 99,
    summaryBlock: false,
    summaryOrder: 0,
    showInSummaryDefault: false,
    defaultLabels: { tab: id, heading: id },
    evaluateAccess: () => 'hidden',
    view: () => null,
    reduce: (/** @type {any} */ sectionState, /** @type {any} */ action) => {
      if (action.type !== 'fixture/bumped') return sectionState;
      return { count: (sectionState?.count ?? 0) + 1, by: action.by ?? id };
    },
  };
}

/** @param {() => unknown} run */
async function withFixtureSections(run) {
  const { registerSectionPlugin } = await import('../src/sections/registry.js');
  registerSectionPlugin(countingSection('alphaSection'));
  registerSectionPlugin(countingSection('betaSection'));
  try {
    return await run();
  } finally {
    configureAppSections();
  }
}

/** A real store over the real reducer — a dispatch, not a reducer call. */
async function storeFor() {
  const { createStore } = await import('../src/core/store.js');
  return createStore({
    initialState: caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: snapshot(),
    }),
    reducer: caseReviewReducer,
    onStateChange: () => {},
    schedule: () => {},
  });
}

test("section reducer: a Section's action moves its own slice, through a real dispatch", async () => {
  await withFixtureSections(async () => {
    const store = await storeFor();

    store.dispatch({ type: 'fixture/bumped', section: 'alphaSection' });
    store.dispatch({ type: 'fixture/bumped', section: 'alphaSection' });

    assert.deepEqual(store.getState().routes.caseReview.sections, {
      alphaSection: { count: 2, by: 'alphaSection' },
    });
  });
});

test("section reducer: one Section's action never touches another's slice", async () => {
  await withFixtureSections(async () => {
    const store = await storeFor();

    store.dispatch({ type: 'fixture/bumped', section: 'alphaSection' });
    const alphaSlice = store.getState().routes.caseReview.sections.alphaSection;
    store.dispatch({ type: 'fixture/bumped', section: 'betaSection' });

    const { sections } = store.getState().routes.caseReview;
    assert.deepEqual(sections.betaSection, { count: 1, by: 'betaSection' });
    assert.equal(
      sections.alphaSection,
      alphaSlice,
      "the other Section's slice is the same object, not a rebuilt equal one"
    );
  });
});

test('section reducer: a Section that returns what it was given changes nothing', async () => {
  await withFixtureSections(async () => {
    const store = await storeFor();
    const before = store.getState();

    // Not this Section's action: the fixture hands its slice straight back.
    store.dispatch({ type: 'fixture/ignored', section: 'alphaSection' });

    assert.equal(store.getState(), before, 'no new state, so no re-render');
  });
});

test('section reducer: an action naming an unregistered Section is a no-op', async () => {
  await withFixtureSections(async () => {
    const store = await storeFor();
    const before = store.getState();

    // The ordinary reason for this is a Case Type that does not compose the
    // Section. Not the reducer's place to have an opinion, and certainly not
    // to throw on the render path.
    store.dispatch({ type: 'fixture/bumped', section: 'noSuchSection' });
    store.dispatch({ type: 'fixture/bumped' });

    assert.equal(store.getState(), before);
  });
});

test("section reducer: the page's own branches still win", async () => {
  await withFixtureSections(async () => {
    const store = await storeFor();

    // An action the page answers, carrying a section id as well. The page's
    // branch returns first, so the Section never sees it.
    store.dispatch({
      type: 'case/tab-selected',
      id: 'notes',
      section: 'alphaSection',
    });

    const route = store.getState().routes.caseReview;
    assert.equal(route.activeTab, 'notes');
    assert.deepEqual(route.sections, {});
  });
});

// --- A Section's own actions ---

/**
 * A Section that reports how often its action factory ran and what its view
 * was handed.
 *
 * @param {string} id
 * @param {{ builds: number, seen: any[] }} log
 * @returns {any}
 */
function actionSection(id, log) {
  return {
    id,
    tab: true,
    tabOrder: 90,
    summaryBlock: false,
    summaryOrder: 0,
    showInSummaryDefault: false,
    defaultLabels: { tab: id, heading: id },
    evaluateAccess: () => 'read-only',
    createActions: (/** @type {any} */ { dispatch, sectionId }) => {
      log.builds += 1;
      return {
        edited: (/** @type {string} */ value) =>
          dispatch({ type: 'fixture/edited', section: sectionId, value }),
      };
    },
    view: (/** @type {any} */ ctx) => {
      log.seen.push(ctx.actions);
      return null;
    },
  };
}

test('section actions: built once per mount, and stable across renders', async () => {
  const { registerSectionPlugin } = await import('../src/sections/registry.js');
  const alpha = { builds: 0, seen: /** @type {any[]} */ ([]) };
  const beta = { builds: 0, seen: /** @type {any[]} */ ([]) };
  registerSectionPlugin(actionSection('alphaSection', alpha));
  registerSectionPlugin(actionSection('betaSection', beta));

  try {
    const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: {
        ...snapshot(),
        access: {
          ...snapshot().access,
          alphaSection: 'read-only',
          betaSection: 'read-only',
        },
      },
    });
    const view = renderShippedState(loaded);
    view.dispatch({ type: 'case/save-status-changed', status: 'saving' });

    // Two renders, one build. A factory re-run per render hands out a new
    // function every time, and a memoised card keeps calling the old one.
    assert.equal(alpha.seen.length >= 2, true, 'rendered more than once');
    assert.equal(alpha.builds, 1);
    assert.equal(beta.builds, 1);
    assert.equal(
      alpha.seen[0].alphaSection.edited,
      alpha.seen.at(-1).alphaSection.edited,
      'the same callback survives a re-render'
    );

    // Namespaced, so two Sections cannot collide — and each reaches its own
    // through its own id.
    const actions = alpha.seen.at(-1);
    assert.notEqual(actions.alphaSection, actions.betaSection);
    actions.alphaSection.edited('typed');
    assert.deepEqual(view.actions.at(-1), {
      type: 'fixture/edited',
      section: 'alphaSection',
      value: 'typed',
    });
  } finally {
    configureAppSections();
  }
});

test("section actions: a Section cannot shadow one of the page's own", async () => {
  const { registerSectionPlugin } = await import('../src/sections/registry.js');
  const shadow = { builds: 0, seen: /** @type {any[]} */ ([]) };
  // An id chosen to collide with a PanelActions member. The page's members go
  // in last, so they win; nothing has to throw and no id is reserved.
  registerSectionPlugin(actionSection('editAnswers', shadow));

  try {
    const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
      type: 'case/load-finished',
      snapshot: {
        ...snapshot(),
        access: { ...snapshot().access, editAnswers: 'read-only' },
      },
    });
    renderShippedState(loaded);

    const actions = shadow.seen.at(-1);
    assert.equal(
      typeof actions.editAnswers,
      'function',
      "the page's own member is intact, not replaced by a namespace"
    );
    assert.equal(actions.editAnswers.edited, undefined);
  } finally {
    configureAppSections();
  }
});

// --- A Section's write seam ---

/**
 * A Section that declares what it may persist and persists it.
 *
 * @param {string} id
 * @param {any} writes
 * @param {{ seen: any[] }} log
 * @returns {any}
 */
function writingSection(id, writes, log) {
  return {
    id,
    tab: true,
    tabOrder: 91,
    summaryBlock: false,
    summaryOrder: 0,
    showInSummaryDefault: false,
    defaultLabels: { tab: id, heading: id },
    evaluateAccess: () => 'edit',
    writes,
    createActions: (/** @type {any} */ { persist, persistBlob }) => ({
      persist,
      persistBlob,
    }),
    view: (/** @type {any} */ ctx) => {
      log.seen.push(ctx.actions);
      return null;
    },
  };
}

/**
 * @param {any} writes
 * @param {any} [saveQueue]
 */
async function mountWritingSection(writes, saveQueue = {}) {
  const { registerSectionPlugin } = await import('../src/sections/registry.js');
  const log = { seen: /** @type {any[]} */ ([]) };
  registerSectionPlugin(writingSection('writerSection', writes, log));

  const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: {
      ...snapshot(),
      access: { ...snapshot().access, writerSection: 'edit' },
    },
  });
  const view = renderShippedState(loaded, {
    saveQueue: { subscribeStatus: () => () => {}, ...saveQueue },
  });
  return { view, actions: () => log.seen.at(-1).writerSection };
}

test('section writes: a Section persists a field it declared', async () => {
  /** @type {any[]} */
  const enqueued = [];
  try {
    const { view, actions } = await mountWritingSection(
      { fields: ['notes'] },
      { enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args) }
    );

    actions().persist('notes', 'a reviewer note');

    assert.equal(
      view.state.routes.caseReview.snapshot.caseRow.notes,
      'a reviewer note'
    );
    assert.deepEqual(enqueued, [['c1', 'notes', 'a reviewer note']]);
  } finally {
    configureAppSections();
  }
});

test('section writes: a field the Section did not declare moves nothing', async () => {
  /** @type {any[]} */
  const enqueued = [];
  try {
    const { view, actions } = await mountWritingSection(
      { fields: ['notes'] },
      { enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args) }
    );
    const before = view.state.routes.caseReview.snapshot.caseRow;

    actions().persist('caseJustification', 'not declared');

    assert.equal(view.state.routes.caseReview.snapshot.caseRow, before);
    assert.deepEqual(enqueued, [], 'and nothing is enqueued either');
  } finally {
    configureAppSections();
  }
});

test('section writes: a lifecycle field is refused even when declared, and even raw', async () => {
  /** @type {any[]} */
  const enqueued = [];
  try {
    // Declaring it is the mistake this refuses. `status` and
    // `assignedReviewer` are what `snapshot.machine` and access resolution read
    // from their own load-time copy of the row.
    const { view, actions } = await mountWritingSection(
      { fields: ['status', 'assignedReviewer', 'managerCheckRequired'] },
      { enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args) }
    );
    const before = view.state.routes.caseReview.snapshot.caseRow;

    actions().persist('status', 'Completed');
    actions().persist('assignedReviewer', 'someone@example.com');
    actions().persist('managerCheckRequired', true);
    assert.equal(view.state.routes.caseReview.snapshot.caseRow, before);
    assert.deepEqual(enqueued, []);

    // And past the seam entirely: the reducer takes `any`, so a raw dispatch
    // compiles whatever a writer's types claim.
    view.dispatch({
      type: 'case/section-write',
      section: 'writerSection',
      field: 'status',
      value: 'Completed',
    });
    assert.equal(view.state.routes.caseReview.snapshot.caseRow, before);
  } finally {
    configureAppSections();
  }
});

test('section writes: two edits to one blob across a re-render merge', async () => {
  /** @type {any[]} */
  const enqueued = [];
  try {
    const { view, actions } = await mountWritingSection(
      { blobs: ['answers'] },
      { enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args) }
    );

    actions().persistBlob('answers', { q1: { value: 'Yes' } });
    // The view is rebuilt between the two, which is where a render closure
    // holding the pre-edit blob loses the first edit.
    view.dispatch({ type: 'case/save-status-changed', status: 'saving' });
    actions().persistBlob('answers', { q2: { value: 'No' } });

    assert.deepEqual(view.state.routes.caseReview.snapshot.caseRow.answers, {
      q1: { value: 'Yes' },
      q2: { value: 'No' },
    });
    // What is enqueued is the merged blob the store holds, not the patch.
    assert.deepEqual(enqueued.at(-1), [
      'c1',
      'answers',
      { q1: { value: 'Yes' }, q2: { value: 'No' } },
    ]);
  } finally {
    configureAppSections();
  }
});

test('section writes: a Section declaring nothing persists nothing', async () => {
  /** @type {any[]} */
  const enqueued = [];
  try {
    const { view, actions } = await mountWritingSection(undefined, {
      enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args),
    });
    const before = view.state.routes.caseReview.snapshot.caseRow;

    actions().persist('notes', 'nope');
    actions().persistBlob('answers', { q1: { value: 'Yes' } });

    assert.equal(view.state.routes.caseReview.snapshot.caseRow, before);
    assert.deepEqual(enqueued, []);
  } finally {
    configureAppSections();
  }
});

test('Notes: an edit reaches the SaveQueue through the Section seam, end to end', () => {
  // The seam moved; SaveQueue did not. The same `enqueue(caseId, field,
  // value)` call is what carries the debounce and the ETag concurrency, so
  // what this pins is that the Notes Section still makes it — with the loaded
  // Case's id, not the route param that found it.
  /** @type {any[]} */
  const enqueued = [];
  const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: {
      ...snapshot(),
      access: { ...snapshot().access, notes: 'edit' },
    },
  });
  const view = renderShippedState(loaded, {
    saveQueue: {
      subscribeStatus: () => () => {},
      enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args),
    },
  });

  const textareas = findAllByClass(view.container, 'cora-notes-input');
  assert.equal(textareas.length, 1, 'the Notes panel is rendered and editable');
  textareas[0].value = 'A reviewer note';
  fireEvent(textareas[0], 'input');

  assert.deepEqual(enqueued, [['c1', 'notes', 'A reviewer note']]);
  assert.equal(
    view.state.routes.caseReview.snapshot.caseRow.notes,
    'A reviewer note',
    'and the store moved first, as it always did'
  );
});

// --- The Manager Check, through the page ---

/**
 * A Case carrying a Manager Check, mounted with its tab editable.
 *
 * @param {{ row?: any, access?: string, allAnswered?: boolean }} [input]
 */
function mountManagerCheck({
  row = {},
  access = 'edit',
  allAnswered = false,
} = {}) {
  /** @type {any[]} */
  const enqueued = [];
  const base = snapshot();
  const loaded = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: {
      ...base,
      allAnswered,
      machine: allAnswered
        ? { roles: ['assignedReviewer'], canComplete: true }
        : null,
      caseRow: {
        ...caseRow,
        managerCheckRequired: true,
        responsiblePartyManager: 'user-manager',
        managerCheck: null,
        ...row,
      },
      access: { ...base.access, summary: 'read-only', managerCheck: access },
    },
  });
  const view = renderShippedState(loaded, {
    saveQueue: {
      subscribeStatus: () => () => {},
      enqueue: (/** @type {any[]} */ ...args) => enqueued.push(args),
    },
  });
  /** @param {string} tag @param {string} value */
  const edit = (tag, value) => {
    const panel = findByClass(view.container, 'cora-manager-check');
    const control = getByTag(panel, tag);
    control.value = value;
    fireEvent(control, 'change');
  };
  const completeButton = () => findByClass(view.container, 'cora-complete-btn');
  return { view, enqueued, edit, completeButton };
}

test('Manager Check: a first edit writes the blob to the store and enqueues that column', () => {
  const { view, enqueued, edit } = mountManagerCheck();

  edit('select', 'Met');

  assert.deepEqual(view.state.routes.caseReview.snapshot.caseRow.managerCheck, {
    result: 'Met',
  });
  assert.deepEqual(enqueued, [['c1', 'managerCheck', { result: 'Met' }]]);
});

test('Manager Check: a later edit enqueues the merged values', () => {
  const { enqueued, edit } = mountManagerCheck();

  edit('select', 'Met');
  edit('textarea', 'Held a one to one');

  assert.deepEqual(enqueued.at(-1), [
    'c1',
    'managerCheck',
    { result: 'Met', rationale: 'Held a one to one' },
  ]);
});

test('Manager Check: a viewer who may not edit has no control to write with', () => {
  const { view, enqueued } = mountManagerCheck({ access: 'read-only' });
  const panel = findByClass(view.container, 'cora-manager-check');

  assert.equal(queryAllByTag(panel, 'select').length, 0);
  assert.equal(queryAllByTag(panel, 'textarea').length, 0);
  assert.deepEqual(enqueued, []);
});

test('Manager Check: filling the form releases the completion button without a reload', () => {
  const { edit, completeButton } = mountManagerCheck({ allAnswered: true });
  assert.equal(completeButton().disabled, true);
  assert.match(completeButton().title, /Manager Check tab/);

  edit('select', 'Met');
  assert.equal(completeButton().disabled, true);
  edit('textarea', 'Held a one to one');

  assert.equal(completeButton().disabled, false);
});

// --- writes the queue gave up on ---

/**
 * @param {string[]} fields
 * @param {any} failure
 */
function failureNotice(fields, failure) {
  return { caseId: 'c1', fields, failure };
}

/**
 * @param {any} state
 * @param {any[]} failures
 * @param {Record<string, any>} [more]
 * @returns {any}
 */
function reportFailures(state, failures, more = {}) {
  return caseReviewReducer(state, {
    type: 'case/save-status-changed',
    status: 'failed',
    failures,
    longOutage: false,
    ...more,
  });
}

/** @returns {any} */
function loadedState() {
  return caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: snapshot(),
  });
}

/**
 * A loaded Case whose saved Responsible Party the directory has named.
 *
 * @returns {any}
 */
function loadedStateWithSavedParty() {
  const loaded = snapshot();
  loaded.caseRow = {
    ...loaded.caseRow,
    responsibleParty: 'u2',
    responsiblePartyDisplayName: 'Una Saved',
  };
  return caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: loaded,
  });
}

/**
 * @param {any} state
 * @param {string} loginName
 * @param {string} displayName
 * @returns {any}
 */
function picked(state, loginName, displayName) {
  return caseReviewReducer(state, {
    type: 'case/responsible-party-changed',
    loginName,
    displayName,
  });
}

const RESPONSIBLE_PARTY_FIELDS = ['responsibleParty'];

test('save failures: a refused value is worded for the person and the page keeps their text', () => {
  const loaded = loadedState();
  /** @type {any} */
  const typed = caseReviewReducer(loaded, {
    type: 'case/section-write',
    section: 'notes',
    fields: { notes: 'pasted text' },
  });
  const notice = failureNotice(['notes'], { reason: 'invalid-value' });

  const next = reportFailures(typed, [notice]);

  const route = next.routes.caseReview;
  assert.equal(route.saveStatus, 'failed');
  assert.equal(route.saveFailures.length, 1);
  assert.match(route.saveFailures[0].message, /Notes|Your change/);
  assert.match(
    route.saveFailures[0].message,
    /character SharePoint can't store/
  );
  assert.strictEqual(
    route.snapshot.caseRow,
    typed.routes.caseReview.snapshot.caseRow,
    'no field is put back: the text is what the person needs to fix'
  );
});

test('save failures: a Responsible Party SharePoint cannot find is put back to the person the picker showed, and named by who was picked', () => {
  /** @type {any} */
  let state = picked(loadedStateWithSavedParty(), 'u9', 'Pat Gone');
  assert.equal(state.routes.caseReview.snapshot.caseRow.responsibleParty, 'u9');

  state = reportFailures(state, [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, {
      reason: 'person-not-found',
      account: 'u9',
    }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(row.responsibleParty, 'u2', 'the picker shows who was saved');
  assert.equal(
    row.responsiblePartyDisplayName,
    'Una Saved',
    'under the name the directory gave them'
  );
  assert.match(state.routes.caseReview.saveFailures[0].message, /^Pat Gone /);
  assert.equal(
    state.routes.caseReview.responsiblePartyBeforePick,
    null,
    'and nothing is left to put back'
  );
});

test('save failures: a saved person without a directory name is put back without one', () => {
  /** @type {any} */
  let state = picked(loadedState(), 'u9', 'Pat Gone');

  state = reportFailures(state, [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, {
      reason: 'person-not-found',
      account: 'u9',
    }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(row.responsibleParty, 'u2');
  assert.equal('responsiblePartyDisplayName' in row, false);
});

test('save failures: two picks before a failure put the picker back to the person shown before the first', () => {
  /** @type {any} */
  let state = picked(loadedStateWithSavedParty(), 'u3', 'Alex Unsaved');
  state = picked(state, 'u9', 'Pat Gone');

  state = reportFailures(state, [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, {
      reason: 'person-not-found',
      account: 'u9',
    }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(
    row.responsibleParty,
    'u2',
    'the first pick never saved either, so it is not what SharePoint holds'
  );
  assert.equal(row.responsiblePartyDisplayName, 'Una Saved');
});

test('save failures: a pick made while an earlier one was failing is not undone by it', () => {
  /** @type {any} */
  let state = picked(loadedStateWithSavedParty(), 'u9', 'Pat Gone');
  state = picked(state, 'u7', 'Sam Later');

  state = reportFailures(state, [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, {
      reason: 'person-not-found',
      account: 'u9',
    }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(row.responsibleParty, 'u7');
  assert.equal(row.responsiblePartyDisplayName, 'Sam Later');
  assert.deepEqual(
    state.routes.caseReview.responsiblePartyBeforePick,
    { account: 'u2', displayName: 'Una Saved' },
    'and the person saved before either pick is still what a later failure restores'
  );
});

test('save failures: once everything has saved, a later failed pick is put back to the person saved in between', () => {
  /** @type {any} */
  let state = picked(loadedStateWithSavedParty(), 'u3', 'Alex Kept');
  state = caseReviewReducer(state, {
    type: 'case/save-status-changed',
    status: 'saved',
    failures: [],
  });
  assert.equal(state.routes.caseReview.responsiblePartyBeforePick, null);
  state = picked(state, 'u9', 'Pat Gone');

  state = reportFailures(state, [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, {
      reason: 'person-not-found',
      account: 'u9',
    }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(row.responsibleParty, 'u3');
  assert.equal(row.responsiblePartyDisplayName, 'Alex Kept');
});

test('save failures: a Responsible Party cleared and then replaced is put back to the person who was cleared', () => {
  /** @type {any} */
  let state = caseReviewReducer(loadedStateWithSavedParty(), {
    type: 'case/responsible-party-cleared',
  });
  state = picked(state, 'u9', 'Pat Gone');

  state = reportFailures(state, [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, {
      reason: 'person-not-found',
      account: 'u9',
    }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(row.responsibleParty, 'u2');
  assert.equal(row.responsiblePartyDisplayName, 'Una Saved');
});

test('save failures: a Case read again after a pick has nothing left to put back to', () => {
  for (const type of ['case/load-finished', 'case/model-changed']) {
    /** @type {any} */
    let state = picked(loadedStateWithSavedParty(), 'u9', 'Pat Gone');
    const reread = snapshot();
    reread.caseRow = { ...reread.caseRow, responsibleParty: 'u9' };
    state = caseReviewReducer(state, { type, snapshot: reread });
    assert.equal(
      state.routes.caseReview.responsiblePartyBeforePick,
      null,
      `${type} brings the row SharePoint holds`
    );
  }
});

test('save failures: only a person who could not be found is reverted, and only for the Responsible Party', () => {
  /** @type {[string[], any][]} */
  const cases = [
    [['responsibleParty'], { reason: 'invalid-value' }],
    [['responsibleParty'], { reason: 'forbidden' }],
    [['responsibleParty'], { reason: 'unknown' }],
    [['notes'], { reason: 'person-not-found', account: 'x' }],
  ];
  for (const [fields, failure] of cases) {
    const pick = picked(loadedState(), 'u9', 'Pat');

    const next = reportFailures(pick, [failureNotice(fields, failure)]);

    assert.equal(
      next.routes.caseReview.snapshot.caseRow.responsibleParty,
      'u9',
      `${failure.reason} on ${fields} leaves the pick alone`
    );
  }
});

test('save failures: a failure for another Case does not touch this one', () => {
  const pick = picked(loadedState(), 'u9', 'Pat');

  const next = reportFailures(pick, [
    {
      ...failureNotice(RESPONSIBLE_PARTY_FIELDS, {
        reason: 'person-not-found',
      }),
      caseId: 'another',
    },
  ]);

  assert.equal(next.routes.caseReview.snapshot.caseRow.responsibleParty, 'u9');
});

test('save failures: hearing the same failure again does not undo a pick made since', () => {
  const notice = failureNotice(RESPONSIBLE_PARTY_FIELDS, {
    reason: 'person-not-found',
  });
  /** @type {any} */
  let state = picked(loadedState(), 'u9', 'Pat');
  state = reportFailures(state, [notice]);
  state = picked(state, 'u7', 'Sam');

  const next = reportFailures(state, [notice], { status: 'saving' });

  assert.equal(next.routes.caseReview.snapshot.caseRow.responsibleParty, 'u7');
  assert.equal(next.routes.caseReview.saveStatus, 'saving');
  assert.match(
    next.routes.caseReview.saveFailures[0].message,
    /^Pat /,
    'and the wording is not redone with whoever is shown now'
  );
});

test('save failures: a report that changes nothing does not re-render, and one that does, does', () => {
  const notice = failureNotice(['notes'], { reason: 'invalid-value' });
  const failed = reportFailures(loadedState(), [notice]);

  assert.strictEqual(reportFailures(failed, [notice]), failed);
  assert.notStrictEqual(
    reportFailures(failed, [notice], { longOutage: true }),
    failed,
    'a long outage is news'
  );
  assert.notStrictEqual(
    reportFailures(failed, [
      notice,
      failureNotice(['answers'], { reason: 'forbidden' }),
    ]),
    failed,
    'a second failure is news'
  );
  assert.notStrictEqual(
    reportFailures(failed, []),
    failed,
    'a cleared failure is news'
  );
});

test('save failures: a status report without the detail clears nothing it should keep and adds nothing', () => {
  const next = caseReviewReducer(loadedState(), {
    type: 'case/save-status-changed',
    status: 'reconnecting',
  });

  assert.equal(next.routes.caseReview.saveStatus, 'reconnecting');
  assert.deepEqual(next.routes.caseReview.saveFailures, []);
  assert.equal(next.routes.caseReview.saveLongOutage, false);
});

test('view: a failed save is an alert naming each failure, with Reload only when the Case is gone', () => {
  const refused = reportFailures(loadedState(), [
    failureNotice(['notes'], { reason: 'invalid-value' }),
    failureNotice(['answers'], { reason: 'forbidden' }),
  ]);
  const view = renderShippedState(refused).container;

  const alert = getByRole(view, 'alert');
  assert.match(alert.textContent, /character SharePoint can't store/);
  assert.match(alert.textContent, /permission/);
  assert.equal(queryByRole(view, 'button', { name: 'Reload' }), null);

  const gone = reportFailures(loadedState(), [
    failureNotice(['notes'], { reason: 'not-found' }),
  ]);
  assert.ok(
    getByRole(renderShippedState(gone).container, 'button', { name: 'Reload' })
  );
});

test('view: a long outage tells the person to check their connection', () => {
  const reconnecting = caseReviewReducer(loadedState(), {
    type: 'case/save-status-changed',
    status: 'reconnecting',
    failures: [],
    longOutage: true,
  });

  assert.match(
    getByRole(renderShippedState(reconnecting).container, 'status').textContent,
    /Check your connection or VPN\.$/
  );
});

test('observeSaveStatus: passes the failures and the outage to the page', async () => {
  const queue = new SaveQueue(
    /** @type {any} */ ({
      async patchCase() {
        return { ok: false, status: 400 };
      },
    }),
    { debounceMs: 0 }
  );
  queue.loadCase(/** @type {any} */ (caseRow));
  /** @type {any[]} */
  const actions = [];
  const dispose = observeSaveStatus(queue, (action) => actions.push(action));

  queue.enqueue('c1', 'notes', 'bad');
  await queue.whenIdle();
  dispose();

  const last = actions.at(-1);
  assert.equal(last.status, 'failed');
  assert.deepEqual(last.failures[0].fields, ['notes']);
  assert.equal(last.longOutage, false);
});

test("observeSaveStatus: another Case's failure is not this page's to show", async () => {
  const queue = new SaveQueue(
    /** @type {any} */ ({
      async patchCase() {
        return { ok: false, status: 400 };
      },
    }),
    { debounceMs: 0 }
  );
  queue.loadCase(/** @type {any} */ (caseRow));
  queue.enqueue('c1', 'notes', 'bad');
  await queue.whenIdle();
  /** @type {any[]} */
  const actions = [];
  const dispose = observeSaveStatus(
    queue,
    (action) => actions.push(action),
    () => 'c2'
  );
  dispose();

  assert.equal(actions.at(-1).status, 'saved');
  assert.deepEqual(actions.at(-1).failures, []);

  /** @type {any[]} */
  const own = [];
  const disposeOwn = observeSaveStatus(
    queue,
    (action) => own.push(action),
    () => 'c1'
  );
  disposeOwn();
  assert.equal(own.at(-1).status, 'failed');
});

test('action: a Conversation post SharePoint refuses is explained', async () => {
  const interactive = snapshot();
  interactive.machine = { canToggleConversation: true };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: interactive,
  });
  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });
  const view = renderShippedState(state, {
    client: {
      async patchCase() {
        return { ok: false, status: 400 };
      },
    },
    saveQueue: { getEtag: () => 'e1', loadCase() {} },
  });
  getByRole(view.container, 'textbox', {
    name: 'Message to Responsible Party',
  }).value = 'Please review this.';

  fireEvent(
    getByRole(view.container, 'button', { name: 'Send message' }),
    'click'
  );
  await flush();

  assert.match(getByRole(view.container, 'alert').textContent, /Your message/);
});

test('action: a Complete Case SharePoint refuses is explained instead of failing silently', async () => {
  let succeed = false;
  const state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: {
      ...snapshot(),
      machine: /** @type {any} */ ({
        canComplete: true,
        mayResolveRemediation: false,
        catalogue: [],
        transitionToCompleted: () => ({ status: 'Completed' }),
      }),
      allAnswered: true,
    },
  });
  const view = renderShippedState(state, {
    saveQueue: { flushCase: async () => true, getEtag: () => 'e1' },
    client: {
      async patchCase() {
        return succeed ? { ok: true, status: 200 } : { ok: false, status: 404 };
      },
    },
  });

  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();

  assert.match(
    getByRole(view.container, 'alert').textContent,
    /no longer be found/
  );
  assert.ok(getByRole(view.container, 'button', { name: 'Reload' }));
  assert.equal(
    view.state.routes.caseReview.completionPending,
    false,
    'the control is usable again'
  );
  succeed = true;
  fireEvent(
    getByRole(view.container, 'button', { name: 'Complete Case' }),
    'click'
  );
  await flush();
  assert.equal(
    queryByRole(view.container, 'alert'),
    null,
    'the explanation goes when the person tries again'
  );
});

test('action: an explanation that arrives after the person has left the page is dropped', async () => {
  const interactive = snapshot();
  interactive.machine = { canToggleConversation: true };
  let state = caseReviewReducer(createInitialCaseReviewState(chrome), {
    type: 'case/load-finished',
    snapshot: interactive,
  });
  state = caseReviewReducer(state, { type: 'case/conversation-toggled' });
  /** @type {(r: any) => void} */
  let answer = () => {};
  const view = renderShippedState(state, {
    client: {
      patchCase: () => new Promise((resolve) => (answer = resolve)),
    },
    saveQueue: { getEtag: () => 'e1', loadCase() {} },
  });
  getByRole(view.container, 'textbox', {
    name: 'Message to Responsible Party',
  }).value = 'Hello';
  fireEvent(
    getByRole(view.container, 'button', { name: 'Send message' }),
    'click'
  );
  view.deactivate();

  answer({ ok: false, status: 400 });
  await flush();

  assert.equal(view.state.routes.caseReview.actionFailure, null);
});

test('action failure: clearing when nothing is showing changes nothing', () => {
  const loaded = loadedState();
  assert.strictEqual(
    caseReviewReducer(loaded, { type: 'case/action-failure-cleared' }),
    loaded
  );
});

test('save failures: a Responsible Party failure with no pick to undo puts the picker back to nobody', () => {
  /** @type {any} */
  const state = reportFailures(loadedState(), [
    failureNotice(RESPONSIBLE_PARTY_FIELDS, { reason: 'person-not-found' }),
  ]);

  const row = state.routes.caseReview.snapshot.caseRow;
  assert.equal(row.responsibleParty, '');
  assert.equal('responsiblePartyDisplayName' in row, false);
});

test('title: a loaded, visible Case is titled by its Case Reference then its Case Type', () => {
  assert.deepEqual(
    caseReviewTitleParts({
      loaded: true,
      caseRow: /** @type {any} */ (caseRow),
    }),
    ['Config-driven Case', 'Example Review']
  );
});

test('title: a Case Row with no Title falls back to its id, as the Case tables do', () => {
  assert.deepEqual(
    caseReviewTitleParts({
      loaded: true,
      caseRow: /** @type {any} */ ({ ...caseRow, title: '  ' }),
    }),
    ['Case c1', 'Example Review']
  );
});

test('title: a denied, failed or unfinished load says nothing about the Case', () => {
  const row = /** @type {any} */ (caseRow);
  assert.equal(
    caseReviewTitleParts({ loaded: true, accessDenied: true, caseRow: row }),
    null
  );
  assert.equal(
    caseReviewTitleParts({
      loaded: false,
      error: 'Case not found.',
      caseRow: row,
    }),
    null
  );
  assert.equal(caseReviewTitleParts({ loaded: false, caseRow: row }), null);
  assert.equal(caseReviewTitleParts({ loaded: true, caseRow: null }), null);
  assert.equal(caseReviewTitleParts(null), null);
});
