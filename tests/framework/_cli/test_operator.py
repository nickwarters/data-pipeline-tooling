"""Operator CLI (`python -m cli`).

Drives the CLI as a subprocess so the tests exercise the same entry point an
operator does: argument parsing, dispatch, exit codes, and console output. These
tests cover the CLI *plumbing* only, so they run against the throwaway fixture
pipelines under ``tests/fixtures/clipipelines/`` rather than the real application
pipelines -- nothing here should break when ``pipelines/ingest`` or
``pipelines/selection`` change. The real pipelines' own end-to-end CLI coverage
lives in ``tests/integration/test_operator_cli_e2e.py``. Everything runs on local
SQLite only, with no external services.
"""

import datetime as dt
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "tests" / "fixtures"


def _cli(*args):
    # Put the fixture pipelines on the import path so `run clipipelines/<name>`
    # resolves to tests/fixtures/clipipelines/<name>/pipeline.py.
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(FIXTURES), os.environ.get("PYTHONPATH", "")]
        ),
    }
    return subprocess.run(
        [sys.executable, "-m", "cli", *args],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
    )


def _checkpoint_fixture(base_dir):
    from tools.source_checkpoint import SourceCheckpointStore

    store = SourceCheckpointStore(base_dir)
    for source in ("site/list-z-full-key", "site/list-a-full-key"):
        store.commit(
            source,
            dt.datetime(2026, 8, 5, 8, 30, tzinfo=dt.timezone.utc),
            batch_id=f"full-batch-{source}",
            pipeline_run_id=f"full-run-{source}",
        )
    return store


def test_checkpoints_show_human_and_json_report_all_provenance(tmp_path):
    store = _checkpoint_fixture(tmp_path / "données #100%")
    before = store.path.read_bytes()
    files = set(tmp_path.rglob("*"))

    human = _cli("checkpoints", "show", "--base-dir", str(store.path.parent.parent))
    machine = _cli(
        "checkpoints", "show", "--base-dir", str(store.path.parent.parent), "--json"
    )

    assert human.returncode == machine.returncode == 0
    expected = store.list_checkpoints()
    assert json.loads(machine.stdout) == expected
    for row in expected:
        for field, value in row.items():
            assert f"{field}: {value}" in human.stdout
    assert human.stdout.index("source_key: site/list-a-full-key") < (
        human.stdout.index("source_key: site/list-z-full-key")
    )
    assert machine.stderr == human.stderr == ""
    assert store.path.read_bytes() == before
    assert set(tmp_path.rglob("*")) == files


def test_checkpoints_show_source_is_an_exact_filter(tmp_path):
    store = _checkpoint_fixture(tmp_path)
    source = "site/list-z-full-key"

    result = _cli(
        "checkpoints", "show", "--base-dir", str(tmp_path), "--source", source, "--json"
    )
    no_match = _cli(
        "checkpoints",
        "show",
        "--base-dir",
        str(tmp_path),
        "--source",
        "site/list",
        "--json",
    )

    assert result.returncode == no_match.returncode == 0
    assert json.loads(result.stdout) == store.list_checkpoints(source)
    assert json.loads(no_match.stdout) == []


def test_checkpoints_show_absence_is_success_and_creates_nothing(tmp_path):
    missing = tmp_path / "missing"
    human = _cli("checkpoints", "show", "--base-dir", str(missing))
    machine = _cli("checkpoints", "show", "--base-dir", str(missing), "--json")

    assert human.returncode == machine.returncode == 0
    assert "no matching source checkpoints" in human.stdout
    assert json.loads(machine.stdout) == []
    assert human.stderr == machine.stderr == ""
    assert list(tmp_path.iterdir()) == []


def test_checkpoints_show_env_resolution_and_explicit_path_precedence(
    tmp_path, monkeypatch
):
    configured = _checkpoint_fixture(tmp_path / "configured")
    explicit = tmp_path / "explicit"
    monkeypatch.setenv("PIPELINE_DATA_DIR_DEV", str(configured.path.parent.parent))
    monkeypatch.setenv("PIPELINE_ENV", "dev")

    default = _cli("checkpoints", "show", "--json")
    named = _cli("checkpoints", "show", "--env", "dev", "--json")
    override = _cli(
        "checkpoints", "show", "--env", "dev", "--base-dir", str(explicit), "--json"
    )

    assert default.returncode == named.returncode == override.returncode == 0
    assert (
        json.loads(default.stdout)
        == json.loads(named.stdout)
        == (configured.list_checkpoints())
    )
    assert json.loads(override.stdout) == []
    assert not explicit.exists()


@pytest.mark.parametrize("malformed_table", [False, True], ids=["corrupt", "schema"])
def test_checkpoints_show_reports_database_errors_without_traceback(
    tmp_path, malformed_table
):
    path = tmp_path / "_checkpoints" / "sources.db"
    path.parent.mkdir()
    if malformed_table:
        con = sqlite3.connect(path)
        try:
            con.execute("CREATE TABLE source_checkpoints (source_key TEXT)")
        finally:
            con.close()
    else:
        path.write_bytes(b"not a SQLite database")
    before = path.read_bytes()

    result = _cli("checkpoints", "show", "--base-dir", str(tmp_path), "--json")

    assert result.returncode != 0
    assert result.stdout == ""
    assert str(path) in result.stderr
    assert "check the base directory" in result.stderr
    expected_error = "no such column" if malformed_table else "not a database"
    assert expected_error in result.stderr
    assert "Traceback" not in result.stderr
    assert path.read_bytes() == before


