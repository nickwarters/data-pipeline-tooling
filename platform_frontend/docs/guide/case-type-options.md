# Case Type options

How to let a Case Type choose something about a Section, or about behaviour the
framework owns. The reasoning is in
[ADR-0059](../adr/0059-case-type-settings-are-declared-by-the-code-that-owns-them.md).

A Case Type only _selects_. What a selection does is the owning code's.

A setting that belongs to one Section is a **Section option** (steps 1 to 3). One
that no single Section owns is a [**Case option**](#case-options).

## 1. Declare it on the plugin

```js
// src/sections/summary/summary-plugin.js
options: {
  // Who is shown the Outcome block. Absent means every viewer of the Summary.
  outcomeFor: subsetOf(ROLES),
},
```

`oneOf(values, fallback?)` takes one value from a closed list;
`subsetOf(values, fallback?)` takes a list drawn from one. Without a fallback an
absent key resolves to `undefined`.

## 2. Read it

In a tab view, resolve the Section's own options and hand the view a plain flag:

```js
showOutcome: isForViewer(
  sectionOptionsFor(config, 'summary').outcomeFor,
  snapshot?.machine?.roles ?? []
),
```

A Summary block is handed `options` and `roles` already resolved, and
`evaluateAccess` is handed `options`. Views stay pure: they take the decision as
a prop and never look configuration up themselves.

## 3. Set it in a Case Type

```js
// case-types/<slug>.js
sections: {
  summary: { outcomeFor: ['assignedReviewer', 'controls'] },
},
```

Nothing else needs writing. `npm run verify` checks the value and refuses an
undeclared key, and `npm run check` types `sections.summary` from the
declaration.

## Case options

Declare it in `src/config/case-type-options.js`, with a fallback:

```js
export const CASE_TYPE_OPTIONS = {
  responsiblePartySetBy: oneOf(['reviewer', 'creation'], 'reviewer'),
};
```

Read it with `caseTypeOption`, which applies the fallback, so no read site
restates the default. As with a Section option, hand views a plain value:

```js
responsiblePartySetAtCreation:
  caseTypeOption(config, 'responsiblePartySetBy') === 'creation',
```

A Case Type sets it as a top-level key on its module:

```js
// case-types/<slug>.js
responsiblePartySetBy: 'creation',
```

`npm run verify` checks the value and `npm run check` types the key from the
declaration. Unlike `sections.<id>`, the top level of a Case Type is not closed:
a misspelt **key** is not reported by `npm run verify`.
