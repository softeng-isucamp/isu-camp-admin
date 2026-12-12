"""Tests for the live-database guard in app/services/check_db.py."""

import pytest

from app.services import check_db


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://postgres.proj:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres",
        "postgresql://dev_jade:secret@100.64.245.59:5432/kumpas?sslmode=require",
        "postgresql://dev_jade:secret@miyamoto.tail6fc25e.ts.net:5432/kumpas",
        "postgresql://user:pass@db.example.supabase.co:5432/postgres",
    ],
)
def test_live_database_urls_are_refused(url):
    assert check_db.live_database_reason(url) is not None


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://dev_jade:secret@100.64.245.59:5432/kumpas_dev?sslmode=require",
        "postgresql://dev_jade:secret@100.64.245.59:5432/kumpas_verify?sslmode=require",
        "postgresql://localhost:5432/isu_camp_test",
    ],
)
def test_dev_database_urls_are_allowed(url):
    assert check_db.live_database_reason(url) is None


def test_main_refuses_live_database_without_override(monkeypatch, capsys):
    monkeypatch.setenv(
        "SUPABASE_DATABASE_URL",
        "postgresql://dev_jade:secret@100.64.245.59:5432/kumpas?sslmode=require",
    )
    monkeypatch.delenv("ALLOW_LIVE_DB", raising=False)

    assert check_db.main([]) == 1
    stderr = capsys.readouterr().err
    assert "Refusing to connect to a live database" in stderr
    assert "secret" not in stderr
