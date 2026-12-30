# 59. Case Type settings are declared by the code that owns them

Date: 2026-12-29

## Status

Accepted.

Applies [ADR-0035](./0035-case-type-descriptors-express-variation-behaviour-stays-in-code.md)
and builds on the Section plugins of
[ADR-0053](./0053-section-plugin-architecture.md) and
[ADR-0054](./0054-application-config-is-the-composition-root.md).

## Context

Every per-Case-Type setting is hand-built in three places: a typedef entry in
`src/sharepoint-client.js`, a hand-written branch in `scripts/verify-config.js`,
and an inline read (sometimes with an inline default) in the code that uses it.
Nothing ties the three together, so the middle one can be left out without
anything noticing. `sections.conversation.allowMessagesWhen` and
`appeal.raisedBy` have no gate check today: a misspelt status or role passes the
gate and the Case Type simply behaves as if it had said something else.

## Decision

A setting is declared **once**, as data, by the code that owns the behaviour it
selects. The declaration names the kind of value and the values allowed
(`src/lib/config-options.js`: `oneOf`, `subsetOf`, each with an optional
fallback).

- The **value** stays in the Case Type module (`case-types/*.js`). Only the
  statement of which settings exist, and what they may hold, moves.
- There are two scopes. A **Section option** is declared on its plugin's
  `options` and set under `sections.<id>`. A **Case option**, for behaviour the
  framework rather than a Section owns, arrives in a later change.
- The verify gate checks every supplied Section value against its declaration,
  and refuses a `sections.<id>` key that nothing declares.
- The Section engine resolves options and hands them to the Section's
  `evaluateAccess` and Summary block, and the `sections` type is projected from
  the declarations, so the type, the check and the read cannot disagree.

This applies ADR-0035 rather than relaxing it: a Case Type still selects from a
closed, code-owned vocabulary, and what a selection does is still code.

The first two declared options are `summary.outcomeFor` and
`issues.answersFor`, each a list of roles. Absent means every viewer.

## What is not migrated

Existing hand-built settings stay as they are. Whether and when to move them is
an open decision:

- `sections.<id>.showInSummary`, and the Conversation Section's
  `allowMessagesWhen` and `initiatedBy`
- `appeal.raisedBy`
- `actionCentreSlaDays`, `breachWindowHours`, `reviewSlaWorkingDays`,
  `remediationSlaWorkingDays`, `remediationStatuses`
- `voidReasons`, `extraAmendmentReasons`
- `allowBulkOutcome`, `questionGroups`
- `generalQuestionsPlacement`, `sectionLabels`, `placeholders`,
  `eligibleGroups`, `reviewerGroup`

## What this supersedes

Nothing yet. The `HAND_BUILT_SECTION_KEYS` constant in the gate is the visible
backlog of Section settings still checked by hand.