def test_checkpoints_show_reports_access_errors(tmp_path, monkeypatch, capsys):
    from cli import operator

    def fail(self, source_key=None):
        raise PermissionError("access denied")

    monkeypatch.setattr(operator.SourceCheckpointStore, "list_checkpoints", fail)

    assert operator.main(["checkpoints", "show", "--base-dir", str(tmp_path)]) == 1
    output = capsys.readouterr()
    assert output.out == ""
    assert "access denied" in output.err
    assert str(tmp_path / "_checkpoints" / "sources.db") in output.err
    assert "Traceback" not in output.err


def test_checkpoints_show_reports_real_lock_with_short_timeout(
    tmp_path, monkeypatch, capsys
):
    from cli import operator
    from tools.source_checkpoint import SourceCheckpointStore

    store = _checkpoint_fixture(tmp_path)
    monkeypatch.setattr(
        operator,
        "SourceCheckpointStore",
        lambda base_dir: SourceCheckpointStore(base_dir, busy_timeout_ms=50),
    )
    holder = sqlite3.connect(store.path)
    try:
        holder.execute("BEGIN EXCLUSIVE")
        assert (
            operator.main(
                ["checkpoints", "show", "--base-dir", str(tmp_path), "--json"]
            )
            == 1
        )
    finally:
        holder.close()
    output = capsys.readouterr()
    assert output.out == ""
    assert "database is locked" in output.err
    assert "retry after the writer finishes" in output.err
    assert "Traceback" not in output.err


def test_run_executes_a_pipeline_by_its_path(tmp_path):
    result = _cli(
        "run",
        "clipipelines/_source",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
    )

    assert result.returncode == 0, result.stderr
    assert (tmp_path / "fixture" / "raw.db").exists()
    assert (tmp_path / "_registry" / "runs.db").exists()


def test_run_passes_params_to_path_addressed_pipeline(tmp_path):
    result = _cli(
        "run",
        "clipipelines/_source",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-06-22",
        "--param",
        "source_file=/share/upstream/claims/claims_20260622_a.csv",
        "--param",
        "batch=claims-20260622-a",
    )

    assert result.returncode == 0, result.stderr
    assert "source_file=/share/upstream/claims/claims_20260622_a.csv" in result.stdout


def test_run_redrives_a_business_run_under_a_logical_run_id(tmp_path):
    from tools.medallion import medallion
    from tools.store import StoreRegistry

    assert (
        _cli(
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            "2026-05-29",
        ).returncode
        == 0
    )

    def downstream():
        return _cli(
            "run",
            "clipipelines/_downstream",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            "2026-05-29",
            "--logical-run-id",
            "REDRIVE-7",
        )

    assert downstream().returncode == 0, downstream().stderr
    # Re-drive the same business run a second time.
    assert downstream().returncode == 0

    pool = (
        medallion(StoreRegistry(tmp_path), "fixture")
        .gold.reader("pool")
        .read()
        .to_pandas()
    )
    # Replaced under the one logical run id, not accumulated into duplicates.
    assert set(pool["logical_run_id"]) == {"REDRIVE-7"}
    assert list(pool["case_ref"]) == ["c1", "c2"]


def test_run_downstream_succeeds_after_fresh_source_history(tmp_path):
    # With a current successful _source run on record, the freshness gate passes
    # and _downstream runs to completion.
    assert (
        _cli(
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            "2026-05-29",
        ).returncode
        == 0
    )

    downstream = _cli(
        "run",
        "clipipelines/_downstream",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
    )

    assert downstream.returncode == 0, downstream.stderr
    assert "FixturePool" in downstream.stdout


def test_orchestrate_runs_path_addressed_pipelines(tmp_path):
    # Scheduled pipelines are path-addressed and loaded at runtime; this pass
    # runs the source, then its freshness-gated downstream.
    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--once",
    )

    assert result.returncode == 0, result.stderr
    assert "fixture  _source  succeeded" in result.stdout
    assert "fixture  _downstream  succeeded" in result.stdout
    assert (tmp_path / "fixture" / "raw.db").exists()
    assert (tmp_path / "fixture" / "gold.db").exists()
    # The decisions are recorded in the orchestration store, keyed by leaf name.
    assert (tmp_path / "_orchestration" / "runs.db").exists()


def test_orchestrate_skips_a_pipeline_on_a_calendar_seeded_holiday(tmp_path):
    # A seeded holiday skips the source, so no raw artifact is created.
    calendar = tmp_path / "calendar.yml"
    calendar.write_text("holidays:\n  - 2026-05-29\n", encoding="utf-8")

    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--calendar",
        str(calendar),
        "--once",
    )

    assert result.returncode == 0, result.stderr
    assert "fixture  _source  skipped" in result.stdout
    assert not (tmp_path / "fixture" / "raw.db").exists()


def test_orchestrate_missing_calendar_file_reports_clear_error(tmp_path):
    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--calendar",
        str(tmp_path / "absent.yml"),
        "--once",
    )

    assert result.returncode != 0
    assert "no calendar file" in result.stderr
    assert "Traceback" not in result.stderr


