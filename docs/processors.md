# Processors — the Selection & Ingest transforms

This documents the concrete `Processor` primitives in `framework.transform.processors`.
They fall into these workload families:

- **Selection narrowing** — `Filter`, `Score`,
  `VectorizedFilter`, `VectorizedDerive`, `Sort`, `Rename`, `Stamp`, `JoinWith`,
  and `AntiJoinWith`,
  the cross-feed join/exclusion gates that consume explicit read-only
  dependencies. The Selection Pipeline reads the **CasePool**, narrows and ranks
  it, joins in Reference Data, filters exclusion lists, and emits the
  **SelectionPool**.
- **Ingest & fan-out reshaping** — `SelectColumns`, `DropColumns`, `Unpivot`,
  `DeriveKey`, `LatestPerKey`: the transforms that fan one wide feed into a Case
  table and its Detail Tables, derive the deterministic `case_id`, and reduce
  accumulated history to current-state gold.
- **Bounded-subset & decoding** — `TopNPerGroup`, `Sample`, `SamplePerGroup`,
  and `Parse`: reduce a population to a bounded, reproducible subset
  or decode a packed text column.
- **Deterministic dates** — `DeriveDate`: give every row a date inside an
  inclusive window, a pure function of the row's key and a fixed seed.
- **JSON blob reshaping** — `ExplodeJsonMap`, `ExplodeJsonList`,
  `FlattenJsonObject` (in `framework.transform.json_shaping`): walk a JSON blob
  held in one column into rows or columns, where `Unpivot` reshapes wide
  columns.

For the *why*, see
[Python-only processing, dumb store, opaque Dataset carrier](adr/0002-python-processing-opaque-dataset-carrier.md),
[deferred DAG composition](adr/0003-deferred-dag-composition.md) (deferred
builder, explicit join dependencies), and
[case identity and the gold grain](adr/0009-case-identity-and-gold-grain.md)
(deterministic keys, multi-table feeds). The schema-driven `SchemaCoercion`
processor lives with the schema and is documented separately —
[core-primitives.md](core-primitives.md)
and [schema-enforcement.md](schema-enforcement.md).

## What a processor is

A `Processor` is an engine-confined transform run mid-pipeline — it takes the
bulk-tier `Dataset` and returns a transformed one:

```python
# Transforms are now standard callables.
# e.g. Callable[[Dataset], Dataset]
```

It is attached with `.transform(...)` and runs as the builder's `process`
step, in attach order, between the pre- and post-validators. Unlike the
structural validators it is **engine-confined** — a transform needs the engine's
vectorised operations, so it reaches the backing frame via
`to_pandas()`/`from_pandas()` exactly as a Reader/Writer does. A
processor has **no severity**: a transform either applies or it can't, so a
failure is always fail-fast — it raises and the run aborts.

The sections below cover the **Selection** transforms first (the
`filter/score/sort/join` of `CONTEXT.md`): the Selection Pipeline reads the
**CasePool**, narrows and ranks it, joins in Reference Data, and emits the
**SelectionPool**. The **Ingest & fan-out** transforms follow. The
`SchemaCoercion` processor is documented separately —
[schema-enforcement.md](schema-enforcement.md).

Pipeline authors may also define small, pipeline-local processors when the
operation is specific to one Case Type or report, such as joining a contact-count
aggregate onto a case snapshot or grouping selected cases into an adviser
summary. Keep those classes beside the concrete pipeline and expose only the
business behavior in tests; promote them into `framework.transform` only when
the same transform becomes reusable across pipelines. See
`pipelines/comprehensive_examples/` for a multi-source bronze-to-silver and
silver-to-gold example using this pattern.

## Row-callable and vectorized rules

`Filter` and `Score` carry their business rule as a **plain-Python callable over
a row mapping** (`{column: value}`), not a SQL string or a column-operator DSL.
This is the Python-only processing rule made concrete: all business logic
happens in Python, and the store stays dumb. The rule is ordinary Python and
never names the engine — the
processor applies it row-wise behind the `Dataset` seam:

```python
RowPredicate = Callable[[Mapping[str, Any]], bool]   # Filter
RowScorer    = Callable[[Mapping[str, Any]], Any]     # Score
```

Use row-callable processors when the rule is small, easiest to read as ordinary
Python over one Case, or reused in direct unit tests with a `dict` row. For
large feeds or common column expressions, use the vectorized processors:

```python
FramePredicate = Callable[[pd.DataFrame], pd.Series]  # VectorizedFilter
FrameDeriver = Callable[[pd.DataFrame], object]       # VectorizedDerive
```

