// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  checkOption,
  oneOf,
  resolveOptions,
  subsetOf,
} from '../src/lib/config-options.js';

test('a single-value option accepts a listed value and explains a refused one', () => {
  const option = oneOf(['left', 'right']);
  assert.equal(checkOption(option, 'left'), null);
  for (const value of ['up', ['left'], null, 1]) {
    const reason = checkOption(option, value);
    assert.match(String(reason), /"left", "right"/);
  }
  assert.match(String(checkOption(option, 'up')), /"up"/);
});

test('a list option accepts any selection from its values, including none', () => {
  const option = subsetOf(['a', 'b']);
  for (const value of [[], ['a'], ['b', 'a']]) {
    assert.equal(checkOption(option, value), null);
  }
});

test('a list option refuses a value that is not a list, and names unlisted members', () => {
  const option = subsetOf(['a', 'b']);
  for (const value of ['a', true, null, { a: true }]) {
    assert.match(String(checkOption(option, value)), /must be a list/);
  }
  const reason = String(checkOption(option, ['a', 'zed', 'why']));
  assert.match(reason, /"zed", "why"/);
  assert.match(reason, /"a", "b"/);
});

test('declared keys resolve to the supplied value, else the fallback, else undefined', () => {
  const declarations = {
    side: oneOf(['left', 'right'], 'left'),
    audience: subsetOf(['a', 'b']),
    tags: subsetOf(['x', 'y'], ['x']),
  };

  assert.deepEqual(resolveOptions(declarations, undefined), {
    side: 'left',
    audience: undefined,
    tags: ['x'],
  });
  assert.deepEqual(
    resolveOptions(declarations, { side: 'right', audience: ['b'], tags: [] }),
    { side: 'right', audience: ['b'], tags: [] }
  );
});

test('a key nothing declared is not passed through', () => {
  assert.deepEqual(resolveOptions({}, { stray: true }), {});
});