def test_orchestrate_malformed_calendar_file_reports_clear_error(tmp_path):
    calendar = tmp_path / "calendar.yml"
    calendar.write_text("holidays: [not-a-date]\n", encoding="utf-8")

    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--calendar",
        str(calendar),
        "--once",
    )

    assert result.returncode != 0
    assert "holidays[0]" in result.stderr
    assert "Traceback" not in result.stderr


def _orchestrate_monthly(base_dir, run_date, calendar=None):
    """One orchestrate pass over the month-walk fixture app, in its own base dir.

    Each pass gets a fresh base directory so an earlier pass's run history can
    never be what satisfies a later one.
    """
    base_dir.mkdir(parents=True, exist_ok=True)
    extra = ("--calendar", str(calendar)) if calendar is not None else ()
    return _cli(
        "orchestrate",
        "--app",
        "clicalapp",
        "--base-dir",
        str(base_dir),
        "--run-date",
        run_date,
        *extra,
        "--once",
    )


def test_seeded_calendar_shifts_the_nth_working_day_of_month(tmp_path):
    # June 2026: the 1st is a Monday and so the month's first working day.
    calendar = tmp_path / "calendar.yml"
    calendar.write_text("holidays:\n  - 2026-06-01\n", encoding="utf-8")

    default = _orchestrate_monthly(tmp_path / "a", "2026-06-01")
    assert default.returncode == 0, default.stderr
    assert "monthly_nth  _source  succeeded" in default.stdout

    on_the_holiday = _orchestrate_monthly(tmp_path / "b", "2026-06-01", calendar)
    assert on_the_holiday.returncode == 0, on_the_holiday.stderr
    assert "monthly_nth  _source  skipped" in on_the_holiday.stdout
    assert not (tmp_path / "b" / "fixture" / "raw.db").exists()

    # The point of the third pass: with the 1st seeded as a holiday, Tuesday the
    # 2nd *is* the month's first working day. The month walk counts against the
    # seeded calendar, not merely the is_working_day gate.
    day_after = _orchestrate_monthly(tmp_path / "c", "2026-06-02", calendar)
    assert day_after.returncode == 0, day_after.stderr
    assert "monthly_nth  _source  succeeded" in day_after.stdout


def test_dry_run_previews_without_writing_artifacts(tmp_path):
    result = _cli(
        "run",
        "clipipelines/_source",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--dry-run",
    )

    assert result.returncode == 0, result.stderr
    # Dry run must not land any store or registry.
    assert not (tmp_path / "fixture" / "raw.db").exists()
    assert not (tmp_path / "_registry" / "runs.db").exists()
    assert "dry run" in result.stdout.lower()
    assert "rows" in result.stdout


def test_dry_run_passes_params_to_the_previewed_pipeline(tmp_path):
    # A preview must see the same run parameters a real run does, or a pipeline
    # that reads context.params fails only under --dry-run.
    result = _cli(
        "run",
        "clipipelines/_source",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-06-22",
        "--param",
        "source_file=/share/upstream/claims/claims_20260622_a.csv",
        "--dry-run",
    )

    assert result.returncode == 0, result.stderr
    assert "source_file=/share/upstream/claims/claims_20260622_a.csv" in result.stdout
    assert not (tmp_path / "fixture" / "raw.db").exists()


def test_orchestrate_plan_previews_the_pass_without_running_it(tmp_path):
    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--plan",
    )

    assert result.returncode == 0, result.stderr
    lines = result.stdout.splitlines()
    assert lines[0].split()[:4] == ["2026-05-29", "fixture", "_source", "ready"]
    assert lines[0].endswith("schedule daily is due")
    assert lines[1].split()[:4] == ["2026-05-29", "fixture", "_downstream", "ready"]
    # Nothing ran and no decision was recorded.
    assert not (tmp_path / "fixture").exists()
    assert not (tmp_path / "_orchestration").exists()


def test_orchestrate_plan_reports_a_calendar_seeded_holiday_as_skipped(tmp_path):
    calendar = tmp_path / "calendar.yml"
    calendar.write_text("holidays:\n  - 2026-05-29\n", encoding="utf-8")

    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
        "--calendar",
        str(calendar),
        "--plan",
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines()[0].split()[:4] == [
        "2026-05-29",
        "fixture",
        "_source",
        "skipped",
    ]


def test_orchestrate_plan_is_exclusive_with_the_run_modes(tmp_path):
    result = _cli(
        "orchestrate",
        "--app",
        "cliapp",
        "--base-dir",
        str(tmp_path),
        "--plan",
        "--once",
    )

    assert result.returncode != 0
    assert "not allowed with argument" in result.stderr


def test_orchestrate_runs_a_once_only_pipeline_again_only_when_forced(tmp_path):
    # Every day a working day, so the default run date (today) is always due.
    calendar = tmp_path / "calendar.yml"
    calendar.write_text("weekend: []\n", encoding="utf-8")

    def orchestrate(*extra):
        return _cli(
            "orchestrate",
            "--app",
            "clionceapp",
            "--base-dir",
            str(tmp_path),
            "--calendar",
            str(calendar),
            *extra,
        )

    first = orchestrate("--once")
    second = orchestrate("--once")
    plan = orchestrate("--plan")
    forced = orchestrate("--once", "--force")

    assert first.returncode == 0, first.stderr
    assert "fixture  _source  succeeded" in first.stdout
    assert "fixture  _source  skipped  already succeeded on" in second.stdout
    assert "allow_multiple_runs is off" in second.stdout
    assert plan.stdout.split()[3] == "already-satisfied"
    assert forced.returncode == 0, forced.stderr
    assert "fixture  _source  succeeded" in forced.stdout


