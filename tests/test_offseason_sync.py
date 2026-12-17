"""The scheduled sync runs all year. Out of season it must exit 0, not fail and email."""
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import sync_supabase  # noqa: E402


def _args(**kw):
    base = dict(season=2026, week=None, next=False)
    base.update(kw)
    return SimpleNamespace(**base)


@pytest.fixture
def no_weeks(monkeypatch):
    monkeypatch.setattr(sync_supabase, "fetch_calendar", lambda season: [])


def test_current_out_of_season_exits_clean(no_weeks):
    with pytest.raises(SystemExit) as e:
        sync_supabase.resolve_week(_args())
    assert e.value.code == 0


def test_next_out_of_season_exits_clean(no_weeks):
    with pytest.raises(SystemExit) as e:
        sync_supabase.resolve_week(_args(next=True))
    assert e.value.code == 0


def test_a_missing_week_number_still_fails(no_weeks):
    with pytest.raises(SystemExit) as e:
        sync_supabase.resolve_week(_args(week=99))
    assert e.value.code == 1
