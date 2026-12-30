# 62. The frontline sees Case Details wherever the Conversation is open before Reportable

Date: 2026-12-30

## Status

Accepted.

## Context

A Case Type may let the **Assigned Reviewer** message the **Responsible Party**
and their **Manager** through the **Conversation** while a Case is still
`In-progress`, using the Conversation settings it already has. The frontline
could not see the **Summary** until the Case was **Reportable** (the Responsible
Party) or `Completed` (their Manager), so someone invited to reply before then
could not tell which Case they were replying about.

## Decision

Before a Case has reached Reportable, a frontline role (`responsibleParty` or
`responsiblePartyManager`) sees the Summary `read-only`, with **only** the Case
Details block, when the Case Type's Conversation setting `allowMessagesWhen`
explicitly lists the Case's current status.

- An absent `allowMessagesWhen` does not count.
- From Reportable on, every Summary rule is unchanged.
- "Only the Case Details block" means the Summary heading and the block read
  through the Summary's own access: no Outcome, key dates, General Questions
  roll-up, other Section's block or completion control.
- A viewer who also holds a reviewing-side role keeps the whole Summary.

One predicate, `conversationOpenBeforeReportable`, is asked by both the
Summary's access rule and the narrowing of its blocks, so the two cannot
disagree.

### Why derived, not a setting of its own

The only reason to show the Case is to know which Case a message is about. Tying
the two together means a Case Type cannot be configured to invite a reply
without showing the Case.

### Why an explicit list only

An omitted `allowMessagesWhen` means "any live status", a default kept for
compatibility. It is no statement that the frontline is invited early, and Case
Types relying on it must not change behaviour.

## Consequences

- The Responsible Party Manager still waits until `Completed` for the Summary
  once a Case is Reportable, while the Responsible Party has it from
  `Actions In Progress`. That asymmetry is deliberately left alone.
- This is the first place one Section's access reads another Section's settings.
  It is kept to the single named predicate.
- A Case Type that leaves Case Details off the Summary shows the frontline a
  bare heading in this state.
- Data pipelines: considered, no change follows. No column and no JSON field is
  added.

## What this supersedes

Nothing.
