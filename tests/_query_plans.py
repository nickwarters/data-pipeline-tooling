"""Record how SQLite plans the statements the code under test really issues.

A missing index changes no result, so only the plan shows it. Asking SQLite to
explain each statement as it is executed keeps a test about the shipped SQL
rather than about a copy of it.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class PlannedStatement:
    """One executed statement and the steps SQLite planned for it."""

    sql: str
    steps: tuple[str, ...]


def explaining_connect(
    planned: list[PlannedStatement],
) -> Callable[..., sqlite3.Connection]:
    """A stand-in for the ``connect`` factory that appends each plan to ``planned``.

    Patch it over the ``connect`` name in the module under test. Only ``SELECT``
    and ``INSERT`` are explained: they are the lookups, and the rest is DDL.
    """

    class ExplainingConnection(sqlite3.Connection):
        def execute(self, sql, parameters=()):
            if sql.lstrip().upper().startswith(("SELECT", "INSERT")):
                rows = super().execute(f"EXPLAIN QUERY PLAN {sql}", parameters)
                planned.append(PlannedStatement(sql, tuple(row[3] for row in rows)))
            return super().execute(sql, parameters)

    def connect(db_path, busy_timeout_ms: int = 5000) -> sqlite3.Connection:
        return sqlite3.connect(
            db_path, timeout=busy_timeout_ms / 1000, factory=ExplainingConnection
        )

    return connect