`VectorizedFilter` calls its predicate once with the whole frame and expects a
same-length boolean mask. `VectorizedDerive` calls its deriver once with the
whole frame and writes the returned series/scalar/array-like value into one
column. These processors intentionally expose pandas inside the processor
callable: they are still engine-confined behind the `Dataset` seam, but trade
some portability for batch-friendly execution. A frame too big to hold whole is
narrowed at the source, not chunked here
([ADR-0028](adr/0028-a-source-too-big-for-memory-is-narrowed-at-the-source.md)).

### Authoring selection rules

Selection rules should be written so the Selection trace can explain them and a
reader can test them without booting a whole Pipeline:

- **Name every explainable gate**: pass `name=` to `Filter` and `JoinWith` when
  the processor may exclude a Case. Use the business reason, e.g.
  `name="high-value"` or `name="adviser-hierarchy"`, not an implementation note.
  Unnamed gates still run, but the trace can only report a generic label.
- **Keep predicates and scorers pure**: make them deterministic functions of the
  row mapping and explicit constants. Do not read the clock, open files, query a
  database, mutate module state, or depend on run order inside the callable. Pass
  run-level facts in as ordinary constants when constructing the pipeline.
- **Extract repeated rules into helpers**: if the same expression appears in two
  gates, or a scorer shares sub-calculation with a predicate, move it to a named
  function. The function name becomes documentation, and the rule can be tested
  independently.
- **Test rule functions directly**: a predicate/scorer is just Python, so unit
  tests can call it with a small `dict` row. Use full Pipeline tests for the
  wiring: score column present, filter named in the trace, rank/order correct,
  and the SelectionPool write.
- **Budget for row-wise Python**: `Filter` and `Score` call your function once
  per row via the backing engine. That keeps business logic portable and
  debuggable, but a slow callable scales linearly with row count. Avoid network
  calls, disk I/O, expensive parsing, and repeated reference lookups in the row
  function; pre-compute reference data before the processor, use `JoinWith`, or
  express the rule as `VectorizedFilter` / `VectorizedDerive` when it is a
  natural column operation.

```python
from typing import Any, Mapping

from framework.transform import Filter, Score


def high_value_case(row: Mapping[str, Any]) -> bool:
    return row["amount"] >= 100


def priority_score(row: Mapping[str, Any]) -> int:
    return row["amount"] * 2


pipeline = (
    pipeline
    .transform(Score("priority_score", priority_score))
    .transform(Filter(high_value_case, name="high-value"))
)
```

### `Filter` — narrow the rows

Keeps only the rows for which the predicate is true (the narrowing half of
Selection — eligibility/availability criteria computed in Python):

```python
from framework.transform import Filter


def high_score(row):
    return row["score"] >= 10



def high_score(row):
    return row["score"] >= 10


# keep cases scored at least 10
Filter(high_score, name="high-score")
```

An empty feed in yields an empty feed out (no error) — realistic when an upstream
filter has already matched nothing.

An optional `name=` labels the eligibility gate so Selection explainability can
record *which* filter excluded a Case — `Filter(high_value_case,
name="high-value")`. Unnamed filters still work; see
[`selection.md`](selection.md) for the per-Case trace.

### `Score` — rank the rows

Computes a column from each row via a scorer; every other column is untouched. A
new column name adds; an existing one overwrites:

```python
from framework.transform import Score


def priority_score(row):
    return row["amount"] * 2



def priority_score(row):
    return row["amount"] * 2


# derive a priority from the row's amount
Score("priority", priority_score)
```

### `VectorizedFilter` / `VectorizedDerive` — batch-friendly rules

Use these when the rule is naturally a whole-column expression and row-wise
callbacks would become the dominant cost for a large feed:

```python
from framework.transform import VectorizedDerive, VectorizedFilter

pipeline = (
    pipeline
    .transform(
        VectorizedFilter(lambda df: df["score"] >= 10, name="score-threshold")
    )
    .transform(VectorizedDerive("priority", lambda df: df["amount"] * 2))
)
```

The two filters are **interchangeable in index semantics**: both reset the kept
rows' index, so switching between them changes only how the rule is expressed,
never the shape of what comes out and never whether a downstream label-based
operation sees a gappy index.

The equivalent row-callable form is still valid and remains the clearer choice
for rules that read best one Case at a time:

```python
from framework.transform import Filter, Score

pipeline = (
    pipeline
    .transform(Filter(lambda row: row["score"] >= 10, name="score-threshold"))
    .transform(Score("priority", lambda row: row["amount"] * 2))
)
```

### `Sort` — order the rows

Orders rows so a downstream "top N" is meaningful. `by` is a column or a sequence
of them; `ascending` a single flag or a matching sequence. The sorted dataset's
index is reset (`0..n-1`) so it reads positionally clean and no stale source
order leaks through to storage:

```python
from framework.transform import Sort

Sort("priority", ascending=False)        # highest first
Sort(["region", "priority"])             # by region, then priority
```

### `Rename` — align column vocabulary

