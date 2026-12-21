"""Read local rate-limit snapshots without credentials or network access."""
import datetime
import json
from pathlib import Path
import tempfile
import time

MAX_BYTES = 262144
FRESH_MS = 600000
MAX_AGE_MS = 86400000


def _stamp(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value * (1000 if value < 100000000000 else 1))
    if isinstance(value, str):
        try:
            return int(datetime.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
        except (ValueError, OverflowError):
            pass
    return None


def _window(row, now):
    if not isinstance(row, dict):
        return None
    used = row.get("used_percent", row.get("used_percentage", row.get("utilization")))
    reset = _stamp(row.get("resets_at"))
    if isinstance(used, bool) or not isinstance(used, (int, float)) or not 0 <= used <= 100:
        return None
    if reset is None or reset <= now:
        return None
    return {"used": float(used), "reset": reset}


def _empty():
    return {"five": None, "week": None, "time": None, "source": None, "stale": False}


def _claude(now, temp=None):
    out = _empty()
    path = (Path(temp) if temp else Path(tempfile.gettempdir())) / "claude-agent-state" / "rate-limits.json"
    try:
        stat = path.stat()
        observed = int(stat.st_mtime * 1000)
        if path.is_symlink() or stat.st_size > MAX_BYTES or now - observed > MAX_AGE_MS or observed > now + 60000:
            return out
        data = json.loads(path.read_text())
        if not isinstance(data, dict):
            return out
        out.update(five=_window(data.get("five_hour"), now), week=_window(data.get("seven_day"), now))
        if out["five"] or out["week"]:
            out.update(time=observed, source="Claude statusline", stale=now-observed > FRESH_MS)
    except (OSError, ValueError, UnicodeError):
        pass
    return out


def _codex(now, root):
    out = _empty()
    if not root.is_dir():
        return out
    # The current and previous UTC dates cover local day boundaries. Do not scan the whole archive.
    dates = [datetime.datetime.fromtimestamp(now / 1000, datetime.timezone.utc) - datetime.timedelta(days=i) for i in range(2)]
    paths = []
    for date in dates:
        folder = root / date.strftime("%Y/%m/%d")
        try:
            paths.extend(p for p in folder.glob("*.jsonl") if p.is_file() and not p.is_symlink())
        except OSError:
            pass
    observed = []
    for path in paths:
        try:
            observed.append((path.stat().st_mtime, path))
        except OSError:
            continue
    latest = None
    for _, path in sorted(observed, reverse=True)[:30]:
        try:
            with path.open("rb") as file:
                size = path.stat().st_size
                file.seek(max(0, size - MAX_BYTES))
                rows = file.read().splitlines()
            for raw in reversed(rows):
                try:
                    obj = json.loads(raw)
                except (ValueError, UnicodeError):
                    continue
                if not isinstance(obj,dict) or obj.get("type") != "event_msg":
                    continue
                payload = obj.get("payload") or {}
                if not isinstance(payload,dict) or payload.get("type") != "token_count":
                    continue
                limits = payload.get("rate_limits") or {}
                stamp = _stamp(obj.get("timestamp"))
                if stamp is None or stamp > now + 60000 or now - stamp > MAX_AGE_MS:
                    continue
                if not isinstance(limits,dict) or limits.get("limit_id") != "codex":
                    continue
                windows = [limits.get("primary"), limits.get("secondary")]
                five = None
                week = None
                for row in windows:
                    if not isinstance(row, dict):
                        continue
                    if row.get("window_minutes") == 300:
                        five = _window(row, now)
                    elif row.get("window_minutes") == 10080:
                        week = _window(row, now)
                if not five and not week:
                    continue
                if stamp > (latest[0] if latest else -1):
                    latest = stamp, five, week
                break
        except (OSError, ValueError):
            continue
    if latest and (latest[1] or latest[2]):
        out.update(five=latest[1], week=latest[2], time=latest[0], source="Codex session", stale=now-latest[0] > FRESH_MS)
    return out


def quotas(home: Path, now=None, temp=None):
    """Return five-hour and weekly utilization as percentages, or None when unknown/stale."""
    now = int(time.time() * 1000) if now is None else int(now)
    home = Path(home)
    return {"claude": _claude(now, temp), "codex": _codex(now, home / ".codex" / "sessions")}
