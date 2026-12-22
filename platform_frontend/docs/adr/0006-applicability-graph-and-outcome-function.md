# Applicability as data, outcome as code

## Status

Accepted. Still current.

> **Extended by [ADR-0056](./0056-case-types-select-questions-by-case-attributes-in-code.md):**
> a Case Type may also narrow its bank per Case by that Case's own attributes,
> through a `selectQuestions(questions, details)` function on its module. That
> selection is code and sits outside this graph: `showWhen` is unchanged and
> still reads Answers only.

Within each **Case Type** module, **question applicability** is expressed as a declarative `showWhen` graph (data), while the **outcome computation** is an exported JS function (code). Both live in the same module so a Case Type's behaviour is understood from one file.

`showWhen` belongs to the per-Case-Type Question Bank artifact because applicability is part of that Case Type's catalogue. A stable Question Definition ID may be reused, but each bank owns its complete definition and applicability wiring; there is no runtime join to a shared Question Definitions list. The schema starts minimal — `{questionId: {in: [...] | equals: ... | answered: true}}` plus `$and` / `$or` — and grows by extension only when a real case demands it. Resist evolving it into a Turing-complete DSL.

Every key of a condition object must hold. Question ids, `$and` and `$or` in one object are ANDed together, and only the elements inside an `$or` array are alternatives. (_Amended December 2026:_ the evaluator used to stop at the first combinator and ignore the keys beside it, and `npm run verify` refused that shape. Live banks had been authored that way and read as a conjunction, so the evaluator now gives them that meaning and the refusal is gone.)

The framework rejects Case Types whose `showWhen` graph contains cycles at load time (loud error, refuse to mount). Questions without `showWhen` are always applicable.

The outcome function is typed via an `OutcomeFn` JSDoc typedef and receives `(answers, caseDetails)`. It returns a verdict + summary. Shared helpers live under `/case-types/shared/` to keep individual Case Type modules focused.

The deliberate split: applicability is part of the catalogue's _structure_ (the framework walks it to render), so it must stay inspectable; outcome is _business logic_ that varies wildly per Case Type, doesn't need framework introspection, and benefits from full JS expressiveness.
