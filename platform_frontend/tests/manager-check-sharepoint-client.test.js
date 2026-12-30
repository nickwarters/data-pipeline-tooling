// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MockSharePointClient } from '../src/services/mock-sharepoint-client.js';
import { makeCaseRow } from './helpers/fixtures.js';
import {
  personWriteClient,
  readsClient,
} from './helpers/http-sharepoint-client.js';

// Capability: the Manager Check columns on a Case row.

const LIST = { listName: 'Cases-Complaints' };
const VALUES = { result: 'Met', rationale: 'Coached the Adviser promptly.' };

test('a read carries the marker as a boolean and the values as an object', async () => {
  const client = readsClient({
    Id: 'case-1',
    ManagerCheckRequired: true,
    ManagerCheck: JSON.stringify(VALUES),
  });

  const row = await client.getCase('case-1', LIST);

  assert.equal(row?.managerCheckRequired, true);
  assert.deepEqual(row?.managerCheck, VALUES);
});

test('a list without the columns, or with them empty, reads as carrying no Manager Check', async () => {
  for (const columns of [
    {},
    { ManagerCheckRequired: null, ManagerCheck: null },
    { ManagerCheckRequired: false, ManagerCheck: '' },
  ]) {
    const client = readsClient({ Id: 'case-1', ...columns });

    const row = await client.getCase('case-1', LIST);

    assert.equal(row?.managerCheckRequired, false);
    assert.equal(row?.managerCheck, null);
  }
});

test('the values are written to the ManagerCheck column as JSON', async () => {
  const { client, calls } = personWriteClient();

  await client.patchCase('case-1', { managerCheck: VALUES }, '"v1"', LIST);

  const body = JSON.parse(
    String(calls.find((c) => c.method === 'PATCH')?.body)
  );
  assert.deepEqual(body, { ManagerCheck: JSON.stringify(VALUES) });
});

test('other writes, the marker among them, send neither Manager Check column', async () => {
  const { client, calls } = personWriteClient();

  await client.patchCase(
    'case-1',
    { notes: 'n', managerCheckRequired: true },
    '"v1"',
    LIST
  );

  const body = JSON.parse(
    String(calls.find((c) => c.method === 'PATCH')?.body)
  );
  assert.deepEqual(body, { Notes: 'n' });
});

test('the mock client reads and writes the values the same way', async () => {
  const client = new MockSharePointClient({
    personas: {},
    lists: {
      [LIST.listName]: [
        makeCaseRow({ id: 'plain' }),
        makeCaseRow({ id: 'checked', managerCheckRequired: true }),
      ],
    },
  });

  const plain = await client.getCase('plain', LIST);
  assert.equal(plain?.managerCheckRequired, false);
  assert.equal(plain?.managerCheck, null);

  const checked = await client.getCase('checked', LIST);
  const written = await client.patchCase(
    'checked',
    { managerCheck: VALUES },
    String(checked?.etag),
    LIST
  );

  assert.equal(written.ok, true);
  assert.deepEqual(
    (await client.getCase('checked', LIST))?.managerCheck,
    VALUES
  );
});