Renames columns by an `{old: new}` mapping; columns the mapping doesn't name pass
through in place and in order. Typically used to make two feeds agree on a key
name before a join:

```python
from framework.transform import Rename

Rename({"ref": "case_ref", "amt": "amount"})
```

### `Stamp` — write a constant column

Writes one constant value onto every row. Where `Score` derives a column from
each row, `Stamp` records a single run-level constant — chiefly the applicable
`question_bank_id` a Variation resolves (`CONTEXT.md`) — so the stamp reads as
the constant it is, not a degenerate scorer. The column is added (or overwritten)
even on an empty feed, so the SelectionPool's shape is stable whether or not any
Case was selected:

```python
from framework.transform import Stamp

Stamp("question_bank_id", variation.question_bank_id)
```

## Column shaping — `JoinColumns`

Small, general-purpose column transforms for feeds that need a readable
composite key or output field. They are ordinary `Processor`s
(engine-confined, fail-fast) and, like
`SelectColumns`/`DropColumns`, raise `ValueError` naming a missing column rather
than silently skipping it.

### `JoinColumns` — recombine several columns into one

```python
from framework.transform import JoinColumns

JoinColumns(["first", "last"], "full_name", sep=" ")
JoinColumns(["region", "adviser"], "group_key", drop=True)
```

`JoinColumns` stringifies each row's `columns` values and joins them with `sep`
(`","` by default) into the `into` column (new, or an overwrite). The source
columns are kept by default (`drop=False`) — joining typically adds a composite
alongside its parts; pass `drop=True` to consume them. It is the plain-text
sibling of `DeriveKey`, which hashes the natural-key columns into a
deterministic digest; reach for `JoinColumns` when you want the readable
composite itself, and `DeriveKey` when you want the stable `case_id`.

## `JoinWith` — explicit cross-feed dependency join

A Case Type's Selection joins against other feeds — most commonly **Reference
Data** (the Adviser hierarchy, product codes, mappings), which is read-only to
Case Types and joined in Python, never written by them (`CONTEXT.md`).
`JoinWith` is that join, and it is a `Processor`:

```python
from framework.transform import JoinDependency, JoinWith

reference = JoinDependency("advisers", advisers.silver.reader("advisers"))
JoinWith(reference, on="adviser", how="inner")
```

- `other` — a `JoinDependency`, `Reader`, or materialized `Dataset`.
  `JoinDependency(name, reader)` is the preferred form because the name appears
  in run logs as `dependency:<name>` and the reader is cached after one read.
- `on` — the shared key column(s).
- `how` — the join kind: `inner` (default — unmatched rows dropped),
  `left`/`right`/`outer`, or `cross`.
- `name=` (optional) — labels the join so Selection explainability records a Case
  an *inner* join drops as excluded by this join, rather than silently absent
  (see [`selection.md`](selection.md)).

### Explicit dependencies

`JoinWith` never runs another pipeline. Upstream feeds should be run
by the runner/registry layer, freshness-checked there, and exposed to downstream
selection as a read-only `Reader`, cached `Dataset`, or future named upstream
output. The builder materializes each `JoinDependency` once before the processor
step and records that read separately, so upstream dependency reads and
downstream join processing have distinct failure attribution and run-log rows.

## `AntiJoinWith` — exclusion-list dependency gate

`AntiJoinWith` is the "x not in y" companion to `JoinWith`: it keeps rows from
the current `Dataset` only when their key does **not** appear in another
read-only dependency. Use it when Selection needs to remove Cases already present
in a prior result, review outcome feed, suppression list, or other materialized
dataset.

```python
from framework.transform import AntiJoinWith, JoinDependency

already_reviewed = JoinDependency(
    "already-reviewed", reviews.reader("review_outcomes")
)
AntiJoinWith(already_reviewed, on="case_id", name="already-reviewed")
```

- `other` — a `JoinDependency`, `Reader`, or materialized `Dataset`, cached the
  same way as `JoinWith`.
- `on` — one key column or a sequence of key columns.
- `name=` (optional) — labels the exclusion gate so Selection explainability
  records a dropped Case as excluded by this anti-join.

Duplicate keys in `other` are treated as set membership, so they do not duplicate
or distort the kept rows. The output keeps the current feed's columns only; the
dependency supplies membership, not additional columns.

## Worked example — filter one feed, join another's silver

A Selection-shaped pipeline: read one subject's silver Dataset, narrow it in
Python, and join another subject's silver Reference Data via an explicit
read-only dependency.

