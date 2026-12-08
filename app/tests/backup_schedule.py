"""The automatic backup: when it runs, what it keeps, and what it cleans up."""

import json
import os
import subprocess
import time
from datetime import datetime, timedelta, timezone

import pytest
from flask import Flask

from extensions import db
# Imported for its side effect as well as its use: the audit table has to be in
# the metadata before the fixture creates it, because the history the panel
# shows is read back out of it.
from model.audit_log import AuditLog
from model.backup_schedule import ROW_ID, BackupSchedule
from services import backup_jobs, backup_schedule

# SQLite autoincrements an INTEGER primary key and not a BIGINT one, so an
# audit row inserted here would fail a NOT NULL constraint that Postgres fills
# from a sequence. The variant applies to SQLite only, which leaves the real
# column as it is and lets these tests write history the way the server does.
AuditLog.__table__.c.id.type = db.BigInteger().with_variant(db.Integer(), "sqlite")


@pytest.fixture
def app(monkeypatch, tmp_path):
    app = Flask(__name__)
    app.config.update(
        SQLALCHEMY_DATABASE_URI="sqlite://",
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        TESTING=True,
        SECRET_KEY="test-secret",
    )
    db.init_app(app)

    # Archives go to a temp directory, never the real backups/ folder.
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path))
    monkeypatch.setenv("SUPABASE_DATABASE_URL",
                       "postgresql+psycopg2://u:p@db.example.com:5432/postgres")
    # These seed the schedule row the first time it is read, so a test that
    # does not set one must not inherit the developer's.
    for name in ("BACKUP_SCHEDULE_ENABLED", "BACKUP_SCHEDULE_AT", "BACKUP_KEEP"):
        monkeypatch.delenv(name, raising=False)
    # A real dump is minutes long; the tests poll a fake one.
    monkeypatch.setattr(backup_schedule, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(backup_jobs, "require_tool", lambda name: f"/usr/bin/{name}")
    backup_jobs._jobs.clear()

    # The schedule lives in a row now, so the timer needs a database to read.
    with app.app_context():
        db.session.execute(db.text("ATTACH DATABASE ':memory:' AS public"))
        db.metadata.create_all(db.engine)

    yield app

    backup_schedule.stop_scheduler()
    with app.app_context():
        db.session.remove()
        db.drop_all()
    backup_jobs._jobs.clear()


def save(app, **changes):
    """Writes a schedule row, the way PUT /api/backups/schedule would."""

    values = {
        "enabled": True, "frequency": "daily", "day_of_week": None,
        "at_time": "02:30", "time_zone": "Asia/Manila", "keep": 14,
    }
    values.update(changes)
    with app.app_context():
        row = db.session.get(BackupSchedule, ROW_ID)
        if row is None:
            row = BackupSchedule(id=ROW_ID)
            db.session.add(row)
        for field, value in values.items():
            setattr(row, field, value)
        db.session.commit()
        return row.to_dict()


@pytest.fixture
def recorded(monkeypatch):
    """Captures the audit rows an automatic run writes.

    Both modules, in one list: the row describing the night is written here,
    and the rows naming what retention removed are written from inside the job,
    where the archive is actually deleted.
    """

    rows = []
    for module in (backup_schedule, backup_jobs):
        monkeypatch.setattr(
            module, "log_audit",
            lambda *arguments, **keywords: rows.append(arguments),
        )
    return rows


class FakeProcess:
    """One pg_dump, as Popen hands it back.

    ``before_exit`` runs while the tool is still working, which is how a test
    sees what the directory looks like mid-dump.
    """

    def __init__(self, returncode=0, stderr="", before_exit=None):
        self.returncode = None
        self._code = returncode
        self._stderr = stderr
        self._before_exit = before_exit

    def communicate(self, timeout=None):
        if self._before_exit:
            self._before_exit()
        self.returncode = self._code
        return "", self._stderr

    def terminate(self):
        self.returncode = -15

    kill = terminate


def fake_dump(monkeypatch, returncode=0, stderr="", before_return=None):
    """Stands in for pg_dump, writing the file the real tool would write."""

    captured = {}

    def popen(command, env=None, **keywords):
        captured["command"] = command
        target = command[command.index("--file") + 1]
        with open(target, "wb") as handle:
            handle.write(b"PGDMP-fake")
        return FakeProcess(
            returncode=returncode,
            stderr=stderr,
            before_exit=(lambda: before_return(captured)) if before_return else None,
        )

    monkeypatch.setattr(subprocess, "Popen", popen)
    return captured


def waited_for(read, seconds):
    """Reads ``read`` until it answers something truthy, or gives up.

    The timer runs on its own thread, so a test cannot look once and conclude
    anything; this returns whatever the last read saw, so the caller asserts on
    the value rather than on the wait.
    """

    deadline = time.time() + seconds
    while True:
        value = read()
        if value or time.time() >= deadline:
            return value
        time.sleep(0.02)


# Long enough that a loaded machine does not fail a passing test, and free on
# one: waited_for returns the moment the archive appears.
TIMER_PATIENCE_SECONDS = 15


def store_archive(directory, name, created_at):
    (directory / f"{name}.dump").write_bytes(b"PGDMP")
    (directory / f"{name}.json").write_text(json.dumps({
        "createdAt": created_at,
        "createdBy": "admin01",
        "scope": "public schema",
        "status": "ready",
    }), encoding="utf-8")


# ==========================================
# SETTINGS
# ==========================================

def test_no_timer_without_an_application_to_read_the_schedule_with(app):
    assert backup_schedule.start_scheduler(None) is None


def test_switching_it_on_starts_one_timer_however_often_it_is_asked(app):
    """The module is imported once per process, but the dev reloader has two."""

    save(app)

    first = backup_schedule.start_scheduler(app)
    second = backup_schedule.start_scheduler(app)

    assert first is not None
    assert second is first


# ==========================================
# THE SEEDED SCHEDULE
# ==========================================

@pytest.mark.parametrize("value, expected", (
    ("00:00", "08:00"),
    ("16:00", "00:00"),
    ("20:15", "04:15"),
    # Unreadable settings fall back rather than stopping the backups.
    ("half past two", "02:30"),
    ("25:00", "02:30"),
    ("18:75", "02:30"),
    ("18", "02:30"),
))
def test_the_seeded_time_falls_back_rather_than_failing(app, monkeypatch, value, expected):
    monkeypatch.setenv("BACKUP_SCHEDULE_AT", value)

    with app.app_context():
        assert backup_schedule.read_schedule()["time"] == expected


@pytest.mark.parametrize("value, expected", (
    (None, 14),
    ("7", 7),
    ("1", 1),
    # Keeping nothing would delete the archive the run just took.
    ("0", 1),
    ("-3", 1),
    ("lots", 14),
))
def test_the_seeded_retention_comes_from_the_environment(app, monkeypatch, value, expected):
    if value is not None:
        monkeypatch.setenv("BACKUP_KEEP", value)

    with app.app_context():
        assert backup_schedule.read_schedule()["keep"] == expected


def test_a_deployment_that_already_runs_nightly_keeps_doing_so(app, monkeypatch):
    monkeypatch.setenv("BACKUP_SCHEDULE_ENABLED", "true")

    with app.app_context():
        assert backup_schedule.read_schedule()["enabled"] is True


# ==========================================
# WHEN THE NEXT RUN IS DUE
# ==========================================

def test_the_time_of_day_is_local_not_utc(app):
    """02:30 means 02:30 on a Manila clock, which is 18:30 the day before UTC."""

    due = backup_schedule.next_run_after(
        datetime(2026, 10, 12, 9, 0, tzinfo=timezone.utc),
        {"frequency": "daily", "day": None, "time": "02:30"},
    )

    assert due == datetime(2026, 10, 12, 18, 30, tzinfo=timezone.utc)


@pytest.mark.parametrize("day, expected_local_date", (
    # 2026-10-12 is a Monday in Manila; the API counts Sunday as 0.
    (1, 19),   # Monday: today has passed, so next week
    (2, 13),   # Tuesday
    (6, 17),   # Saturday
    (0, 18),   # Sunday
))
def test_a_weekly_schedule_runs_on_the_day_it_names(app, day, expected_local_date):
    # 10:00 UTC on the 12th is 18:00 Manila, after a 02:30 run time.
    due = backup_schedule.next_run_after(
        datetime(2026, 10, 12, 10, 0, tzinfo=timezone.utc),
        {"frequency": "weekly", "day": day, "time": "02:30"},
    )

    local = due.astimezone(backup_schedule.schedule_zone())
    assert (local.day, local.hour, local.minute) == (expected_local_date, 2, 30)


# ==========================================
# CLAIMING A RUN
# ==========================================

def _age_the_claim(tmp_path, hours=1):
    marker = next(tmp_path.glob(".claimed-*"))
    old = time.time() - hours * 3600
    os.utime(marker, (old, old))


def test_a_claim_with_no_archive_behind_it_is_taken_over(app, tmp_path):
    """The owner was killed mid-dump, or its dump failed: the night is not
    taken, and a restart that finds the marker must not skip it for ever."""

    due = datetime(2026, 10, 12, 18, 30, tzinfo=timezone.utc)
    assert backup_schedule.claim(due) is True
    _age_the_claim(tmp_path)

    assert backup_schedule.claim(due) is True
    # And it is a claim again, so a third caller is still turned away.
    assert backup_schedule.claim(due) is False


def test_a_claim_with_an_archive_taken_since_is_kept(app, tmp_path):
    due = datetime(2026, 10, 12, 18, 30, tzinfo=timezone.utc)
    backup_schedule.claim(due)
    _age_the_claim(tmp_path)
    taken = datetime.now(timezone.utc) - timedelta(minutes=30)
    store_archive(tmp_path, "20261012-183100Z", backup_jobs.iso_utc(taken))

    assert backup_schedule.claim(due) is False


# ==========================================
# WHEN A RUN IS OWED
# ==========================================

def test_nothing_is_owed_right_after_a_backup(app, tmp_path):
    store_archive(tmp_path, "20261012-120000Z",
                  backup_jobs.iso_utc(datetime.now(timezone.utc)))

    assert backup_schedule.is_overdue() is False


def test_a_backup_is_owed_once_a_day_has_gone_by(app, tmp_path):
    stale = datetime.now(timezone.utc) - timedelta(days=1, minutes=1)
    store_archive(tmp_path, "20261011-120000Z", backup_jobs.iso_utc(stale))

    assert backup_schedule.is_overdue() is True


# ==========================================
# ONE RUN
# ==========================================

def test_a_failed_dump_leaves_nothing_behind(app, monkeypatch, tmp_path, recorded):
    """The failure yesterday was a dropped connection mid building_photo."""

    fake_dump(monkeypatch, returncode=1, stderr=(
        "pg_dump: error: Dumping the contents of table \"building_photo\" failed\n"
        "pg_dump: detail: SSL connection has been closed unexpectedly"
    ))

    with app.app_context():
        job = backup_schedule.run_backup_now(app)

    assert job["status"] == "failed"
    assert "SSL connection" in job["message"]
    assert backup_jobs.list_backups() == []
    assert list(tmp_path.glob("*.dump")) == []
    assert list(tmp_path.glob("*.dump.partial")) == []
    assert [row[2] for row in recorded] == ["backup failed"]


def test_retention_keeps_the_newest_and_takes_the_sidecars_with_it(app, monkeypatch, tmp_path):
    save(app, keep=2)
    for day in (9, 10, 11):
        store_archive(tmp_path, f"202610{day:02d}-120000Z",
                      f"2026-10-{day:02d}T12:00:00Z")
    fake_dump(monkeypatch)

    with app.app_context():
        backup_schedule.run_backup_now(app, keep=2)

    kept = sorted(path.stem for path in tmp_path.glob("*.dump"))
    assert len(kept) == 2
    assert "20261011-120000Z" in kept
    # The two oldest are gone, and so are their sidecars.
    assert not (tmp_path / "20261009-120000Z.json").exists()
    assert not (tmp_path / "20261010-120000Z.json").exists()
    assert (tmp_path / "20261011-120000Z.json").exists()


def test_a_run_stands_aside_for_a_job_that_is_already_going(app, monkeypatch, recorded):
    """Somebody is restoring, or dumping by hand; their job is the backup."""

    def refuse(actor, keep=None, app=None):
        raise backup_jobs.BackupError("Another backup or restore is already running.", status=409)

    monkeypatch.setattr(backup_schedule, "start_backup", refuse)

    with app.app_context():
        assert backup_schedule.run_backup_now(app) is None

    assert [row[2] for row in recorded] == ["backup skipped"]


# ==========================================
# WHAT THE LOGS PAGE SEES
# ==========================================

def test_retention_is_named_in_the_record(app, monkeypatch, tmp_path, recorded):
    save(app, keep=1)
    store_archive(tmp_path, "20261009-120000Z", "2026-10-09T12:00:00Z")
    fake_dump(monkeypatch)

    with app.app_context():
        backup_schedule.run_backup_now(app, keep=1)

    # One row for the night, plus one naming the archive retention removed.
    nightly = next(row for row in recorded if row[2] == "backup")
    assert "removed 1 archive past the 1 kept" in nightly[5]
    assert [row[2] for row in recorded if row[2] == "delete backup"] == ["delete backup"]


def record_run(action, detail="", target_id=None, actor=None, minutes_ago=0):
    """Writes one audit row the way an unattended run leaves it behind."""

    row = AuditLog(
        category="System",
        actor=actor or backup_schedule.AUDIT_ACTOR,
        action=action,
        target="Database",
        target_id=target_id,
        detail=detail,
        created_at=datetime.now(timezone.utc) - timedelta(minutes=minutes_ago),
    )
    db.session.add(row)
    db.session.commit()
    return row


# ==========================================
# THE HISTORY THE PANEL SHOWS
# ==========================================

def test_a_completed_night_comes_back_with_the_archive_it_made(app, monkeypatch):
    fake_dump(monkeypatch)

    with app.app_context():
        backup_schedule.run_backup_now(app)
        runs = backup_schedule.recent_runs()

    archive = backup_jobs.list_backups()[0]
    assert [run["outcome"] for run in runs] == ["taken"]
    assert runs[0]["archiveId"] == archive["id"]
    assert runs[0]["stored"] is True
    assert runs[0]["sizeBytes"] == archive["sizeBytes"]
    # Nothing expired, so there is nothing to add beside the outcome.
    assert runs[0]["message"] == ""
    # The frontend parses this with z.string().datetime(), which wants a Z.
    assert runs[0]["at"].endswith("Z")


def test_the_history_is_newest_first_and_bounded(app):
    with app.app_context():
        for minutes in range(5):
            record_run("backup failed", f"night {minutes}", minutes_ago=minutes)
        runs = backup_schedule.recent_runs(limit=3)

    assert [run["message"] for run in runs] == ["night 0", "night 1", "night 2"]


def test_there_is_no_next_run_when_the_schedule_is_off(app):
    save(app, enabled=False)
    with app.app_context():
        assert backup_schedule.next_run() is None


def test_the_next_run_is_the_one_the_timer_is_waiting_for(app):
    schedule = save(app, enabled=True, at_time="02:30")
    with app.app_context():
        due = backup_schedule.next_run()

    expected = backup_schedule.next_run_after(datetime.now(timezone.utc), schedule)
    assert due == backup_jobs.iso_utc(expected)


# ==========================================
# PICKING UP A SAVED CHANGE
# ==========================================

def test_a_schedule_it_cannot_read_is_not_guessed_at(app):
    with app.app_context():
        db.session.execute(db.text("DROP TABLE public.backup_schedule"))
        db.session.commit()

    assert backup_schedule.current_schedule(app) is None
    assert backup_schedule.current_schedule(None) is None


def test_a_saved_change_takes_effect_without_a_restart(app, monkeypatch, recorded):
    """The whole reason the schedule moved into the database: switching it on
    has to work on the running process, with nothing to redeploy."""

    save(app, enabled=False)
    fake_dump(monkeypatch)
    monkeypatch.setattr(backup_schedule, "SLEEP_SLICE_SECONDS", 0.01)
    monkeypatch.setattr(backup_schedule, "CATCHUP_DELAY_SECONDS", 0.01)
    # Always due, so the only thing deciding whether a dump happens is the row.
    monkeypatch.setattr(
        backup_schedule, "next_run_after",
        lambda moment, schedule=None: moment - timedelta(seconds=1),
    )

    # A job another test left unfinished would make start_backup refuse this
    # one, which should read as a leak rather than as a timer that never fired.
    assert backup_jobs.active_job() is None

    backup_schedule.start_scheduler(app)

    # Off: the timer is awake and looking, and takes nothing.
    assert waited_for(lambda: backup_jobs.list_backups(), 0.3) == []

    save(app, enabled=True)

    assert waited_for(lambda: backup_jobs.list_backups(), TIMER_PATIENCE_SECONDS)


def _strictly_after(due):
    """``next_run_after`` for one fixed slot, with the real one's contract:
    the answer is strictly after the moment asked about, so the slot itself is
    never the answer once the clock has reached it."""

    return lambda moment, schedule=None: (
        due if moment < due else due + timedelta(days=1)
    )


def test_a_run_that_falls_due_during_an_outage_is_taken_afterwards(app, monkeypatch, recorded):
    """A schedule that cannot be read is usually the database being away. The
    night that came due meanwhile is still owed when it comes back."""

    save(app, enabled=True)
    fake_dump(monkeypatch)
    due = datetime.now(timezone.utc) + timedelta(seconds=0.4)
    monkeypatch.setattr(backup_schedule, "SLEEP_SLICE_SECONDS", 0.01)
    monkeypatch.setattr(backup_schedule, "is_overdue", lambda: False)
    monkeypatch.setattr(backup_schedule, "next_run_after", _strictly_after(due))

    real = backup_schedule.current_schedule
    outage_from = due - timedelta(seconds=0.2)
    outage_until = due + timedelta(seconds=0.2)

    def flaky(application):
        now = datetime.now(timezone.utc)
        return None if outage_from <= now < outage_until else real(application)

    monkeypatch.setattr(backup_schedule, "current_schedule", flaky)

    assert backup_jobs.active_job() is None

    backup_schedule.start_scheduler(app)

    assert waited_for(lambda: backup_jobs.list_backups(), TIMER_PATIENCE_SECONDS)
