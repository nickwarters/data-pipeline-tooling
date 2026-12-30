# 61. A Manager Check is a Section on the Case row

Date: 2026-12-30

## Status

Accepted.

## Context

The review of a Case is a check on the **Adviser**. On a small selection of
Cases, within certain Case Types, the same **Assigned Reviewer** also records a
second, separate check on the Adviser's manager, at the same time. Its answers
have a different shape from the Question Bank's, and say nothing about the
Adviser.

## Decision

The second check is called a **Manager Check**.

1. It is its own **Section**, `managerCheck`, with a fixed form declared in the
   plugin. It is not made of Question Definitions and is not configured per Case
   Type. The form reuses the Issue Capture Field shape and types.
2. It is stored on the existing `Cases-{slug}` row, with no new list, in two
   columns. `ManagerCheckRequired` (Yes/No) marks a Case that carries one; an
   upstream process sets it when the Case is created and the app never writes
   it. `ManagerCheck` (plain multiple lines of text) holds a flat
   `field key -> string` JSON object, written only by this Section.
3. The manager checked is the Case's **Responsible Party Manager**. There is no
   new person column and no new Role.
4. A Case Type attaches it through its `sections` allow-list, and a Case shows
   it only when the marker is set.
5. It is completed by the same Reviewer at the same time as the Adviser's check:
   it holds **Send Actions** / **Complete Case** until it is filled in, and
   stops being editable exactly when the Answers do.

### Access

With the marker unset the Section is hidden from everyone. With it set:

| Role                      | Before Reportable | From Reportable |
| ------------------------- | ----------------- | --------------- |
| Assigned Reviewer         | edit              | read-only       |
| Other Reviewer            | read-only         | read-only       |
| Reviewer Manager          | read-only         | read-only       |
| Case Type Owner           | read-only         | read-only       |
| Controls                  | read-only         | read-only       |
| Responsible Party Manager | hidden            | read-only       |
| Everyone else             | hidden            | hidden          |

"Everyone else" includes the Responsible Party (the Adviser) and the Journey
Owner. A viewer holding several roles gets the most permissive of them. The
Assigned Reviewer's `edit` is the Issues Section's condition, so on a `Void`
Case it is `read-only`.

### Holding the send

A `SectionPlugin` may declare `sendGate({ caseRow, config })`, returning why it
holds Send Actions / Complete Case, or `null`. The engine asks only the Sections
the Case Type enables, and the completion control treats the first reason as its
last pre-send gate, judged against the Case row the store holds now. It does not
hold the final close of an `Actions In Progress` Case. The Manager Check holds a
marked Case that names no Responsible Party Manager, or has a required field
empty.

## Considered alternatives

- **A separate list of Manager Checks.** Completing both checks at once cannot
  be made atomic across two rows, and
  [ADR-0026](./0026-amend-outcome-case-level-and-qa-retirement.md) removed
  exactly that shape. Every list also needs its own groups, permissions and
  indexes in each environment, and the pipeline would poll a second list and
  join across two clocks.
- **Question Bank questions narrowed by `selectQuestions`.** The manager's
  answers would score the Adviser's Outcome, and the answer shape differs.
- **A separate person column for the manager.** The upstream process fills
  `responsiblePartyManager` on these Case Types (see
  [ADR-0060](./0060-a-case-type-may-have-its-responsible-party-set-at-creation.md)),
  so the existing role already identifies the manager.

Confidentiality between roles is by Section access, as it is for Notes.

## Consequences

- A recorded Manager Check has no correction path after Reportable other than a
  Maintainer's **Reopen**.
- This is the first live use of the Section-owned blob write.
- The manager can only open the Case if they have read access to that list,
  which is granted outside this app.
- Which Cases carry a Manager Check is decided upstream, and that is not built.
- The two form fields, `result` and `rationale`, are placeholders until the real
  form is agreed.
- Where a Case Type lets the Reviewer name the Responsible Party, naming a
  different one rewrites `responsiblePartyManager` from the directory, and
  clearing it clears the manager, so it can change who the check is about. A
  Case Type carrying Manager Checks should have the Party set at creation.
- Data pipelines: considered, and it does flow. The `sharepoint_cases` feed
  lands both columns (the marker on the Case, the blob as one row per field), in
  the same body of work.

## What this supersedes

The `secondReview` stub Section, removed in this change.