```python
from tools.store import StoreRegistry
from framework.run import Pipeline
from framework.transform import AntiJoinWith, Filter, JoinDependency, JoinWith

from tools.medallion import medallion

registry = StoreRegistry("/path/to/share")
cases = medallion(registry, "cases")
advisers = medallion(registry, "advisers")

reference = JoinDependency("advisers", advisers.silver.reader("advisers"))
already_reviewed = JoinDependency(
    "already-reviewed", cases.silver.reader("review_outcomes")
)


def selection_value_case(row):
    return row["amount"] >= 50

p = Pipeline("cases")
r = p.read(cases.silver.reader("cases"), name="read")
valued = p.transform(Filter(selection_value_case, name="selection-value"), r, name="filter")
anti = p.transform(
    AntiJoinWith(already_reviewed, on="case_ref", name="already-reviewed"),
    valued,
    name="anti-join",
)
joined = p.transform(
    JoinWith(reference, on="adviser", name="adviser-reference"), anti, name="join"
)
selection_pool = p.run()
```

At `.run()` the pipeline reads `cases` silver, reads the `advisers` dependency
once under `dependency:advisers`, reads `already-reviewed` once under its own
dependency step, filters, anti-joins on `case_ref`, then merges on `adviser` in
Python. The store never performs the join. The result is the bulk-tier `Dataset`
the Selection Pipeline would accumulate into gold as the SelectionPool (via an
`AccumulateByRun` gold write — see [gold-accumulation.md](gold-accumulation.md)).

The domain capstone composes these processors into a Case Type's
full Selection flow — declarations/`Variation` + `CasePool` → `SelectionPool`,
stamping the Variation's `question_bank_id` onto the chosen Cases. See
[`selection.md`](selection.md).

## Ingest & fan-out processors — multi-table feeds

The transforms above narrow the CasePool *into* the SelectionPool. The four
below sit on the other side of the medallion: **Ingest**, where one wide source
feed (650+ columns) is fanned out into a Case table and zero or more **Detail
Tables**, each a single-table pipeline over the shared raw table (see
[case identity and the gold grain](adr/0009-case-identity-and-gold-grain.md)).
They are ordinary callables — same `(dataset) -> Dataset` shape, same engine-confined,
fail-fast contract — composed on the `raw → silver` and `silver → gold` builders.

### `SelectColumns` — project the columns this pipeline needs

```python
from framework.transform import SelectColumns

SelectColumns(["case_ref", "adviser", "activity_date", "amount"])
```

Keeps only the listed columns and drops the rest. It is the **projection seam**
that keeps each single-table pipeline narrow over a wide shared raw table:
the Case pipeline projects the Case columns, each Detail pipeline
projects its own slice + the natural key. A requested column that is **absent**
raises `ValueError` naming the missing column(s) and the available ones — so a
mis-typed projection fails at run time rather than silently producing an
incomplete result. (At read time the planned reader `columns=` parameter pushes
the same projection into the `SELECT`; `SelectColumns` is the processor form for
a feed already in memory.)

### `DropColumns` — drop the columns this pipeline doesn't want

```python
from framework.transform import DropColumns

DropColumns(["scratch", "internal_flag"])
```

The **exclusion** form of the projection seam and the complement of
`SelectColumns`: where `SelectColumns` names the columns to **keep**,
`DropColumns` names the columns to **remove**, keeping the rest in their
original order. It is the ergonomic choice for a wide feed that wants *almost*
every column — strip a couple of internal/scratch columns off a wide raw table
without enumerating the many it keeps. A column named for dropping that is
**absent** raises `ValueError` naming the missing column(s) and the available
ones — so a mis-typed drop fails at run time rather than silently doing nothing.

### `Unpivot` — wide→long, for a Detail Table

```python
from framework.transform import Unpivot

Unpivot(
    id_vars=["case_id"],                 # kept on every output row
    value_vars=[f"product_{i}" for i in range(1, 11)],  # melted into rows
    var_name="product_slot",             # records which source column a row came from
    value_name="product_name",           # holds the value
)
```

Melts a repeated column group (`product_1..10`) into **one row per value**,
keeping the `id_vars` on each — the wide→long reshape that turns a wide feed's
repeated section into a Detail Table at its own finer grain (many lines per
Case). `var_name` labels the column recording *which* source column each row came
from; `value_name` the column holding the value. With `drop_empty=True` (the
default), rows whose value is `None` or an empty/whitespace-only string are
dropped — the usual case for `product 1..10` feeds where unoccupied slots are
blank. Pass `drop_empty=False` to keep them.

### `DeriveKey` — stamp the deterministic `case_id`

```python
from framework.transform import DeriveKey

DeriveKey(into="case_id", namespace="wide_cases", natural_key=["case_ref"])
```

For every row, hashes

```json
{"namespace": "wide_cases", "natural_key": {"case_ref": "c1"}}
```

as canonical JSON (sorted keys, tight separators) and writes the 64-character
`sha256` hex digest into the `into` column (new or overwrite), so the **same
values always produce the same key on every run and every machine**.

