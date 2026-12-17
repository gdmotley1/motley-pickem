"""Push ESPN data into Supabase. This is the job that makes the app self-running.

Two modes:

  --mode slate    Build the week and its pool. Creates the weeks row, upserts every FBS
                  game in the window, about 90 of them, and pre-selects the best 20.
                  Never touches in_slate on a week the commissioner has already
                  published, so a refresh cannot undo his choices. Also vendors a logo
                  for any opponent the FBS library does not carry, so the setup screen
                  never falls back to a four-letter chip.

  --mode scores   Refresh kickoff times, spreads, live scores and finals for games
                  already in the database, then apply the auto-picks for anyone who
                  missed a kickoff. Safe to run every few minutes.

                  Auto-picks also run on their own, every five minutes, from pg_cron
                  inside Postgres, because GitHub does not honour the schedule in
                  .github/workflows/sync.yml. Calling apply_auto_picks() here too is
                  harmless: it only ever fills a pick that is missing.

                  It then sweeps: any EARLIER week still holding a slate game that has
                  kicked off with no winner is graded too. One week is resolved, but a
                  game can finish after its own week has closed, and nothing else would
                  ever go back for it. See sweep_ungraded().

Writes with the service_role key, which bypasses RLS. That key must never reach the
browser: it lives in the environment only.

Usage:
    python scripts/sync_supabase.py --mode slate  --next
    python scripts/sync_supabase.py --mode scores --current
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

from cfb_weeks import current_week, date_range, fetch_calendar, next_week, week_by_number
from fetch_opponent_logos import ensure_logos, id_from_logo
from fetch_slate import is_fbs
from suggest_slate import build as build_pool
from suggest_slate import conf_id, tier_of


def env(name: str, required: bool = True) -> str:
    val = os.environ.get(name, "")
    if not val and required:
        print("Missing %s. Put it in .env or the job environment." % name, file=sys.stderr)
        raise SystemExit(2)
    return val


def load_dotenv(path: str = ".env") -> None:
    """Local convenience. In CI the values come from the job environment instead."""
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip())


class Supabase:
    def __init__(self, url: str, key: str):
        self.url = url.rstrip("/")
        self.key = key

    def _request(self, method: str, path: str, body=None, prefer: str = ""):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {
            "apikey": self.key,
            "Authorization": "Bearer " + self.key,
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        req = urllib.request.Request(self.url + path, data=data, headers=headers,
                                     method=method)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else None
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:400]
            raise RuntimeError("%s %s -> HTTP %s: %s" % (method, path, e.code, detail))

    def upsert(self, table: str, rows: list, on_conflict: str):
        if not rows:
            return []
        return self._request(
            "POST", "/rest/v1/%s?on_conflict=%s" % (table, on_conflict), rows,
            prefer="resolution=merge-duplicates,return=representation")

    def select(self, table: str, query: str = ""):
        return self._request("GET", "/rest/v1/%s?%s" % (table, query)) or []

    def rpc(self, fn: str, args: dict | None = None):
        return self._request("POST", "/rest/v1/rpc/%s" % fn, args or {})


# The line, the favourite and the total. Written only while a game is still `pre`.
ODDS_COLUMNS = ("spread_line", "favorite_abbr", "underdog_abbr", "over_under")


def freeze_odds(row: dict, state: str | None) -> dict:
    """Drop the odds columns from an update once the game has kicked off.

    ESPN stops publishing odds for a game that is no longer `pre`: checked on
    2026-09-04, every completed game from 3 Sep came back with `details: null` and
    `overUnder: null`. Because the scores job upserts whatever ESPN last said, a final
    was quietly overwriting the line we had. COLO @ GT went into the database at
    GT -6.5 and came out of its own kickoff with spread_line null.

    Leaving the keys out of the payload means Postgres keeps the stored value, so the
    number on the Board is always the one that stood before kickoff. That is also what
    Grant asked for: the pre-kickoff line, never a live one.
    """
    if state in (None, "pre"):
        return row
    return {k: v for k, v in row.items() if k not in ODDS_COLUMNS}


def game_row(g: dict, week_id: int, in_slate: bool | None) -> dict:
    o = g.get("odds") or {}
    row = {
        "id": int(g["espn_id"]),
        "week_id": week_id,
        "home_id": g["home"].get("id"),
        "away_id": g["away"].get("id"),
        "home_abbr": g["home"]["abbr"],
        "away_abbr": g["away"]["abbr"],
        "home_school": g["home"].get("school"),
        "away_school": g["away"].get("school"),
        "home_conf": conf_id(g["home"]),
        "away_conf": conf_id(g["away"]),
        "kickoff": g["kickoff_utc"],
        "neutral_site": bool(g.get("neutral_site")),
        "tv": g.get("tv"),
        "spread_line": o.get("line"),
        "favorite_abbr": o.get("favorite"),
        "underdog_abbr": o.get("underdog"),
        "over_under": o.get("over_under"),
        "tier": tier_of(g),
        "interest": g.get("interest"),
        "featured": bool(g.get("featured")),
        "state": g.get("state") or "pre",
        "home_score": g["home"].get("score"),
        "away_score": g["away"].get("score"),
        "winner_abbr": g.get("winner"),
        "status_detail": g.get("status_detail"),
        "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    # ESPN gives no team id on the scoreboard, so read it out of the logo URL.
    for side in ("home", "away"):
        if not row["%s_id" % side]:
            import re
            m = re.search(r"/(\d+)\.png", g[side].get("logo") or "")
            row["%s_id" % side] = m.group(1) if m else None
    if in_slate is not None:
        row["in_slate"] = in_slate
    return row


def resolve_week(a) -> dict:
    weeks = fetch_calendar(a.season)
    if a.week:
        w = week_by_number(weeks, a.week)
    elif a.next:
        w = next_week(weeks)
    else:
        w = current_week(weeks)
    if not w:
        print("No matching week in the %d calendar." % a.season, file=sys.stderr)
        # A week asked for by number that does not exist is a mistake. --current or
        # --next finding nothing is the off-season: the scheduled job runs all year,
        # and failing it emailed Grant every 15 minutes from December to August.
        raise SystemExit(1 if a.week else 0)
    return w


def ensure_week(sb: Supabase, season: int, week: dict) -> dict:
    existing = sb.select("weeks", "season=eq.%d&week_no=eq.%d&select=*"
                         % (season, week["week"]))
    row = {
        "season": season,
        "week_no": week["week"],
        "label": week["label"],
        "starts_at": week["start"],
        "ends_at": week["end"],
    }
    if existing:
        row["id"] = existing[0]["id"]
    saved = sb.upsert("weeks", [row], "season,week_no")
    return saved[0] if saved else existing[0]


# If nobody has published by this many hours before the first kickoff, the job does it.
# The pool is only useful if it is visible, and a week where the commissioner is busy
# would otherwise leave the whole family unable to pick at all.
FALLBACK_PUBLISH_HOURS = 18


def maybe_publish(sb: Supabase, week_row: dict) -> None:
    """Publish the auto-selected 20 as a safety net, never overriding a human."""
    if week_row.get("published"):
        return
    games = sb.select("games", "week_id=eq.%s&in_slate=eq.true&select=kickoff&order=kickoff"
                      % week_row["id"])
    if len(games) != 20:
        print("not publishing: %d games in the slate, expected 20" % len(games))
        return
    first = dt.datetime.fromisoformat(games[0]["kickoff"].replace("Z", "+00:00"))
    hours = (first - dt.datetime.now(dt.timezone.utc)).total_seconds() / 3600
    if hours > FALLBACK_PUBLISH_HOURS:
        print("not publishing yet: %.1fh until kickoff, commissioner still has time"
              % hours)
        return
    sb._request("PATCH", "/rest/v1/weeks?id=eq.%s" % week_row["id"],
                {"published": True, "published_at":
                 dt.datetime.now(dt.timezone.utc).isoformat()})
    print("auto-published: %.1fh to kickoff and nobody had published" % hours)


def sync_slate(sb: Supabase, a, week: dict) -> int:
    start, end = date_range(week)
    print("%s  %s .. %s" % (week["label"], start, end))

    wk = ensure_week(sb, a.season, week)
    print("week row id=%s published=%s" % (wk["id"], wk.get("published")))

    pool = build_pool(start, end, week)
    chosen = {int(g["espn_id"]) for g in pool["slate"]}
    everything = pool["slate"] + pool["alternates"]

    # A published week keeps whatever the commissioner chose. Refreshing spreads must
    # never silently reshuffle a slate the family is already picking against.
    published = bool(wk.get("published"))

    # A game that has already kicked off also keeps the line it was priced at. This job
    # upserts whatever ESPN last said, and ESPN drops the odds block once a game is
    # final, so without freeze_odds a mid-week rebuild nulls spread_line, favorite_abbr
    # and over_under on every game already played. That never bit while the pool was a
    # fixed 40 built once on Monday. Now that the pool is every game in the week, a
    # rebuild to reach a game the commissioner asked for is an ordinary thing to do
    # mid-week, and on 2026-09-04 it would have wiped the line off 38 of the 40 week 1
    # games the family had already picked. sync_scores has guarded this since migration
    # 006; this path was simply missed.
    #
    # Two batches for the same reason sync_scores uses two: PostgREST rejects a bulk
    # insert whose objects do not all carry the same keys ("All object keys must
    # match"), and freezing removes keys from some rows and not others. Splitting on
    # whether the odds survived keeps each batch uniform. in_slate does not need the
    # same treatment: it is present or absent for the whole run, never per row.
    def row_for(g):
        return game_row(g, wk["id"],
                        None if published else (int(g["espn_id"]) in chosen))

    fresh = [row_for(g) for g in everything if (g.get("state") or "pre") == "pre"]
    kicked = [freeze_odds(row_for(g), g.get("state"))
              for g in everything if (g.get("state") or "pre") != "pre"]

    sb.upsert("games", fresh, "id")
    sb.upsert("games", kicked, "id")
    print("upserted %d games, %d still to play and %d already under way (%d pre-selected)%s"
          % (len(fresh) + len(kicked), len(fresh), len(kicked), len(chosen),
             " - slate preserved, week already published" if published else ""))

    # Every team in the pool needs a vendored mark, not just the FBS 138. A third of a
    # week is an FBS side hosting an FCS side, and the visitor is in none of ESPN's FBS
    # groups, so the setup screen rendered 42 of them as a four-letter chip until this
    # ran. Doing it here means a week built the normal way vendors its own opponents.
    # Failures are printed, never raised: a missing mark degrades to the chip, which is
    # not worth failing a slate build over.
    pulled, failed = ensure_logos(
        [(id_from_logo((g.get(s) or {}).get("logo")), (g.get(s) or {}).get("abbr"))
         for g in everything for s in ("home", "away")]
    )
    if pulled or failed:
        print("vendored %d new opponent logo(s), %d failed" % (pulled, len(failed)))

    maybe_publish(sb, wk)
    return 0


def sync_scores(sb: Supabase, a, week: dict) -> int:
    start, end = date_range(week)
    wk = sb.select("weeks", "season=eq.%d&week_no=eq.%d&select=*" % (a.season, week["week"]))
    if not wk:
        print("Week %s is not in the database yet. Run --mode slate first."
              % week["label"], file=sys.stderr)
        return 1
    wk = wk[0]

    known = {int(g["id"]) for g in sb.select("games", "week_id=eq.%s&select=id" % wk["id"])}
    if not known:
        # Not a failure. Early in a week the pool may not be built yet, and since this
        # job started running Monday through Wednesday that is the ordinary state rather
        # than the exception. Failing here would send a red run every half hour for three
        # days a week. --mode slate is what guarantees games exist, and it fails loudly.
        print("No games stored for %s yet; nothing to grade." % week["label"])
        return 0

    from fetch_slate import fetch
    live = [g for g in fetch(start, end) if int(g["espn_id"]) in known]

    # in_slate is deliberately omitted so a score refresh can never change the slate,
    # and the odds are held back for anything that has kicked off so a final cannot
    # erase the line it was priced at. See freeze_odds.
    #
    # Two batches rather than one, because PostgREST rejects a bulk insert whose objects
    # do not all carry the same keys: "All object keys must match". Splitting on whether
    # the odds survived keeps each batch uniform.
    fresh = [game_row(g, wk["id"], None) for g in live if (g.get("state") or "pre") == "pre"]
    kicked = [
        freeze_odds(game_row(g, wk["id"], None), g.get("state"))
        for g in live
        if (g.get("state") or "pre") != "pre"
    ]
    sb.upsert("games", fresh, "id")
    sb.upsert("games", kicked, "id")
    rows = fresh + kicked

    finals = sum(1 for g in live if g.get("winner"))
    playing = sum(1 for g in live if g.get("state") == "in")
    print("%s: refreshed %d games (%d final, %d in progress)"
          % (week["label"], len(rows), finals, playing))

    # Anyone who missed a kickoff gets the underdog at their lowest unused value.
    filled = sb.rpc("apply_auto_picks")
    if isinstance(filled, int) and filled:
        print("auto-picked %d missing entries" % filled)
    return 0


# --------------------------------------- weeks a scheduled run would otherwise not reach

# A game that finishes after its own week has rolled over is never graded, because this
# job resolves exactly ONE week and then only fetches that week's window.
#
# Week 1 of 2026 is the case that forced this, measured on 2026-09-04. It ends
# 2026-09-08T06:59Z, 3am ET Tuesday, because it holds the Labor Day Monday night game:
# SMU at FSU, kickoff 2026-09-07T23:30Z. The scores cron ran Thursday through Sunday, so
# the next scheduled run was 2026-09-10T00:00Z, by which point --current is Week 2 and
# Week 1's Monday result is out of reach. winner_abbr would have stayed null for the rest
# of the season. get_standings counts a game only once that is set, so all four season
# totals would have been short by up to 20 points, enough to hand Week 1 to the wrong
# person, and the Standings screen's live overlay does not cover it either: that patches
# only the week currently on screen.
#
# Sweeping every earlier week that still holds an ungraded slate game fixes the class
# rather than that one game. It costs a single select on a run with nothing to do.
STALE_GRADE_DAYS = 10


def weeks_awaiting_grades(sb: Supabase, season: int, skip_week_no: int,
                          now: dt.datetime | None = None) -> list:
    """Week numbers holding a slate game that has kicked off and still has no winner.

    Only slate games count: an ungraded game nobody could pick changes no standing.
    Bounded to the last STALE_GRADE_DAYS so a game ESPN never grades, a cancellation,
    is not refetched every fifteen minutes for the rest of the season.
    """
    now = now or dt.datetime.now(dt.timezone.utc)
    floor = now - dt.timedelta(days=STALE_GRADE_DAYS)
    # quote() is not decoration. An aware timestamp renders as +00:00, and a bare + in a
    # query string decodes to a space, so PostgREST reads it as the malformed
    # "2026-09-04T18:53:28 00:00" and answers 400. Caught against the live database on
    # 2026-09-04; no fake can see it, because the encoding only exists over HTTP.
    stranded = sb.select(
        "games",
        "select=week_id&in_slate=eq.true&winner_abbr=is.null"
        "&kickoff=lt.%s&kickoff=gt.%s"
        % (urllib.parse.quote(now.isoformat()), urllib.parse.quote(floor.isoformat())))
    if not stranded:
        return []
    ids = {g["week_id"] for g in stranded}
    weeks = sb.select("weeks", "season=eq.%d&select=id,week_no" % season)
    return sorted({w["week_no"] for w in weeks
                   if w["id"] in ids and w["week_no"] != skip_week_no})


def sweep_ungraded(sb: Supabase, a, synced: dict) -> None:
    """Grade the weeks the resolved run could not reach.

    Best effort on purpose. The current week is what the family is looking at, so a
    failure to grade a straggler must not fail the job that just refreshed it.
    """
    pending = weeks_awaiting_grades(sb, a.season, synced["week"])
    if not pending:
        return
    calendar = fetch_calendar(a.season)
    for number in pending:
        week = week_by_number(calendar, number)
        if not week:
            continue
        print("sweep: %s still holds a game that kicked off and was never graded"
              % week["label"])
        try:
            sync_scores(sb, a, week)
        except Exception as exc:                      # noqa: BLE001
            print("sweep of %s failed: %s" % (week["label"], exc), file=sys.stderr)


def main() -> int:
    load_dotenv()
    p = argparse.ArgumentParser()
    p.add_argument("--mode", choices=("slate", "scores"), required=True)
    p.add_argument("--week", type=int, default=None)
    p.add_argument("--current", action="store_true")
    p.add_argument("--next", action="store_true")
    p.add_argument("--season", type=int, default=2026)
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args()

    week = resolve_week(a)
    if a.dry_run:
        start, end = date_range(week)
        print("[dry run] mode=%s %s (%s .. %s)" % (a.mode, week["label"], start, end))
        return 0

    sb = Supabase(env("SUPABASE_URL"), env("SUPABASE_SERVICE_KEY"))
    if a.mode == "slate":
        return sync_slate(sb, a, week)

    rc = sync_scores(sb, a, week)
    sweep_ungraded(sb, a, week)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