def test_orchestrate_unknown_app_reports_clear_error(tmp_path):
    result = _cli(
        "orchestrate",
        "--app",
        "no_such_app_module",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
    )

    assert result.returncode != 0
    assert "no_such_app_module" in result.stderr
    assert "Traceback" not in result.stderr


def test_run_unknown_pipeline_reports_clear_error(tmp_path):
    result = _cli("run", "clipipelines/nope", "--base-dir", str(tmp_path))

    assert result.returncode != 0
    assert "no pipeline at 'clipipelines/nope'" in result.stderr
    assert "Traceback" not in result.stderr


def test_runs_lists_recent_runs_from_the_registry(tmp_path):
    assert (
        _cli(
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            "2026-05-29",
        ).returncode
        == 0
    )

    result = _cli("runs", "--base-dir", str(tmp_path))

    assert result.returncode == 0, result.stderr
    assert "_source" in result.stdout
    assert "ok" in result.stdout


def _run_fixture_source(tmp_path, run_date="2026-05-29"):
    result = _cli(
        "run",
        "clipipelines/_source",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        run_date,
    )
    assert result.returncode == 0, result.stderr
    return result


def test_runs_shows_what_a_given_run_wrote(tmp_path):
    # The lineage question in the run direction, from the CLI: the run id an
    # operator reads off a run line, back to the table(s) that run landed.
    _run_fixture_source(tmp_path)
    listing = _cli("runs", "--base-dir", str(tmp_path))
    run_id = listing.stdout.split("[run ")[1].split("]")[0]

    result = _cli("runs", "--base-dir", str(tmp_path), "--run", run_id)

    assert result.returncode == 0, result.stderr
    assert "raw.db -> cases" in result.stdout
    assert run_id in result.stdout


def test_runs_shows_which_run_last_wrote_a_table(tmp_path):
    # The reverse direction: a table name back to the run behind it, with the
    # later of two runs winning.
    _run_fixture_source(tmp_path, run_date="2026-05-29")
    _run_fixture_source(tmp_path, run_date="2026-05-30")
    listing = _cli("runs", "--base-dir", str(tmp_path))
    latest_run_id = listing.stdout.strip().splitlines()[-1].split("[run ")[1].strip("]")

    result = _cli("runs", "--base-dir", str(tmp_path), "--table", "cases")

    assert result.returncode == 0, result.stderr
    assert latest_run_id in result.stdout
    assert "raw.db -> cases" in result.stdout


def test_runs_reports_a_table_nothing_has_written(tmp_path):
    _run_fixture_source(tmp_path)

    result = _cli("runs", "--base-dir", str(tmp_path), "--table", "no_such_table")

    assert result.returncode == 0, result.stderr
    assert "no committed write" in result.stdout


def test_status_shows_latest_run_per_pipeline(tmp_path):
    assert (
        _cli(
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            "2026-05-29",
        ).returncode
        == 0
    )

    result = _cli("status", "--base-dir", str(tmp_path), "--pipeline", "_source")

    assert result.returncode == 0, result.stderr
    assert "_source" in result.stdout
    assert "ok" in result.stdout


def test_status_of_one_pipeline_shows_only_its_latest_run(tmp_path):
    for run_date in ("2026-05-28", "2026-05-29"):
        _cli(
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            run_date,
        )
    runs = _cli("runs", "--base-dir", str(tmp_path), "--pipeline", "_source")
    first, last = runs.stdout.splitlines()
    assert first != last

    one = _cli("status", "--base-dir", str(tmp_path), "--pipeline", "_source")
    never_ran = _cli("status", "--base-dir", str(tmp_path), "--pipeline", "nope")

    assert one.stdout.splitlines() == [last]
    assert never_ran.returncode == 0, never_ran.stderr
    assert "no matching runs" in never_ran.stdout


def test_log_summarizes_a_run_log_file(tmp_path):
    assert (
        _cli(
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(tmp_path),
            "--run-date",
            "2026-05-29",
        ).returncode
        == 0
    )

    result = _cli("log", "_source", "--base-dir", str(tmp_path))

    assert result.returncode == 0, result.stderr
    assert "_source" in result.stdout
    assert "ok" in result.stdout
    assert "step records" in result.stdout


def test_format_record_includes_zero_row_metrics():
    from cli.operator import _format_record

    line = _format_record(
        {
            "step": "write",
            "status": "ok",
            "rows_in": None,
            "rows_out": 0,
            "rows_quarantined": 0,
            "rows_excluded": 0,
            "duration": None,
            "errors": [],
            "warn_hits": [],
        }
    )

    assert "rows_in=" not in line
    assert "rows_out=0" in line
    assert "rows_quarantined=0" in line
    assert "rows_excluded=0" in line


def test_status_without_a_registry_reports_clear_error(tmp_path):
    result = _cli("status", "--base-dir", str(tmp_path))

    assert result.returncode != 0
    assert "no run registry" in result.stderr
    assert "Traceback" not in result.stderr


