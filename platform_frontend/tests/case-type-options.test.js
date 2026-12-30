// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { findByClass, installDom } from './_dom-stub.js';
import {
  CASE_TYPE_OPTIONS,
  caseTypeOption,
} from '../src/config/case-type-options.js';
import { checkOption } from '../src/lib/config-options.js';
import { SummaryPlugin } from '../src/sections/summary/summary-plugin.js';
import { configureAppSections } from './helpers/configure-sections.js';
import { makeCaseRow } from './helpers/fixtures.js';

configureAppSections();
installDom();

test('every Case option has a fallback its own declaration allows', () => {
  for (const [key, option] of Object.entries(CASE_TYPE_OPTIONS)) {
    assert.equal(checkOption(option, option.fallback), null, key);
  }
});

test('a Case Type that says nothing leaves the Reviewer naming the Responsible Party', () => {
  for (const config of [undefined, {}]) {
    assert.equal(caseTypeOption(config, 'responsiblePartySetBy'), 'reviewer');
  }
  assert.equal(
    caseTypeOption(
      { responsiblePartySetBy: 'creation' },
      'responsiblePartySetBy'
    ),
    'creation'
  );
});

test('the Summary words the missing Party gate for how the Case Type sets it', () => {
  for (const [config, expected] of [
    [{}, /foot of the Issues tab/],
    [{ responsiblePartySetBy: 'creation' }, /created without/],
  ]) {
    const nodes = SummaryPlugin.view(
      /** @type {any} */ ({
        snapshot: {
          machine: { roles: ['assignedReviewer'], canComplete: true },
          catalogue: [
            {
              id: 'q-1',
              text: 'Was the file complete?',
              responseType: 'yes-no-na',
              failureValues: ['No'],
            },
          ],
          answers: {
            'q-1': {
              value: 'No',
              remediationRequired: 'yes',
              remediationActions: [{ id: 'a-1', text: 'Complete the file' }],
            },
          },
          allAnswered: true,
          summarySections: [],
        },
        caseRow: makeCaseRow({ responsibleParty: '' }),
        config: {
          ...config,
          captureGroups: [],
          detailFields: [],
          generalQuestions: [],
          outcomeOptions: [],
          computeOutcome: () => ({ outcome: 'fail' }),
        },
      })
    );
    const root = document.createElement('div');
    root.append(.../** @type {Node[]} */ (nodes));
    assert.match(
      findByClass(root, 'cora-completion-reason').textContent,
      /** @type {RegExp} */ (expected)
    );
  }
});

test('a Case Type is held to the Case options the framework declares', () => {
  // The directive is the assertion: one that reports itself unused means the
  // Case Type type has stopped following the declarations.
  /** @type {Pick<import('../src/sharepoint-client.js').CaseTypeConfig, 'responsiblePartySetBy'>} */
  const config = {
    // @ts-expect-error nothing sets the Responsible Party that way
    responsiblePartySetBy: 'upstream',
  };

  assert.deepEqual(Object.keys(config), ['responsiblePartySetBy']);
});
