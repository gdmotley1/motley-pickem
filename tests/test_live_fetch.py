"""ESPN 400s a dates=A-B range (found 2026-12-16, when it froze the bowl app). The live
score fetch must ask one day at a time and survive a day that fails."""
import os
import shutil
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_live_scores_ask_espn_one_day_at_a_time():
    node = shutil.which("node")
    assert node, "node is needed for this check"
    r = subprocess.run([node, os.path.join(ROOT, "tests", "live_fetch_check.mjs")],
                       capture_output=True, text=True, cwd=ROOT)
    assert r.returncode == 0, r.stdout + r.stderr