def test_log_without_a_log_file_reports_clear_error(tmp_path):
    result = _cli("log", "_source", "--base-dir", str(tmp_path))

    assert result.returncode != 0
    assert "no run log" in result.stderr
    assert "Traceback" not in result.stderr


def test_run_stale_upstream_reports_clear_error(tmp_path):
    # A stale upstream produces a clean freshness error.
    log = tmp_path / "_runs" / "_source.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    log.write_text(
        json.dumps(
            {
                "timestamp": "2026-05-20T00:00:00+00:00",
                "pipeline_run_id": "old",
                "pipeline": "_source",
                "step": "run",
                "status": "ok",
                "errors": [],
                "warn_hits": [],
            }
        )
        + "\n",
        encoding="utf-8",
    )

    result = _cli(
        "run",
        "clipipelines/_downstream",
        "--base-dir",
        str(tmp_path),
        "--run-date",
        "2026-05-29",
    )

    assert result.returncode != 0
    assert "upstream _source is stale" in result.stderr
    assert "Traceback" not in result.stderr


def test_skip_freshness_is_generic_and_params_keep_their_pipeline_meaning(
    tmp_path, monkeypatch
):
    import cli.operator as operator

    loaded = SimpleNamespace(
        name="_downstream", run=lambda context: None, upstreams=("fresh",)
    )
    captured = []
    monkeypatch.setattr(operator, "load_pipeline", lambda path: loaded)
    monkeypatch.setattr(
        operator,
        "run_pipeline",
        lambda *args, **kwargs: captured.append(kwargs),
    )

    args = SimpleNamespace(
        pipeline="clipipelines/_downstream",
        base_dir=str(tmp_path),
        env=None,
        dry_run=False,
        params=[("publish_only", "true")],
        skip_freshness=False,
        run_date=None,
        logical_run_id=None,
        freshness_days=0,
    )
    assert operator._run(args) == 0
    assert captured[-1]["upstreams"] == ("fresh",)
    assert captured[-1]["params"] == {"publish_only": "true"}

    args.skip_freshness = True
    assert operator._run(args) == 0
    assert captured[-1]["upstreams"] == ()
    assert captured[-1]["params"] == {"publish_only": "true"}


def test_run_validation_failure_reports_clear_error(tmp_path, monkeypatch, capsys):
    # A pipeline whose run(context) fails a data check raises ValidationError; the
    # operator should present the message and a non-zero exit, not a traceback.
    from types import SimpleNamespace

    from cli import operator
    from framework.core import ValidationError

    def boom(_context):
        raise ValidationError("row count 0 below required minimum 1")

    # Stand in for the resolved pipelines/<name>/pipeline.py, addressed by path.
    monkeypatch.setattr(
        operator,
        "load_pipeline",
        lambda path: SimpleNamespace(name="boom", run=boom, upstreams=()),
    )

    code = operator.main(["run", "pipelines/boom", "--base-dir", str(tmp_path)])

    assert code == 1
    assert "below required minimum" in capsys.readouterr().err


def test_reviewer_publish_only_malformed_gold_is_a_clean_cli_failure(
    tmp_path, monkeypatch, capsys
):
    import pandas as pd

    from cli import operator
    from framework.core import Dataset
    from framework.io import Refresh
    from pipelines.reviewer_activity.pipeline import run
    from tools.medallion import medallion
    from tools.store import StoreRegistry

    medallion(StoreRegistry(tmp_path), "reviewer_activity").gold.writer(
        "reviewer_activity_daily", Refresh()
    ).write(
        Dataset.from_pandas(
            pd.DataFrame(
                [
                    {
                        "reviewer_account": "a.khan",
                        "reportable_date": "2026-08-01",
                        "case_type": "claims",
                        "count": "not-an-int",
                        "as_of_utc": "2026-08-01T00:00:00+00:00",
                    }
                ]
            )
        )
    )
    monkeypatch.setattr(
        operator,
        "load_pipeline",
        lambda path: SimpleNamespace(name="reviewer_activity", run=run, upstreams=()),
    )

    code = operator.main(
        [
            "run",
            "pipelines/reviewer_activity",
            "--base-dir",
            str(tmp_path),
            "--skip-freshness",
            "--param",
            "publish_only=true",
        ]
    )

    error = capsys.readouterr().err
    assert code == 1
    assert "not parseable as int" in error and "not-an-int" in error
    assert "Traceback" not in error


def test_run_resolves_base_dir_from_env(tmp_path):
    # Without --base-dir, the environment supplies the configured root.
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(FIXTURES), os.environ.get("PYTHONPATH", "")]
        ),
        "PIPELINE_DATA_DIR_DEV": str(tmp_path),
    }
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "cli",
            "run",
            "clipipelines/_source",
            "--env",
            "dev",
            "--run-date",
            "2026-05-29",
        ],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
    )

    assert result.returncode == 0, result.stderr
    assert (tmp_path / "_registry" / "runs.db").exists()