Each key column is rendered **from the column itself**, not by reading values
out of a row. That matters because pandas hands a row over as a single-dtype
Series: in an all-numeric frame an unrelated float column upcasts the key, so
`123` renders `"123.0"` and the row is re-keyed by a column that is not in its
identity contract. A whole number also renders the same however pandas is
carrying it (`123` and `123.0` agree), because an integer column becomes
`float64` the moment any value in it is null.

A **null** natural-key value raises `IdentityError`. There is no honest identity
for a row that does not carry the values it is identified by, and the
alternative is worse than a failure: `None`, `<NA>` and `nan` stringify
differently, so a missing value would mint a plausible key that changes with the
column's dtype.

`namespace` is the caller's key space as a plain string — typically the Case
Type's `name`. This is the deterministic `case_id` of the case-identity
contract: because the Case pipeline and each Detail pipeline derive it from the
*same* `namespace` + `natural_key`, a Detail row links back to its Case with
**no join** and idempotency holds across runs.

Two properties follow from hashing a *mapping* rather than a joined string:

- **A value cannot forge another row's identity.** A `"|".join(values)` key is
  forgeable — `("SMITH", "2024-01-15|EXTRA")` and `("SMITH|2024-01-15", "EXTRA")`
  join to the same string, so two distinct Cases would share one `case_id`.
  Carrying the keys by name closes that.
- **The order `natural_key` is declared in does not change the key.** The
  identity is the named columns, so a Case builder and a Detail builder cannot
  drift apart by listing the same contract in a different order. *Which* columns
  are in the key still matters — adding or dropping one re-keys.

