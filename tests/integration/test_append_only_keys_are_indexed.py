"""Every deployed append-only table can look its key up without a scan.

An append-only load checks each incoming row against the target by key. Without
an index on that key SQLite reads the whole history once per incoming row, so a
poll slows down with every poll before it. Nothing fails and no row differs, so
the plan of the statements a real run issues is the only place it shows.
"""

from __future__ import annotations

import pytest

from framework.io import AppendOnly, writers
from framework.run import RunContext, active_context
from pipelines.case_support_log import pipeline as case_support_log
from pipelines.cora_access_log import pipeline as cora_access_log
from pipelines.notifications import pipeline as notifications
from pipelines.sharepoint_cases import pipeline as sharepoint_cases
from pipelines.sharepoint_cases.gold import DETAIL_TABLES, SILVER_TABLE
from tests._query_plans import explaining_connect
from tests.framework_testing import build_databases, given_rows
from tools.medallion import medallion
from tools.store import StoreRegistry


@pytest.fixture()
def planned(monkeypatch):
    statements = []
    monkeypatch.setattr(writers, "connect", explaining_connect(statements))
    return statements


def _merge_steps(planned):
    """The planned steps of the append-only merges, staging side excluded."""
    return [
        step
        for statement in planned
        if "EXISTS (SELECT 1 FROM" in statement.sql
        for step in statement.steps
        if step.startswith(("SCAN", "SEARCH")) and "_stage_" not in step
    ]


def _assert_looked_up_by_index(planned, tables):
    steps = _merge_steps(planned)
    # The positive half: each table was reached, so an empty plan cannot pass.
    assert {step.split()[1] for step in steps} == set(tables)
    assert [step for step in steps if step.startswith("SCAN")] == []


@pytest.mark.parametrize(
    ("feed", "tables"),
    [
        (sharepoint_cases, {"case_observation", SILVER_TABLE, *DETAIL_TABLES}),
        (case_support_log, {"support_log_entry"}),
        (cora_access_log, {"access_log_entry"}),
    ],
    ids=["sharepoint_cases", "case_support_log", "cora_access_log"],
)
def test_a_poll_finds_what_it_already_holds_by_index(tmp_path, planned, feed, tables):
    base_dir = build_databases(tmp_path, feed.FEED_NAME)
    context = RunContext(base_dir=base_dir, pipeline=feed.FEED_NAME)

    with active_context(context):
        feed.run(context, client=feed.LocalJsonListClient())

    _assert_looked_up_by_index(planned, tables)


@pytest.mark.parametrize(
    ("table", "key"),
    [
        (notifications.LEDGER_TABLE, notifications.LEDGER_KEY),
        (notifications.REPORTABLE_LEDGER_TABLE, notifications.REPORTABLE_LEDGER_KEY),
    ],
)
def test_a_notified_ledger_finds_who_was_told_by_index(tmp_path, planned, table, key):
    # A ledger row is exactly its key plus the provenance column.
    base_dir = build_databases(tmp_path, notifications.SUBJECT)
    gold = medallion(StoreRegistry(base_dir), notifications.SUBJECT).gold
    row = given_rows([dict.fromkeys(key, "x")]).read()

    gold.writer(table, AppendOnly(key)).write(row)

    _assert_looked_up_by_index(planned, {table})