def test_explicit_base_dir_overrides_env(tmp_path):
    # An explicit --base-dir wins even when --env is also given.
    explicit = tmp_path / "explicit"
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(FIXTURES), os.environ.get("PYTHONPATH", "")]
        ),
        "PIPELINE_DATA_DIR_DEV": str(tmp_path / "from_env"),
    }
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "cli",
            "run",
            "clipipelines/_source",
            "--base-dir",
            str(explicit),
            "--env",
            "dev",
            "--run-date",
            "2026-05-29",
        ],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
    )

    assert result.returncode == 0, result.stderr
    assert (explicit / "_registry" / "runs.db").exists()
    assert not (tmp_path / "from_env").exists()


def test_run_uses_prod_environment_override_without_traceback(tmp_path):
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(FIXTURES), os.environ.get("PYTHONPATH", "")]
        ),
        "PIPELINE_DATA_DIR_PROD": str(tmp_path / "prod"),
    }
    result = subprocess.run(
        [sys.executable, "-m", "cli", "run", "clipipelines/_source", "--env", "prod"],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
    )

    assert result.returncode == 0, result.stderr
    assert (tmp_path / "prod" / "_runs" / "_source.log").exists()


def test_run_reports_unknown_env_without_traceback(monkeypatch, capsys):
    from types import SimpleNamespace

    from cli import operator

    monkeypatch.setattr(
        operator,
        "load_pipeline",
        lambda path: SimpleNamespace(
            name=path, run=lambda _context: None, upstreams=()
        ),
    )

    assert operator.main(["run", "pipelines/fixture", "--env", "staging"]) == 1
    stderr = capsys.readouterr().err
    assert "unknown environment 'staging'" in stderr
    assert "Traceback" not in stderr


def test_status_and_log_resolve_base_dir_from_env(tmp_path):
    # Populate a registry under the env-resolved root, then query it via --env.
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            [str(FIXTURES), os.environ.get("PYTHONPATH", "")]
        ),
        "PIPELINE_DATA_DIR_DEV": str(tmp_path),
    }

    def cli_env(*args):
        return subprocess.run(
            [sys.executable, "-m", "cli", *args],
            capture_output=True,
            text=True,
            cwd=ROOT,
            env=env,
        )

    assert (
        cli_env(
            "run", "clipipelines/_source", "--env", "dev", "--run-date", "2026-05-29"
        ).returncode
        == 0
    )
    status = cli_env("status", "--env", "dev")
    assert status.returncode == 0, status.stderr
    assert "_source" in status.stdout
    # log takes a trailing `subject` positional; base_dir comes from --env.
    log = cli_env("log", "_source", "--env", "dev")
    assert log.returncode == 0, log.stderr
    assert "_source" in log.stdout


def test_every_usage_example_in_the_module_docstring_parses():
    # Keep CLI examples in the module docstring executable.
    import re
    import shlex

    import cli.operator as operator

    examples = re.findall(r"^    python -m cli (.+)$", operator.__doc__, re.MULTILINE)
    assert len(examples) == 8, examples
    parser = operator.build_parser()
    for example in examples:
        args = shlex.split(example.replace("<", "_").replace(">", "_"))
        parsed = parser.parse_args(args)  # SystemExit here means a stale example
        assert parsed.command == args[0]


# --- migrate ---------------------------------------------------------------
#
# Migration fixtures are isolated under a temporary root.

CREATE_CASES = "CREATE TABLE cases (case_id TEXT PRIMARY KEY);\n"
CREATE_EVENTS = "CREATE TABLE events (event_id TEXT PRIMARY KEY);\n"


def _migration(root, subject, database, name, sql):
    """Write one migration file into a throwaway migrations tree."""
    directory = root / subject / database
    directory.mkdir(parents=True, exist_ok=True)
    (directory / name).write_text(sql, encoding="utf-8")
    return directory / name


def _tables(db_path):
    import sqlite3

    con = sqlite3.connect(db_path)
    try:
        return {
            row[0]
            for row in con.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
    finally:
        con.close()


def test_migrate_applies_every_database_the_tree_names(tmp_path):
    # The tree is the registry of which databases exist: two subjects, three
    # databases between them, all brought up to date in one command.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "silver", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "activity", "gold", "0001_create_events.sql", CREATE_EVENTS)
    base = tmp_path / "data"

    result = _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    assert result.returncode == 0, result.stderr
    assert "cases" in _tables(base / "cases" / "raw.db")
    assert "cases" in _tables(base / "cases" / "silver.db")
    assert "events" in _tables(base / "activity" / "gold.db")
    # One block per database: a header naming it and its file, its status, then
    # one line per outstanding file with what became of it.
    lines = result.stdout.splitlines()
    (header,) = [
        i
        for i, line in enumerate(lines)
        if line.startswith("cases/raw ") and line.endswith(str(Path("cases/raw.db")))
    ]
    assert lines[header + 1 : header + 3] == [
        "  1 pending",
        "    0001_create_cases.sql  applied",
    ]
    assert "migrated 3 database(s): 3 applied, 0 up to date, 0 failed" in result.stdout


def test_migrate_reports_each_outstanding_file_and_nothing_already_applied(tmp_path):
    # The block lists what still needs doing, in order, with what became of it;
    # a file the ledger already holds is not named again on a later run.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"
    _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))
    _migration(tree, "cases", "raw", "0002_create_events.sql", CREATE_EVENTS)
    add_index = "CREATE INDEX ix ON events (event_id);\n"
    _migration(tree, "cases", "raw", "0003_add_index.sql", add_index)

    result = _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    assert result.returncode == 0, result.stderr
    assert (
        "  2 pending\n"
        "    0002_create_events.sql  applied\n"
        "    0003_add_index.sql      applied\n"
    ) in result.stdout
    assert "0001_create_cases.sql" not in result.stdout