(Contrast `Stamp`, which writes one constant; `DeriveKey` computes a per-row key
from the row's natural-key columns.)

### `LatestPerKey` — collapse accumulated history to current state

```python
from framework.transform import LatestPerKey

LatestPerKey(key="case_id", by="load_date")
```

Keeps the **latest row per `key`**, where "latest" is the maximum `by` value (a
timestamp or load column). `key` is one column or a list. This is the
*current-gold* reduction of the history-upstream / current-gold Ingest profile:
raw + silver accumulate the change-over-time record, and
`LatestPerKey` reduces accumulated silver to the one-row-per-Case current state
the CasePool reads. **Tie-break:** when rows for a key share the maximum `by`
value, the row appearing **last in the input** is kept — deterministic given a
stable input order (accumulating silver is appended in load order, so the last
tied row is the most recently appended). A missing `key`/`by` column raises
`ValueError`.

### Worked example — fanning one wide feed into a Case table + Detail Table

These processors are composed directly, in the feed that needs them. A Case
gold reduction wires `DeriveKey → LatestPerKey → UniqueValidator`; a Detail Table
wires `DeriveKey → Unpivot`, with **no** `LatestPerKey` because a Detail Table
keeps many lines per Case. There is no shared builder for either: what makes the
two agree is that both are handed the *same* namespace and natural key. The full path — one wide CSV → a `cases` gold table +
a `case_products` Detail Table — is the runnable
[`../pipelines/demo_fan_out.py`](../pipelines/demo_fan_out.py):

```sh
python -m pipelines.demo_fan_out /tmp/demo_fan_out
```

```python
# Cases: shared raw → project case columns → coerce/validate → silver
cases = read(med.raw.reader(SUBJECT))
cases = transform(Filter(lambda row: row["logical_run_id"] == RUN_ID), cases, name="filter-run")
cases = transform(Rename({"case_ref_no": "case_ref"}), cases, name="rename")  # shared normalisation
cases = transform(
    SelectColumns(["case_ref", "adviser", "activity_date", "amount"]), cases, name="select"
)
cases = transform(SchemaCoercion(CaseSchema), cases, name="coerce")
validate(SchemaValidator(CaseSchema), cases, name="post-validate")
write(med.silver.writer("cases", AccumulateByRun(RUN_ID, RUN_ID)), cases, name="write-silver")

# Cases gold: DeriveKey → LatestPerKey → UniqueValidator → current-only gold.
# The *same* NAMESPACE and NATURAL_KEY go into both reductions below, which is
# the whole reason their case_ids match without a join.
derive_key = DeriveKey(into="case_id", namespace=NAMESPACE, natural_key=list(NATURAL_KEY))

gold = read(med.silver.reader("cases"), name="read-silver-cases")
gold = transform(derive_key, gold, name="derive-key-cases")
gold = transform(LatestPerKey(key="case_id", by="load_date"), gold, name="latest-per-key")
validate(UniqueValidator("case_id"), gold, name="unique-validate")
write(med.gold.writer("cases", Refresh()), gold, name="write-gold-cases")

# Products Detail Table gold: DeriveKey (same identity → same key) → Unpivot wide→long
products = read(med.silver.reader("case_products"), name="read-silver-products")
products = transform(derive_key, products, name="derive-key-products")
products = transform(
    Unpivot(id_vars=["case_id"], value_vars=PRODUCT_COLS,
            var_name="product_slot", value_name="product_name"),
    products, name="unpivot",
)
write(med.gold.writer("case_products", Refresh()), products, name="write-gold-products")
```

Both branches read the *same* raw table and share one `Rename` normalisation
instance; each is independently validated and writes its own gold. See
[gold-accumulation.md](gold-accumulation.md) for how gold accumulates and
[case identity and the gold grain](adr/0009-case-identity-and-gold-grain.md)
for the fan-out rationale.

## Bounded-subset processors — `TopNPerGroup`, `Sample`, `SamplePerGroup`

These reduce a population to a bounded subset rather than reshaping it. All
three are exported from `framework.transform` (they existed but were
unreachable through the facade, which is what caused a duplicate copy to grow in
`tools/analytics/`; that fork is now retired and this module is their single
home).

### `TopNPerGroup` — keep the top `n` rows per group

```python
from framework.transform import TopNPerGroup

TopNPerGroup(key="adviser", by="score", n=5, ascending=False, tiebreak="case_id")
```

Generalises `LatestPerKey(key=K, by=B)` to top-`n` per key. It carries its own
sort, so it does not depend on a preceding `Sort` surviving the grouping, and
applies a stable ascending tie-break on `tiebreak` so tied scores rank
reproducibly. A group smaller than `n` passes through whole; an empty feed in
yields an empty feed out.

### `Sample` / `SamplePerGroup` — a seeded, reproducible draw

```python
from framework.transform import Sample, SamplePerGroup

Sample(n=100, seed=7, order="case_id")          # or Sample(fraction=0.1, seed=7)
SamplePerGroup(key="adviser", n=5, seed=7, order="case_id")
```

Both are a **pure function of (input dataset, seed)** — never the run id or the
clock — per [reproducible sampling](adr/0010-reproducible-sampling.md): the run-to-run
variation comes from the upstream population shrinking, not from varying the
randomness. Each orders by `order` before drawing, so the result is invariant to
incoming row order; `SamplePerGroup` derives a per-group seed by stdlib hashing
(stable across Windows/macOS, unlike the salted builtin `hash`) so each group is
drawn independently. `Sample` takes exactly one of `n` or `fraction`
(`0 < fraction <= 1`, resolved against the run's actual population).

**Null group keys are kept.** `TopNPerGroup` and `SamplePerGroup` group with
`dropna=False`: a missing group key is still a group. Dropping it would silently
shrink the output with nothing downstream to notice — the bug the retired fork
had already fixed and the framework copy had not.

### `Parse` — decode a packed text column

```python
from framework.transform import Parse

Parse("payload")                      # json.loads by default
Parse(["a", "b"], parser=int)
```

Runs each value of the named column(s) through a `value -> value` callable,
replacing it in place — a JSON text column becomes structured Python values
ready for a downstream reshape; any parser works (`datetime.fromisoformat`, a
custom record parser). A missing column raises `ValueError`, consistent with the
other column processors.

## Deterministic dates — `DeriveDate`

```python
from datetime import date

from framework.transform import DeriveDate

DeriveDate(
    into="review_date",
    start=date(2026, 8, 1),
    end=date(2026, 8, 31),     # inclusive: the 31st can be drawn
    key="case_id",             # or several columns
    seed=0,                    # optional; a fixed constant, like Sample's
)
```

Gives every row a date between `start` and `end`, **both included**, and writes
it into the `into` column (new or overwrite). The date is a **pure function of
the row's `key` values, the window and `seed`**, so the same case always gets
the same date: on every run, on every machine, whichever other rows are in the
batch and in whatever order they arrive. Pass the same cases in twice and you
get the same dates back; add or remove other cases and the dates of the ones
that stayed do not move.

For each row it hashes

```json
{"key": {"case_id": "c1"}, "seed": 0, "window": ["2026-08-01", "2026-08-31"]}
```

through the same canonical encoding as `DeriveKey`, and counts that many days
(modulo the window's length) on from `start`. The dates are spread across the
window evenly on average, not exactly; a small batch can bunch.

- **The window is part of what is hashed.** Each window draws independently, so
  a case given the 15th of August is not therefore given the 15th of every
  month. The flip side: changing either bound, or `seed`, re-draws *every* date.
  Nothing else moves a case's date.
- **The key is rendered the way `DeriveKey` renders it.** A whole number lands
  on the same date whether pandas is carrying it as `7` or `7.0`, and a column
  outside the key cannot change a date.
- **The column is `datetime64`**, the dtype a declared `date` field is validated
  against, so the output passes a `SchemaValidator` without a `SchemaCoercion`
  step. It is written even onto an empty feed, so the output shape is stable.
- `seed` follows the rule in
  [reproducible sampling](adr/0010-reproducible-sampling.md): a fixed,
  configured constant, never the run id or the clock.

A **null** key value raises `IdentityError`, as it does for `DeriveKey`: a row
that does not carry its identity has no stable date to give it. A missing key
column raises `ValueError` naming the available columns. `start` and `end` must
be `datetime.date` values: a `datetime` is refused with `TypeError` rather than
having its time silently dropped. An `end` before `start` raises `ValueError`
at construction.

## JSON blob reshaping — `ExplodeJsonMap`, `ExplodeJsonList`, `FlattenJsonObject`

`Unpivot` reshapes wide *columns*; these three walk a JSON *blob* held in one
column. They live in `framework.transform.json_shaping` and are **domain-free** —
they know nothing about Cases — and they follow `Unpivot`'s conventions: the
declared `id_vars` are repeated onto every output row, an empty/null/absent blob
contributes zero rows (or null columns, for the flatten) rather than an error,
and output order is deterministic — input row order, then the blob's own
key/element order. A literal JSON `null` is one of those absences, not a wrong
shape: an upstream snapshot writes it for an object it does not have.

`Parse` is the neighbour, not a rival: it decodes a packed text column *in
place*, leaving one structured value per row. These three take the next step and
turn that structure into rows or columns. They accept either form of input — a
JSON text column, or one already decoded into `dict`/`list` values — so a `Parse`
upstream is optional.

Malformed JSON, or JSON of the wrong shape for the transform reading it, raises
`JsonShapeError` (a `PipelineError`, category `data`) naming the column and the
row's 0-based position **within the batch the transform was handed**. It is a
fail-fast error, not a quarantine route: what a feed does about a bad blob stays
the caller's choice.

### `ExplodeJsonMap` — one row per key of a JSON object

```python
from framework.transform import ExplodeJsonMap

ExplodeJsonMap(
    column="answers",                  # the JSON-object column to explode
    key_into="question_id",            # where each map key lands
    id_vars=["case_type", "source_item_id"],   # repeated onto every output row
    fields={                           # subfield path -> output column
        "value": "answer_value",
        "remediationStatus.status": "remediation_status",   # dotted path reaches a 1:1 nest
    },
    exclude_key_prefix="general:",     # ...or include_key_prefix, to partition the blob
)
```

Each key of the object becomes a row. Pass **exactly one** of:

- `fields` — `{subfield path: output column}`. A dotted path reaches into a 1:1
  nest; a field that is not there to lift lands null, whatever the reason — the
  key is absent, the value is a scalar with no subfields at all, or the path
  goes non-object part-way down. Only the **top-level** blob is held to a
  declared shape; these transforms are as permissive about a blob's inner shape
  as `Unpivot` is about a column's contents. Where a map's values vary in shape,
  `value_into` is the mode that carries them whole. The `.` is always a path
  separator and has no escape, so a subfield whose own name contains a dot is
  not reachable by a path — read it with `value_into` instead.
- `value_into` — the whole map value lands in that one column. For maps of
  scalars, or of polymorphic values that no fixed set of columns would fit.

One rule governs both: a value lands as itself if it is a scalar, and as JSON
text if it is not. A live `dict` in a column is not writable — it would fail at
the Writer, naming neither the column nor the row.

Wiring mistakes are refused at construction with a `ValueError`: passing both
`fields` and `value_into` or neither, `strip_key_prefix` with no
`include_key_prefix` to strip, and any output column named twice (two fields
into one column, or a field over an `id_var` — pandas would drop one silently).
A column named in `column` or `id_vars` that is absent at run time raises
`ValueError` naming the available columns, as the other column processors do —
as does a column name that appears twice in the dataset, which would otherwise
read back as a frame rather than a column.

`include_key_prefix` / `exclude_key_prefix` partition one blob between sibling
pipelines by a key convention (`general:*`), so each writes only the rows it
owns; `strip_key_prefix=True` stores the included key without its prefix. A
non-text key — only reachable from pre-decoded input, since JSON keys are text —
carries no prefix, so an include filter drops it and an exclude filter keeps it.

### `ExplodeJsonList` — one row per element of a JSON array

```python
from framework.transform import ExplodeJsonList

ExplodeJsonList(
    column="conversation",
    ordinal_into="seq",                # stable 0-based position within the array
    id_vars=["case_id"],
    fields={"author.name": "author", "timestamp": "posted_at", "body": "body"},
)
```

Each element becomes a row carrying its 0-based position in `ordinal_into` — the
array's order is the record, so it is stamped rather than left to be recovered.
The ordinal is an integer column whether or not this run exploded anything, so
the affinity it is written under does not move between runs.
`fields` lifts subfields exactly as for the map explode.

### `FlattenJsonObject` — a 0-or-1 object onto its own row

```python
from framework.transform import FlattenJsonObject

FlattenJsonObject(
    column="amendedOutcome",
    fields={"outcome": "amended_outcome", "amendedBy.name": "amended_by"},
    drop=True,                         # consume the source column (the default)
)
```

For a column holding **at most one** object per row — an amendment on the Case
row, a resolution on an appeal. Row count is unchanged: a null or absent object
leaves the declared columns null rather than dropping the row. `drop=False`
keeps the blob alongside the columns lifted out of it.

A field target may name the **source column itself**: the lifted value replaces
the blob in place and the column is not dropped from under it, exactly as
`JoinColumns` writes into one of the columns it consumes. A target naming
*another* existing column overwrites it, which is how a flatten refreshes a
column it has landed before.

## Aggregate helpers — around a gold reduction's group-by

An Aggregate table is one row per combination of the dimensions it declares plus
its measures. What each table *reduces* is that table's own code, beside it in
its `metrics.py` / `gold.py`. What every reduction does *around* its group-by is
the same, and `framework.transform` spells it once. They are plain functions a
reduction calls on one line, in the order it reads, so a breakpoint on the line
shows the rows; they are engine-confined, taking the backing frame's own types
once the reduction has crossed `to_pandas()`.

```python
from framework.transform import count_by, fill_dimensions, ratio, shaped, summarise
from tools.observability.timestamps import elapsed, instants, local_months

frame = fill_dimensions(cases.to_pandas(), {"void_reason": UNSTATED})
frame["_age"] = elapsed(instants(frame["created"]), instants(frame["voided_at"]))
frame["void_month"] = local_months(frame["voided_at"])
rows = [
    {
        "void_month": month,
        "case_type": case_type,
        "case_count": len(group),
        "no_reason_share": ratio((group["void_reason"] == UNSTATED).sum(), len(group)),
        **summarise(group["_age"], "age_at_void_days"),   # _mean, _p50, _p90, _max
    }
    for (month, case_type), group in frame.groupby(["void_month", "case_type"])
]
return shaped(rows, CaseVoidMonthly, stamp={"as_of_utc": as_of}, sort_by=("void_month", "case_type"))
```

| Helper | What |
|--------|------|
| `statistic(value, places=3)` | A statistic as it is published: rounded, or `None` where there was nothing to take (pandas hands back `NaN` for the mean of nothing, and NULL says so where a zero would lie). |
| `summarise(values, prefix, quantiles=(0.5, 0.9), places=3)` | The mean, each quantile and the maximum of a column, keyed `<prefix>_mean`, `<prefix>_p50`, `<prefix>_p90`, `<prefix>_max`. Ask for `quantiles=(0.5, 0.95)` for a `_p95`, or `quantiles=()` for mean and max only. Nulls are dropped first; every statistic is `None` when nothing is left. |
| `ratio(numerator, denominator, places=4)` / `ratios(numerator, denominator, places=4)` | A share or rate that is `None` (NULL, over two columns) rather than a division error where the denominator is zero or missing. |
| `total(values)` | A sum that stays `None` when no row reported a value, so "nothing was measured" does not become `0`. |
| `fill_dimensions(frame, {column: literal})` | Replace a dimension's NULLs with the literal that stands in for them *before* the group-by, so the grain has no hole a reader would silently drop. The literals every subject shares live in `shared.reporting`. |
| `count_by(frame, dimensions, measure=..., fills=...)` | One row per combination of the dimensions, counted as `measure`, sorted by the dimensions; over no rows it keeps every column, so the table's shape does not depend on whether anything was counted. |
| `shaped(rows, schema, stamp=..., sort_by=...)` | Land rows (a list of dicts or a frame) as the table the schema dataclass declares: its columns, in its order, as its types — `string` dimensions, `int64` counts, `float64` statistics, nullable `boolean` flags, `datetime64` dates. `stamp` sets constant columns (the run's as-of instant) on an empty result too. An empty result therefore passes the same `SchemaValidator` a populated one does; a declared column the rows lack is an error, not a silent NULL. |

The instant arithmetic a reduction buckets by is not here but beside the rule it
applies, in `tools.observability.timestamps`: `instants` parses a whole column
of stored ISO text (`NaT` where a value does not parse — a reporting reduction
summarises what it can read, where the silver boundary's `SchemaCoercion` fails
loudly on the same input, deliberately), `local_dates` / `local_date_texts` /
`local_months` take each instant's **local** calendar date through the
`local_timezone` seam, and `elapsed(start, end, unit="days")` is a non-negative
duration over two instants or two columns.

## Not yet (follow-on tickets)

- **Typed `Case` objects** at the domain edge: the CasePool returns the bulk-tier
  `Dataset` today; materialising fully typed Cases on demand is the
  typed-on-demand edge at the domain layer.
