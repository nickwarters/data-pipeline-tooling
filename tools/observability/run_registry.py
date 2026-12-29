"""The run registry: a query store for structured ``RunLog`` records.

A ``RunLog`` writes one JSON object per step plus a run summary to a ``.log``
file, all sharing a ``pipeline_run_id`` (the concrete pipeline attempt). This
module loads those records into its own queryable SQLite store so operators can
answer
"did last night's Ingest for Case Type B succeed, how many rows, did anything
warn?" without grepping free text.

The stored shape is not restated here: the table, the additive column migration,
the ``INSERT`` and the row decode are all derived from the single field
declaration in :mod:`tools.observability.record_schema`, so what is written and
what is read can never drift from what the log emits.

Opening the file and migrating it are separate jobs. Migration is write work,
and a writer's lock is exclusive because WAL is unavailable on the share.
Migration is therefore attempted once per instance and writes only when the file
is actually behind, leaving later read-only connections free of migration work.

It is a *query* store, not a ``Dataset`` carrier, so it stays stdlib-only
(``json`` + ``sqlite3``) and never touches pandas. It opens through the shared
``connect`` factory in ``framework._internal.connection`` so SQLite settings stay
centralized.

Ingest is incremental: each ``.log`` file's last consumed byte position is
persisted in the registry DB (``ingest_progress`` table).  On the next call,
only the new tail bytes are read so cost does not grow with total history — an
important property when the file lives on a network share.  If the
file is shorter than the recorded offset (truncation / rotation), the offset is
reset to 0 and the whole file is re-read from the top; idempotency via
``INSERT OR IGNORE`` guarantees no double-counting.
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterable
from datetime import date, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

from framework._internal.connection import connect
from tools.observability.record_schema import (
    RUN_RECORD_COLUMNS,
    RUN_RECORD_PRIMARY_KEY,
    create_table_sql,
    ensure_columns,
    insert_sql,
)
from tools.observability.timestamps import start_of_local_day, utc_now_iso

if TYPE_CHECKING:
    from framework.run.address import RunAddress

_TABLE = "run_records"
# Both statements are derived from the one field declaration, so the stored
# shape and what is written into it cannot disagree.
_CREATE_RUN_RECORDS = create_table_sql(
    _TABLE, RUN_RECORD_COLUMNS, RUN_RECORD_PRIMARY_KEY
)
_INSERT_RUN_RECORD = insert_sql(_TABLE, RUN_RECORD_COLUMNS, or_ignore=True)

_CREATE_INGEST_PROGRESS = """
    CREATE TABLE IF NOT EXISTS ingest_progress (
        log_path    TEXT PRIMARY KEY,
        byte_offset INTEGER NOT NULL
    )
"""

# Serves ``latest_success``, which every declared upstream asks once per run and
# would otherwise answer by reading the whole history. Partial on purpose: one
# entry per run rather than per step, so ingesting a run's records costs no more.
# The query must spell ``step = 'run'`` as a literal for SQLite to use it.
_CREATE_RUN_SUMMARY_INDEX = """
    CREATE INDEX IF NOT EXISTS idx_run_records_run_summary
    ON run_records (step_address, status, timestamp)
    WHERE step = 'run'
"""

# Serves the "latest run" reads behind ``cli status``. Partial on purpose: one
# entry per run rather than per step keeps it small and cheap to maintain on
# ingest. A query must spell ``step = 'run'`` as a literal for SQLite to use it.
_CREATE_LATEST_RUN_INDEX = """
    CREATE INDEX IF NOT EXISTS idx_run_records_latest_run
    ON run_records (pipeline, timestamp)
    WHERE step = 'run'
"""

# The step address of a record that predates the column: derived from the
# pipeline and step it already carries.
_BACKFILL_STEP_ADDRESS = """
    UPDATE run_records
    SET step_address = CASE
        WHEN step = 'run' THEN pipeline
        ELSE pipeline || '.' || step
    END
    WHERE step_address IS NULL
      AND pipeline IS NOT NULL
      AND step IS NOT NULL
"""

_PENDING_BACKFILL = """
    SELECT 1 FROM run_records
    WHERE step_address IS NULL AND pipeline IS NOT NULL AND step IS NOT NULL
    LIMIT 1