def test_migrate_reports_a_database_that_is_already_current(tmp_path):
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"
    _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    result = _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    assert result.returncode == 0, result.stderr
    assert "up to date" in result.stdout
    assert "migrated 1 database(s): 0 applied, 1 up to date, 0 failed" in result.stdout


def test_migrate_check_exits_non_zero_and_writes_nothing_when_pending(tmp_path):
    # The CI gate: it must report the outstanding file by name and leave the
    # database untouched — not even created.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"

    result = _cli(
        "migrate", "--base-dir", str(base), "--migrations-root", str(tree), "--check"
    )

    assert result.returncode == 1
    assert "  1 pending\n    0001_create_cases.sql\n" in result.stdout
    assert "checked 1 database(s): 1 pending, 0 up to date, 0 failed" in result.stdout
    assert not (base / "cases" / "raw.db").exists()


def test_migrate_check_exits_zero_when_everything_is_applied(tmp_path):
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"
    _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    result = _cli(
        "migrate", "--base-dir", str(base), "--migrations-root", str(tree), "--check"
    )

    assert result.returncode == 0, result.stderr
    assert "up to date" in result.stdout


def test_migrate_resolves_base_dir_from_the_dev_environment(tmp_path):
    # No --base-dir and no --env: the same default the run command takes.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "from_env"
    env = {
        **os.environ,
        "PIPELINE_DATA_DIR_DEV": str(base),
    }
    result = subprocess.run(
        [sys.executable, "-m", "cli", "migrate", "--migrations-root", str(tree)],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
    )

    assert result.returncode == 0, result.stderr
    assert "cases" in _tables(base / "cases" / "raw.db")


def test_migrate_explicit_base_dir_overrides_the_environment(tmp_path):
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    explicit = tmp_path / "explicit"
    env = {**os.environ, "PIPELINE_DATA_DIR_DEV": str(tmp_path / "from_env")}
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "cli",
            "migrate",
            "--base-dir",
            str(explicit),
            "--env",
            "dev",
            "--migrations-root",
            str(tree),
        ],
        capture_output=True,
        text=True,
        cwd=ROOT,
        env=env,
    )

    assert result.returncode == 0, result.stderr
    assert (explicit / "cases" / "raw.db").exists()
    assert not (tmp_path / "from_env").exists()


def test_migrate_isolates_one_broken_subject_from_the_rest(tmp_path):
    # Each database is independent, with its own ledger, so a bad set in one
    # must not decide whether the others get migrated — but the command still
    # exits non-zero. The failure sits in its database's block on stdout with
    # the rest of the report, not on a separate stream that would reorder it.
    tree = tmp_path / "migrations"
    _migration(tree, "broken", "raw", "0001_ok.sql", "CREATE TABLE ok (x INT);\n")
    _migration(tree, "broken", "raw", "0002_bad.sql", "CRATE TABLE oops (x INT);\n")
    _migration(tree, "broken", "raw", "0003_after.sql", "CREATE TABLE later (x INT);\n")
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"

    result = _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    assert result.returncode == 1
    assert (
        "  3 pending\n"
        "    0001_ok.sql     applied\n"
        '    0002_bad.sql    FAILED: near "CRATE": syntax error\n'
        "    0003_after.sql  not attempted\n"
    ) in result.stdout
    assert result.stderr == ""
    assert _tables(base / "broken" / "raw.db") >= {"ok"}
    assert "later" not in _tables(base / "broken" / "raw.db")
    assert "cases" in _tables(base / "cases" / "raw.db")
    assert "migrated 2 database(s): 1 applied, 0 up to date, 1 failed" in result.stdout


def test_migrate_reports_an_untrustworthy_set_as_the_database_status(tmp_path):
    # A migration edited after it was applied is not a per-file outcome — the
    # set as a whole cannot be applied — so it is the database's status line.
    tree = tmp_path / "migrations"
    path = _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"
    _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))
    path.write_text("CREATE TABLE cases (case_id TEXT);\n", encoding="utf-8")

    result = _cli(
        "migrate", "--base-dir", str(base), "--migrations-root", str(tree), "--check"
    )

    assert result.returncode == 1
    assert "\n  FAILED: Migration was edited after it was applied" in result.stdout
    assert "checked 1 database(s): 0 pending, 0 up to date, 1 failed" in result.stdout


def test_migrate_reports_an_empty_tree_without_failing(tmp_path):
    # An absent migrations root is a successful no-op.
    result = _cli(
        "migrate",
        "--base-dir",
        str(tmp_path / "data"),
        "--migrations-root",
        str(tmp_path / "absent"),
    )

    assert result.returncode == 0, result.stderr
    assert "no migrations under" in result.stdout


def test_migrate_database_narrows_the_walk_to_the_named_target(tmp_path):
    # --database names one <subject>/<database> the tree carries; only that one
    # is migrated and the summary counts only it.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "silver", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "activity", "gold", "0001_create_events.sql", CREATE_EVENTS)
    base = tmp_path / "data"

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--database",
        "cases/silver",
    )

    assert result.returncode == 0, result.stderr
    assert "cases" in _tables(base / "cases" / "silver.db")
    assert not (base / "cases" / "raw.db").exists()
    assert not (base / "activity" / "gold.db").exists()
    assert "cases/silver" in result.stdout
    assert "cases/raw" not in result.stdout
    assert "migrated 1 database(s): 1 applied, 0 up to date, 0 failed" in result.stdout


