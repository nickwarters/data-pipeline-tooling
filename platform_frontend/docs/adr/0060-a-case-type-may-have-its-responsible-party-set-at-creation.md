# 60. A Case Type may have its Responsible Party set at creation

Date: 2026-12-30

## Status

Accepted.

Builds the Case scope of
[ADR-0059](./0059-case-type-settings-are-declared-by-the-code-that-owns-them.md).

## Context

The **Assigned Reviewer** names the **Responsible Party** in-app, at the foot of
the Issues Section, and only once some failed Answer is decided as needing
remediation. They may replace or clear it before **Send Actions**, and
withdrawing the last such decision clears the stored Party, and with it the
recorded **Responsible Party Manager**.

Some Case Types will have Cases that arrive with the Responsible Party and their
manager already filled in, put there by an upstream process when the Case is
created. On those Case Types the Reviewer must not be able to change who that
is, and nothing in the app may wipe it.

## Decision

`responsiblePartySetBy` is a Case option, declared in
`src/config/case-type-options.js` and set as a top-level key on a Case Type
module. It takes `'reviewer'`, the default and the behaviour described above, or
`'creation'`. On a `'creation'` Case Type:

1. The field is read-only wherever the Issues Section shows it, whether or not
   any remediation is required. With no Party stored it renders nothing.
2. Choosing and clearing a Party are refused at the action, not only hidden in
   the view: the store does not change and nothing is queued for saving.
3. Withdrawing the last remediation decision does not clear the Party.
4. A Case that needs remediation and has no Party is still held before **Send
   Actions**, with a reason saying the Case was created without one and a
   Maintainer has to correct it.

## Consequences

- On such a Case Type a wrong Responsible Party has **no in-app correction**
  today. Case Support's reassign action covers only the Reviewer so far.
- With the Party present from creation, the frontline roles resolve on every
  Case of that Case Type, including ones that pass with no remediation. Their
  existing status-gated access (Summary from **Reportable**, and so on) now
  applies to those Cases too, and the **Adviser**'s worklist read, which loads
  every Case naming them, grows accordingly.
- Data pipelines: considered, and no change follows. No column and no JSON field
  is added; `ResponsibleParty` and `ResponsiblePartyManager` already flow.

## What this supersedes

Nothing. The Reviewer-named path is unchanged and remains the default.