"""

# The ledger of one-off data migrations already applied to this file. A row is
# written in the same transaction as the migration it names, so a crash part-way
# leaves no row and the migration is simply retried on the next open.
_CREATE_MIGRATIONS = """
    CREATE TABLE IF NOT EXISTS registry_migrations (
        name       TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
    )
"""
_STEP_ADDRESS_BACKFILL = "step_address_backfill"


class RunRegistry:
    """A queryable SQLite store of ingested RunLog records."""

    def __init__(
        self, db_path: str | os.PathLike[str], busy_timeout_ms: int = 5000
    ) -> None:
        self._db_path = Path(db_path)
        self._busy_timeout_ms = busy_timeout_ms
        self._migrated = False

    def _connect(self):
        """Open a connection, migrating the file once per instance.

        Migration is DDL plus a one-off backfill, so it is attempted once per
        instance. With the rollback journal, a migration takes an exclusive
        writer lock; later read-only connections therefore open without running
        migration work again.
        """
        if not self._migrated:
            self._db_path.parent.mkdir(parents=True, exist_ok=True)
        con = connect(self._db_path, self._busy_timeout_ms)
        if not self._migrated:
            self._migrate(con)
            self._migrated = True
        return con

    def _migrate(self, con) -> None:
        """Bring the file up to the declared shape; write only if it is behind.

        A registry DB created before a field joined the record schema lacks its
        column, and the INSERT names every declared one. Whatever is missing is
        added in place rather than the table re-created — the store lives on a
        shared drive and is not disposable. Nothing here writes when the file is
        already current, so the common path takes no write lock at all.

        The ``step_address`` backfill is the one statement that touches existing
        rows, so it is remembered rather than repeated. Gating it on "was the
        column just added?" alone would be wrong: a process that added the
        column and then died before the backfill committed would leave those
        rows NULL forever and address-based freshness lookups silently blind. So
        the backfill is instead gated on a ledger row written in the *same*
        transaction — until that row exists the work is considered outstanding,
        and a file that still has rows awaiting an address gets them.

        The run-summary indexes need no ledger row: each is one atomic statement,
        and its presence in the file is the record that it was built. They come
        last because a legacy file only gains the column one of them covers above.
        """
        con.execute(_CREATE_RUN_RECORDS)
        con.execute(_CREATE_INGEST_PROGRESS)
        con.execute(_CREATE_MIGRATIONS)
        added = ensure_columns(con, _TABLE, RUN_RECORD_COLUMNS)
        if not _migration_applied(con, _STEP_ADDRESS_BACKFILL):
            # The probe is what catches a file whose column arrived in an
            # earlier, interrupted attempt. It is skipped once the ledger row
            # exists, so a current file never scans the table to open it.
            if "step_address" in added or con.execute(_PENDING_BACKFILL).fetchone():
                con.execute(_BACKFILL_STEP_ADDRESS)
            _mark_migration_applied(con, _STEP_ADDRESS_BACKFILL)
            con.commit()
        con.execute(_CREATE_RUN_SUMMARY_INDEX)
        con.execute(_CREATE_LATEST_RUN_INDEX)

    def ingest(self, log_path: str | os.PathLike[str]) -> int:
        """Load a RunLog JSONL file into the store; return the count of new records.

        Incremental (high-water-mark) ingest
        ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
        The byte offset of the last fully consumed line is persisted in the
        ``ingest_progress`` table, keyed by the normalised absolute path of the
        log file.  On each call only the *new tail* is read, so cost is
        proportional to new records rather than total history.

        Truncation / rotation
            If the file is shorter than the stored offset, the file has been
            rotated or replaced.  The offset is reset to 0 and the whole file
            is re-read from the top.  ``INSERT OR IGNORE`` on the primary key
            ``(pipeline_run_id, step, step_ordinal)`` guarantees idempotency — no
            row is double-counted even if a later ingest revisits earlier content.

        Partial-line safety
            The tail is read in binary mode so byte positions are not distorted
            by newline translation on Windows (CRLF/LF).  Only lines terminated
            by ``\\n`` are parsed; a trailing fragment without a final ``\\n``
            means the writer is still mid-append.  That fragment is left for the
            next call: the stored offset advances only through the last complete
            line (the last ``\\n`` in the tail).  Blank lines are skipped but
            their bytes do count toward the consumed offset.

        Ordinal seeding across the boundary
            ``step_ordinal`` is the zero-based position of a record among all
            records sharing the same ``(pipeline_run_id, step)`` in the file.  When
            ingesting only the tail, a naïve empty ``seen`` dict would restart
            ordinal numbering from 0, colliding with rows already in the DB.
            To prevent silent drops via ``INSERT OR IGNORE``, the distinct
            ``pipeline_run_id`` values appearing in the tail are looked up in
            ``run_records`` first, and the ``seen`` dict is pre-seeded with
            ``MAX(step_ordinal) + 1`` per ``(pipeline_run_id, step)`` so tail
            records continue from the correct next ordinal.

        The new offset and the inserted records are committed in the same
        transaction so a crash leaves the DB in a consistent, re-ingestion-safe
        state.
        """
        path = Path(log_path)
        norm_path = os.fspath(path.resolve())
        con = self._connect()
        try:
            row = con.execute(
                "SELECT byte_offset FROM ingest_progress WHERE log_path = ?",
                (norm_path,),
            ).fetchone()
            offset = row[0] if row else 0

            file_size = path.stat().st_size
            if file_size < offset:
                offset = 0

            with path.open("rb") as fh:
                fh.seek(offset)
                tail = fh.read()

            # Only consume through the last complete line (terminated by \n).
            last_newline = tail.rfind(b"\n")
            if last_newline == -1:
                # No complete line in the tail — nothing to process.
                return 0
            consumed = tail[: last_newline + 1]
            new_offset = offset + len(consumed)

            raw_lines = [
                chunk.rstrip(b"\r").decode("utf-8") for chunk in consumed.split(b"\n")
            ]

            tail_records: list[dict] = []
            tail_run_ids: set[str] = set()
            for raw in raw_lines:
                if not raw.strip():
                    continue
                rec = json.loads(raw)
                tail_records.append(rec)
                tail_run_ids.add(rec["pipeline_run_id"])

            seen: dict[tuple[str, str], int] = {}
            if tail_run_ids:
                placeholders = ",".join("?" * len(tail_run_ids))
                rows = con.execute(
                    f"""
                    SELECT pipeline_run_id, step, MAX(step_ordinal) + 1
                    FROM run_records
                    WHERE pipeline_run_id IN ({placeholders})
                    GROUP BY pipeline_run_id, step
                    """,
                    tuple(tail_run_ids),
                ).fetchall()
                for pipeline_run_id, step, next_ordinal in rows:
                    seen[(pipeline_run_id, step)] = next_ordinal

            inserted = 0
            for rec in tail_records:
                key = (rec["pipeline_run_id"], rec["step"])
                ordinal = seen.get(key, 0)
                seen[key] = ordinal + 1
                # The two columns the store owns rather than the log: the
                # ordinal, and the address a legacy record predates.
                values = {
                    **rec,
                    "step_address": _step_address(rec),
                    "step_ordinal": ordinal,
                }
                cur = con.execute(
                    _INSERT_RUN_RECORD,
                    tuple(f.to_sql(values.get(f.name)) for f in RUN_RECORD_COLUMNS),
                )
                inserted += cur.rowcount

            con.execute(
                """
                INSERT INTO ingest_progress (log_path, byte_offset)
                VALUES (?, ?)
                ON CONFLICT(log_path) DO UPDATE SET byte_offset = excluded.byte_offset
                """,
                (norm_path, new_offset),
            )
            con.commit()
            return inserted
        finally:
            con.close()

    def records_for_run(self, pipeline_run_id: str) -> list[dict]:
        """Every step record of one pipeline run, in execution (ingest) order."""
        return self._select(
            "WHERE pipeline_run_id = ? ORDER BY timestamp, rowid", (pipeline_run_id,)
        )

    def records_for_logical_run(self, logical_run_id: str) -> list[dict]:
        """Every record sharing a business run / idempotency key, oldest first.

        The result deliberately spans several ``pipeline_run_id``s: that span
        is how a re-drive is tied back to the attempt(s) it replaces.
        """
        return self._select(
            "WHERE logical_run_id = ? ORDER BY timestamp, rowid", (logical_run_id,)
        )

    def writes_for_run(self, pipeline_run_id: str) -> list[dict]:
        """The committed writes of one run — what it actually landed, oldest first.

        A run's *outputs*, rather than all of its steps: only records that
        committed an artifact and named at least one
        :term:`Data Location`. ``pipeline_run_id`` may be a leading prefix of the
        id, because the truncated eight characters the console prints are what an
        operator has to hand.
        """
        records = self._select(
            "WHERE pipeline_run_id LIKE ? AND committed = 1 ORDER BY timestamp, rowid",
            (f"{pipeline_run_id}%",),
        )
        return [r for r in records if r.get("data_locations")]

    def last_write_of(self, name: str, *, namespace: str | None = None) -> dict | None:
        """The most recent run that committed a write to the table (or file) ``name``.

        The reverse of :meth:`writes_for_run`: from a piece of data back to the
        run that produced it. ``namespace`` narrows an ambiguous name — the same
        table name in ``raw.db`` and ``silver.db`` is two locations, not one.

        ``data_locations`` is stored as JSON text, so the SQL narrows by
        substring and the exact ``{namespace, name}`` match is made on the
        decoded record — the decode stays on the one ``_select`` path rather than
        being re-implemented in SQL.

        For a ``Refresh()`` target this is the *whole* answer: the table is
        rebuilt wholesale each run, so the last committing run wrote every row in
        it. For an accumulating target it names the last run to write, not the
        run behind any particular row.
        """
        candidates = self._select(
            "WHERE committed = 1 AND data_locations LIKE ? "
            "ORDER BY timestamp DESC, rowid DESC",
            (f'%"{name}"%',),
        )
        for record in candidates:
            for location in record.get("data_locations") or []:
                if location.get("name") != name:
                    continue
                if namespace is not None and location.get("namespace") != namespace:
                    continue
                return record
        return None

    def query_runs(
        self, pipeline: str | None = None, status: str | None = None
    ) -> list[dict]:
        """The run summaries (one per run), oldest first, optionally narrowed.

        Only the ``run`` summary record is returned — the operator's headline row
        per run (overall status, totals, aggregated warn-hits). ``pipeline`` and
        ``status`` narrow the result; ordering is by emit ``timestamp``.
        """
        clauses = ["step = 'run'"]
        params: list[object] = []
        if pipeline is not None:
            clauses.append("pipeline = ?")
            params.append(pipeline)
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        where = "WHERE " + " AND ".join(clauses) + " ORDER BY timestamp, rowid"
        return self._select(where, tuple(params))

    def records_for_address(self, address: str) -> list[dict]:
        """Every record for a stable pipeline/step address, oldest first."""
        return self._select(
            "WHERE step_address = ? ORDER BY timestamp, rowid", (address,)
        )

    def has_successful_address(self, address: str) -> bool:
        """Whether the address has at least one successful ingested record."""
        con = self._connect()
        try:
            row = con.execute(
                """
                SELECT 1 FROM run_records
                WHERE step_address = ? AND status = 'ok'
                LIMIT 1
                """,
                (address,),
            ).fetchone()
            return row is not None
        finally:
            con.close()

    def succeeded_logical_run_ids(
        self, pipeline: str, logical_run_ids: Iterable[str] | None = None
    ) -> set[str]:
        """Business run keys of ``pipeline`` that have at least one ok attempt.

        "Succeeded" means the ``run`` summary closed ``status = 'ok'``; "any ok
        attempt wins" — a key with a failed attempt followed by a later ok
        attempt still reads satisfied, because this answers "did an attempt
        ever close ok", not "is the data present". A key equal to its own
        attempt id is excluded, as is a key with no business run at all.
        ``logical_run_ids``, if given, bounds the result to that candidate set
        (an empty iterable returns ``set()`` without querying).
        """
        candidates = tuple(logical_run_ids) if logical_run_ids is not None else None
        if candidates is not None and not candidates:
            return set()
        con = self._connect()
        try:
            sql = """
                SELECT DISTINCT logical_run_id
                FROM run_records
                WHERE step = 'run' AND status = 'ok' AND pipeline = ?
                  AND logical_run_id IS NOT NULL
                  AND logical_run_id != pipeline_run_id
            """
            params: list[object] = [pipeline]
            if candidates is not None:
                placeholders = ",".join("?" * len(candidates))
                sql += f" AND logical_run_id IN ({placeholders})"
                params.extend(candidates)
            return {row[0] for row in con.execute(sql, tuple(params))}
        finally:
            con.close()

    def latest_success(
        self,
        address: "RunAddress | str",
        *,
        on: date | None = None,
        on_or_after: date | None = None,
    ) -> dict | None:
        """Latest successful record for a pipeline or step address.

        Date filters use the local calendar date of the UTC run-log timestamp.
        Whole-pipeline addresses match the ``run`` summary record; step/task
        addresses match successful non-``run`` records for that step.
        """
        from framework.run.address import RunAddress

        if on is not None and on_or_after is not None:
            raise ValueError("Pass either on or on_or_after, not both")
        target = RunAddress.parse(address) if isinstance(address, str) else address
        clauses = ["step_address = ?", "status = 'ok'"]
        params: list[object] = [target.label]
        if target.step is None:
            clauses.append("step = 'run'")
        else:
            clauses.append("step != 'run'")
        if on is not None:
            clauses.append("timestamp >= ? AND timestamp < ?")
            params.extend((_start_of_day(on), _start_of_next_day(on)))
        if on_or_after is not None:
            clauses.append("timestamp >= ?")
            params.append(_start_of_day(on_or_after))
        rows = self._select(
            "WHERE "
            + " AND ".join(clauses)
            + " ORDER BY timestamp DESC, rowid DESC LIMIT 1",
            tuple(params),
        )
        return rows[0] if rows else None

    def runs_that_warned(self) -> list[dict]:
        """Run summaries that tolerated a warn-severity breach, oldest first.

        A warn-severity breach keeps the run ``ok`` but carries its message on
        the summary's ``warn_hits``. The empty ``[]`` is stored as literal JSON
        text, so a warned run is one whose ``warn_hits`` column is neither null
        nor ``'[]'``.
        """
        return self._select(
            "WHERE step = 'run' AND warn_hits IS NOT NULL AND warn_hits != '[]' "
            "ORDER BY timestamp, rowid",
            (),
        )

    def latest_run(self, pipeline: str) -> dict | None:
        """The most recent run summary of one pipeline, or ``None`` if it never ran."""
        rows = self._select(
            "WHERE step = 'run' AND pipeline = ? "
            "ORDER BY timestamp DESC, rowid DESC LIMIT 1",
            (pipeline,),
        )
        return rows[0] if rows else None

    def latest_run_per_pipeline(self) -> list[dict]:
        """The most recent run summary for each pipeline — one row per pipeline.

        "Latest" is by emit ``timestamp`` (``rowid`` breaks an exact tie), so the
        answer to "did last night's run for pipeline X succeed?" is a single row
        per X.

        The recursive step hops from one pipeline name to the next through the
        index, and each name then seeks its own latest run. The cost follows the
        number of pipelines, not the length of their history: over a share, every
        page of history read is a round trip, and a slow read holds off writers.
        """
        return self._select(
            """
            WHERE rowid IN (
                WITH RECURSIVE names(pipeline) AS (
                    SELECT MIN(pipeline) FROM run_records WHERE step = 'run'
                    UNION ALL
                    SELECT (
                        SELECT MIN(pipeline) FROM run_records
                        WHERE step = 'run' AND pipeline > names.pipeline
                    )
                    FROM names WHERE names.pipeline IS NOT NULL
                )
                SELECT (
                    SELECT rowid FROM run_records
                    WHERE step = 'run' AND pipeline = names.pipeline
                    ORDER BY timestamp DESC, rowid DESC LIMIT 1
                )
                FROM names
            )
            ORDER BY pipeline
            """,
            (),
        )

    def recent_row_counts(
        self, pipeline: str, limit: int = 10, step: str = "read"
    ) -> list[int]:
        """Read-step volumes of recent *successful* runs of ``pipeline``, newest first.

        The baseline source for volume checks: the row count each of the last
        ``limit`` runs read, most-recent-first. Only runs whose summary closed
        ``ok`` count — an aborted run must not poison the baseline it derives.
        ``step`` selects which step's ``rows_out`` is the feed's "volume"; it
        defaults to ``read`` (the just-ingested source count, before any
        processing).
        """
        con = self._connect()
        try:
            cur = con.execute(
                """
                SELECT r.rows_out
                FROM run_records r
                WHERE r.pipeline = ? AND r.step = ? AND r.rows_out IS NOT NULL
                  AND EXISTS (
                      SELECT 1 FROM run_records s
                      WHERE s.pipeline_run_id = r.pipeline_run_id
                        AND s.step = 'run' AND s.status = 'ok'
                  )
                ORDER BY r.timestamp DESC, r.rowid DESC
                LIMIT ?
                """,
                (pipeline, step, limit),
            )
            return [row[0] for row in cur.fetchall()]
        finally:
            con.close()

    def recent_profiles(self, address: str, limit: int = 10) -> list[dict]:
        """Per-column profiles of recent *successful* runs at ``address``, newest first.

        The baseline source for :class:`~tools.observability.profile.ProfileDriftCheck`
        — the statistical analogue of :meth:`recent_row_counts`. Each entry is the
        decoded ``DatasetProfile`` record a profile step recorded at the stable
        ``step_address``; only runs whose summary closed ``ok`` count, so an
        aborted run never poisons the baseline it derives. Newest-first, capped at
        ``limit``.
        """
        con = self._connect()
        try:
            cur = con.execute(
                """
                SELECT r.profile
                FROM run_records r
                WHERE r.step_address = ? AND r.profile IS NOT NULL
                  AND EXISTS (
                      SELECT 1 FROM run_records s
                      WHERE s.pipeline_run_id = r.pipeline_run_id
                        AND s.step = 'run' AND s.status = 'ok'
                  )
                ORDER BY r.timestamp DESC, r.rowid DESC
                LIMIT ?
                """,
                (address, limit),
            )
            return [json.loads(row[0]) for row in cur.fetchall()]
        finally:
            con.close()

    def _select(self, where: str, params: tuple) -> list[dict]:
        """Run a SELECT over run_records and decode each row to a record dict."""
        con = self._connect()
        try:
            cur = con.execute(f"SELECT * FROM run_records {where}", params)
            cols = [d[0] for d in cur.description]
            return [_row_to_record(dict(zip(cols, row))) for row in cur.fetchall()]
        finally:
            con.close()


def _row_to_record(row: dict) -> dict:
    """Decode a stored row back to the record the RunLog wrote.

    Each field decodes itself — the JSON-encoded lists back to lists, the 0/1
    artifact marker back to a bool — so the read path cannot fall behind the
    write path. Reading by name (rather than position) keeps a migrated store
    correct: its added columns sit at the end of the physical table.
    """
    return {**row, **{f.name: f.from_sql(row.get(f.name)) for f in RUN_RECORD_COLUMNS}}


def _migration_applied(con, name: str) -> bool:
    row = con.execute(
        "SELECT 1 FROM registry_migrations WHERE name = ?", (name,)
    ).fetchone()
    return row is not None


def _mark_migration_applied(con, name: str) -> None:
    con.execute(
        "INSERT OR IGNORE INTO registry_migrations (name, applied_at) VALUES (?, ?)",
        (name, utc_now_iso()),
    )


def _start_of_day(value: date) -> str:
    """The lower bound of a run date, in the shape the stored column carries.

    A run date is a *local* calendar date and a stored timestamp is a UTC
    instant, so the bound is local midnight expressed as UTC — and formatted
    exactly as the emitter formats a record, so SQLite's text comparison is
    comparing like with like rather than relying on a naive string happening to
    sort next to an offset-bearing one.
    """
    return start_of_local_day(value)


def _start_of_next_day(value: date) -> str:
    return start_of_local_day(value + timedelta(days=1))


def _step_address(rec: dict) -> str | None:
    address = rec.get("step_address")
    if address:
        return address
    pipeline = rec.get("pipeline")
    step = rec.get("step")
    if not pipeline or not step:
        return None
    if step == "run":
        return pipeline
    return f"{pipeline}.{step}"
