# Case Type options

How to let a Case Type choose something about a Section. The reasoning is in
[ADR-0059](../adr/0059-case-type-settings-are-declared-by-the-code-that-owns-them.md).

A Case Type only _selects_. What a selection does is the Section's code.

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