def test_migrate_database_repeats_and_keeps_tree_order(tmp_path):
    # Several --database flags select several targets; they are walked in the
    # tree's order, not the order they were named in.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "silver", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "activity", "gold", "0001_create_events.sql", CREATE_EVENTS)
    base = tmp_path / "data"

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--database",
        "cases/raw",
        "--database",
        "activity/gold",
    )

    assert result.returncode == 0, result.stderr
    assert "cases" in _tables(base / "cases" / "raw.db")
    assert "events" in _tables(base / "activity" / "gold.db")
    assert not (base / "cases" / "silver.db").exists()
    assert result.stdout.index("activity/gold") < result.stdout.index("cases/raw")
    assert "migrated 2 database(s): 2 applied, 0 up to date, 0 failed" in result.stdout


def test_migrate_database_check_reports_only_the_named_target(tmp_path):
    # --check composes with --database: the gate judges the named database and
    # says nothing about the rest.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "silver", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"
    _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--database",
        "cases/silver",
    )

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--check",
        "--database",
        "cases/silver",
    )

    assert result.returncode == 0, result.stderr
    assert "cases/raw" not in result.stdout
    assert "checked 1 database(s): 0 pending, 1 up to date, 0 failed" in result.stdout


def test_migrate_database_rejects_a_name_the_tree_does_not_carry(tmp_path):
    # The tree is still the registry: a database without a directory in it is
    # not under migration control, so naming one is an error that migrates
    # nothing — including the names beside it that *are* known.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--database",
        "cases/raw",
        "--database",
        "cases/sliver",
    )

    assert result.returncode == 1
    assert "unknown database(s) cases/sliver" in result.stderr
    assert "known: cases/raw" in result.stderr
    assert not (base / "cases" / "raw.db").exists()
    assert "migrated" not in result.stdout


def test_migrate_subject_selects_every_database_under_it(tmp_path):
    # --subject names a subject; every database the tree carries under it is
    # migrated and nothing under any other subject is touched.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "silver", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "gold", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "activity", "gold", "0001_create_events.sql", CREATE_EVENTS)
    base = tmp_path / "data"

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--subject",
        "cases",
    )

    assert result.returncode == 0, result.stderr
    for database in ("raw", "silver", "gold"):
        assert "cases" in _tables(base / "cases" / f"{database}.db")
    assert not (base / "activity" / "gold.db").exists()
    assert "activity/gold" not in result.stdout
    assert "migrated 3 database(s): 3 applied, 0 up to date, 0 failed" in result.stdout


def test_migrate_subject_and_database_combine_as_a_union(tmp_path):
    # A subject plus a database under another subject selects both, walked in
    # tree order; a database already covered by its subject is not counted twice.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "cases", "silver", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "activity", "gold", "0001_create_events.sql", CREATE_EVENTS)
    _migration(tree, "reference", "lookups", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--subject",
        "cases",
        "--database",
        "activity/gold",
        "--database",
        "cases/raw",
    )

    assert result.returncode == 0, result.stderr
    assert "cases" in _tables(base / "cases" / "raw.db")
    assert "cases" in _tables(base / "cases" / "silver.db")
    assert "events" in _tables(base / "activity" / "gold.db")
    assert not (base / "reference" / "lookups.db").exists()
    assert result.stdout.index("activity/gold") < result.stdout.index("cases/raw")
    assert "migrated 3 database(s): 3 applied, 0 up to date, 0 failed" in result.stdout


def test_migrate_subject_rejects_a_name_the_tree_does_not_carry(tmp_path):
    # As with --database: an unknown subject is an error naming the known
    # ones, and nothing is migrated — not even the valid selection beside it.
    tree = tmp_path / "migrations"
    _migration(tree, "cases", "raw", "0001_create_cases.sql", CREATE_CASES)
    _migration(tree, "activity", "gold", "0001_create_events.sql", CREATE_EVENTS)
    base = tmp_path / "data"

    result = _cli(
        "migrate",
        "--base-dir",
        str(base),
        "--migrations-root",
        str(tree),
        "--subject",
        "cases",
        "--subject",
        "caes",
    )

    assert result.returncode == 1
    assert "unknown subject(s) caes" in result.stderr
    assert "known: activity, cases" in result.stderr
    assert not (base / "cases" / "raw.db").exists()
    assert "migrated" not in result.stdout


def test_migrate_does_not_judge_what_a_database_is_called(tmp_path):
    # The tree names a subject and a database within it. raw/silver/gold is the
    # tools.medallion profile's reading of those names, not the migrate
    # command's, so a subject whose databases are named otherwise migrates the
    # same way.
    tree = tmp_path / "migrations"
    _migration(tree, "reference", "lookups", "0001_create_cases.sql", CREATE_CASES)
    base = tmp_path / "data"

    result = _cli("migrate", "--base-dir", str(base), "--migrations-root", str(tree))

    assert result.returncode == 0, result.stderr
    assert "cases" in _tables(base / "reference" / "lookups.db")
