"""Coverage for deleting one saved session. Only use synthetic records in temporary homes."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(sys.argv.pop(1)).resolve()
sys.path.insert(0, str(ROOT / "mods/perch"))
import erase

IS_OPEN = erase.is_open  # setUp replaces it for every test
SID = "12345678-1234-1234-1234-123456789abc"
OTHER = "22345678-1234-1234-1234-123456789abc"
SAME_PREFIX = "12345678-9999-1234-1234-123456789abc"
CHILD = "32345678-1234-1234-1234-123456789abc"
GRANDCHILD = "42345678-1234-1234-1234-123456789abc"
TEAM = "session-12345678"
CLAUDE_ITEMS = ["sidecar", "file-history", "debug", "session-env", "tasks", "transcript", "prompts"]

# Stands in for the Codex CLI. It logs what it saw, then follows plan.json.
FAKE = r'''
import json, os, pathlib, sys, time
here = pathlib.Path(__file__).parent
plan = json.loads((here / "plan.json").read_text())
args = sys.argv[1:]
step = "help" if "--help" in args else "force" if "--force" in args else "probe"
home = pathlib.Path(os.environ["CODEX_HOME"])
seen = dict(step=step, args=args, home=str(home), stdin=sys.stdin.read(),
            snapshots=len(list((home / "shell_snapshots").glob("*"))) if (home / "shell_snapshots").is_dir() else 0,
            prompts=(home / "history.jsonl").read_text() if (home / "history.jsonl").is_file() else "")
with (here / "log.jsonl").open("a") as stream:
    stream.write(json.dumps(seen) + "\n")
do = plan.get(step, {})
for name in do.get("unlink", []):
    pathlib.Path(name).unlink()
for name in do.get("touch", []):
    os.utime(name)
print(do.get("say", "Usage: codex delete [--force] <SESSION>" if step == "help" else ""), file=sys.stderr, flush=True)
time.sleep(do.get("sleep", 0))
sys.exit(do.get("code", 0))
'''
GONE = dict(code=1, say="Error: No active or archived session found matching '" + SID + "'")
STILL = dict(code=1, say="Error: cannot confirm session deletion without an interactive terminal")
FAILED = dict(code=1, say="Error: failed to delete session")

# Takes the lock by the documented convention, without going through erase.py.
HOLDER = r'''
import os, sys
fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT)
if os.name == "nt":
    import msvcrt
    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
else:
    import fcntl
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
print("held", flush=True)
sys.stdin.read()
'''


def tree(folder):
    found = {}
    for path in sorted(folder.rglob("*")):
        name = path.relative_to(folder).as_posix()
        if path.is_symlink():
            found[name] = "link " + os.readlink(path)
        else:
            found[name] = path.read_bytes() if path.is_file() else "folder"
    return found


class TestErase(unittest.TestCase):
    def setUp(self):
        self.home = self.folder()
        self.claude = self.home / ".claude"
        self.codex = self.home / ".codex"
        self.project = self.claude / "projects/-sample"
        # Rollouts that some process has open. The real lookup would depend on what runs on this machine.
        self.opened = set()
        lookup = patch.object(erase, "is_open", lambda path: path in self.opened)
        lookup.start()
        self.addCleanup(lookup.stop)

    def folder(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        return Path(folder.name)

    def put(self, path, text="x", age=3600):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode())
        when = time.time() - age
        os.utime(path, (when, when))
        return path

    def prompts(self, base, key):
        self.lines = [json.dumps({key: sid, "display": text}) + "\n"
                      for sid, text in [(OTHER, "keep one"), (SID, "drop one"), (OTHER, "keep two"), (SID, "drop two")]]
        self.kept = (self.lines[0] + self.lines[2]).encode()
        return self.put(base / "history.jsonl", "".join(self.lines))

    def fill_claude(self, home=None):
        base = (home or self.home) / ".claude"
        project = base / "projects/-sample"
        self.mine = [
            self.put(project / SID / "subagents/agent-1.jsonl").parents[1],
            self.put(base / "file-history" / SID / "abc@v1").parent,
            self.put(base / "debug" / (SID + ".txt")),
            self.put(base / "session-env" / SID / "hook.sh").parent,
            self.put(base / "tasks" / SID / "1.json").parent,
            self.put(base / "tasks" / TEAM / "1.json").parent,
            self.put(base / "teams" / TEAM / "config.json").parent,
            self.put(project / (SID + ".jsonl")),
        ]
        self.others = [
            self.put(project / OTHER / "tool-results/1.txt"),
            self.put(project / (OTHER + ".jsonl")),
            self.put(project / "memory/MEMORY.md"),
            self.put(base / "file-history" / OTHER / "abc@v1"),
            self.put(base / "debug" / (OTHER + ".txt")),
            self.put(base / "session-env" / OTHER / "hook.sh"),
            self.put(base / "tasks" / OTHER / "1.json"),
            self.put(base / "tasks/session-22345678/1.json"),
            self.put(base / "teams/session-22345678/config.json"),
            self.put(base / "paste-cache/0123456789abcdef.txt"),
        ]
        self.history = self.prompts(base, "sessionId")

    def rollout(self, sid, parent=None, archived=False, age=3600):
        source = {"subagent": {"thread_spawn": {"parent_thread_id": parent, "depth": 1}}} if parent else "cli"
        folder = self.codex / ("archived_sessions" if archived else "sessions/2026/12/20")
        return self.put(folder / ("rollout-2026-12-20T10-00-00-" + sid + ".jsonl"),
                        json.dumps(dict(type="session_meta", payload=dict(id=sid, source=source))) + "\n{}\n", age)

    def fill_codex(self):
        self.main = self.rollout(SID)
        self.rollout(OTHER)
        self.snapshot = self.put(self.codex / "shell_snapshots" / (SID + ".17000.sh"))
        self.other_snapshot = self.put(self.codex / "shell_snapshots" / (OTHER + ".17000.sh"))
        self.images = self.put(self.codex / "generated_images" / SID / "ig_1.png").parent
        self.other_images = self.put(self.codex / "generated_images" / OTHER / "ig_1.png")
        self.history = self.prompts(self.codex, "session_id")

    def fake(self, **plan):
        self.fake_home = self.folder()
        script = self.fake_home / "fake codex.py"
        script.write_text(FAKE)
        (self.fake_home / "plan.json").write_text(json.dumps(plan))
        return [sys.executable, str(script)]

    def calls(self):
        log = self.fake_home / "log.jsonl"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def run_claude(self, **kw):
        return erase.erase(dict(provider="claude", id=SID, **kw), self.home)

    def run_codex(self, _dry=False, **plan):
        return erase.erase(dict(provider="codex", id=SID, dry=_dry), self.home, self.fake(**plan))

    def forget(self):
        return erase.forget_prompts(self.claude, "claude", SID, self.claude.resolve())[0]

    def assert_refused(self, result, reason):
        self.assertEqual(result, dict(ok=False, done=[], failed=[], prompts="skipped", children=[], error=None, refused=reason))

    def launch(self, home, *args):
        env = dict(os.environ, HOME=str(home), USERPROFILE=str(home))
        return subprocess.run([sys.executable, "-B", "-Es", "-X", "utf8", str(ROOT / "mods/perch/erase.py"), *args],
                              env=env, capture_output=True, timeout=60)

    def assert_no_temp(self, base):
        self.assertFalse(os.path.lexists(base / "history.jsonl.erase.tmp"))

    def hold_lock(self, base):
        process = subprocess.Popen([sys.executable, "-c", HOLDER, str(base / "history.jsonl.erase.lock")],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE)

        def stop():
            process.kill()
            process.communicate()
        self.addCleanup(stop)
        self.assertEqual(process.stdout.readline().strip(), b"held")
        return process

    # Claude

    def test_claude_removes_every_listed_item(self):
        self.fill_claude()
        result = self.run_claude()
        self.assertEqual(result, dict(ok=True, done=CLAUDE_ITEMS, failed=[], prompts="removed", children=[], error=None, refused=None))
        for path in self.mine:
            self.assertFalse(os.path.lexists(path), path)
        for path in self.others:
            self.assertEqual(path.read_bytes(), b"x", path)
        self.assertEqual(self.history.read_bytes(), self.kept)

    def test_claude_finds_project_dir_by_transcript_or_sidecar(self):
        transcript = self.put(self.project / (SID + ".jsonl"))
        self.assertTrue(self.run_claude()["ok"])
        self.assertFalse(transcript.exists())
        sidecar = self.put(self.claude / "projects/-second" / SID / "agent.jsonl").parent
        self.assertTrue(self.run_claude()["ok"])
        self.assertFalse(sidecar.exists())
        self.assertTrue(sidecar.parent.is_dir())

    def test_claude_covers_every_project_dir(self):
        paths = [self.put(self.claude / "projects" / name / (SID + ".jsonl")) for name in ("-a", "-b", "-c")]
        paths += [self.put(self.claude / "projects" / name / SID / "x.txt").parent for name in ("-a", "-c", "-d")]
        self.assertTrue(self.run_claude()["ok"])
        self.assertEqual([path for path in paths if path.exists()], [])

    def test_claude_keeps_tasks_on_prefix_collision(self):
        self.fill_claude()
        neighbor = self.put(self.claude / "projects/-other" / (SAME_PREFIX + ".jsonl"))
        result = self.run_claude()
        self.assertTrue(result["ok"])
        self.assertIn("tasks", result["done"])
        self.assertTrue((self.claude / "tasks" / TEAM / "1.json").is_file())
        self.assertTrue((self.claude / "teams" / TEAM / "config.json").is_file())
        self.assertTrue(neighbor.is_file())
        self.assertFalse((self.project / (SID + ".jsonl")).exists())

    def test_claude_removes_full_id_tasks_even_on_collision(self):
        self.fill_claude()
        self.put(self.claude / "projects/-other" / (SAME_PREFIX + ".jsonl"))
        neighbor = self.put(self.claude / "tasks" / SAME_PREFIX / "1.json")
        result = self.run_claude()
        self.assertEqual((result["ok"], result["failed"]), (True, []))
        self.assertFalse((self.claude / "tasks" / SID).exists())
        self.assertTrue((self.claude / "tasks" / TEAM / "1.json").is_file())
        self.assertTrue(neighbor.is_file())

    # Order and failures

    def test_order_private_then_main_then_prompts(self):
        self.fill_claude()
        events, remove, forget = [], erase.remove, erase.forget_prompts

        def record_remove(path, *args):
            events.append(path)
            self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())
            remove(path, *args)

        def record_forget(*args):
            events.append("prompts")
            self.assertEqual([path for path in self.mine if path.exists()], [])
            with patch.object(erase, "remove", remove):
                return forget(*args)
        with patch.object(erase, "remove", record_remove), patch.object(erase, "forget_prompts", record_forget):
            self.assertTrue(self.run_claude()["ok"])
        self.assertEqual(events, self.mine + ["prompts"])
        # The fake CLI reports what was on disk when the force delete ran.
        self.fill_codex()
        self.assertTrue(self.run_codex()["ok"])
        force = [call for call in self.calls() if call["step"] == "force"][0]
        self.assertEqual(force["snapshots"], 1, "Only the other session's snapshot is left by then")
        self.assertEqual(force["prompts"], "".join(self.lines))
        self.assertEqual(self.history.read_bytes(), self.kept)

    def test_private_failure_leaves_main_record_and_prompts(self):
        self.fill_claude()
        rmtree = shutil.rmtree

        def deny(path, *args, **kw):
            if Path(path) == self.claude / "file-history" / SID:
                raise PermissionError("denied")
            rmtree(path, *args, **kw)
        with patch.object(erase.shutil, "rmtree", deny):
            result = self.run_claude()
        self.assertFalse(result["ok"])
        self.assertEqual(result["failed"], ["file-history"])
        self.assertEqual(result["done"], ["sidecar", "debug", "session-env", "tasks"])
        self.assertEqual(result["prompts"], "skipped")
        self.assertTrue((self.project / (SID + ".jsonl")).is_file())
        self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())
        self.assertTrue(self.run_claude()["ok"], "A retry finishes the job")
        # The same rule keeps Codex from being called at all.
        self.fill_codex()
        with patch.object(erase, "remove", side_effect=PermissionError):
            result = self.run_codex()
        self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, ["snapshots", "images"], "skipped"))
        self.assertEqual([call["step"] for call in self.calls()], ["help"])

    def test_main_failure_leaves_prompts(self):
        self.fill_claude()
        remove = erase.remove

        def deny(path, *args):
            if path.name == SID + ".jsonl":
                raise PermissionError("denied")
            remove(path, *args)
        with patch.object(erase, "remove", deny):
            result = self.run_claude()
        self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, ["transcript"], "skipped"))
        self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())
        self.assertFalse((self.claude / "history.jsonl.erase.lock").exists())

    def test_failure_reports_the_real_cause_in_error(self):
        def assert_cause(result, *parts):
            for part in parts:
                self.assertIn(part, result["error"])
            self.assertNotIn("\n", result["error"])
            self.assertLessEqual(len(result["error"]), 300)
        self.fill_claude()
        target = self.claude / "file-history" / SID
        rmtree, remove = shutil.rmtree, erase.remove

        def deny(path, *args, **kw):
            if Path(path) == target:
                # Before Python 3.12 rmtree names only the entry, not where it is.
                raise PermissionError(13, "first\ncause", "abc@v1")
            if Path(path).parent.name == "session-env":
                raise PermissionError(13, "second cause", str(path))
            rmtree(path, *args, **kw)
        with patch.object(erase.shutil, "rmtree", deny):
            result = self.run_claude()
        self.assertEqual(result["failed"], ["file-history", "session-env"])
        assert_cause(result, "PermissionError", "first cause", str(target).encode("unicode_escape").decode())
        with patch.object(erase, "remove", side_effect=PermissionError("x" * 999)):
            assert_cause(self.run_claude(), "PermissionError: xxx")
        with patch.object(erase, "is_live", side_effect=PermissionError(13, "denied", "sessions")):
            result = self.run_claude()
            self.assertEqual((result["failed"], result["refused"]), (["transcript"], None))
            assert_cause(result, "PermissionError", "denied", "sessions")

        # Cleaning up after a failed replace may fail too. The replace is the cause.
        def keep_temp(path, *args):
            if os.path.lexists(path) and path.name.endswith(".tmp"):
                raise PermissionError(13, "cleanup denied", str(path))
            remove(path, *args)
        with patch.object(erase.os, "replace", side_effect=PermissionError(13, "replace denied", "history.jsonl")), \
                patch.object(erase, "remove", keep_temp):
            result = self.run_claude()
        self.assertEqual((result["ok"], result["prompts"]), (True, "error"))
        assert_cause(result, "PermissionError", "replace denied")
        self.hold_lock(self.claude)
        with patch.object(erase, "LOCK_WAIT", 0):
            result = self.run_claude()
        self.assertEqual((result["ok"], result["prompts"]), (True, "busy"))
        assert_cause(result, "busy", "history.jsonl.erase.lock")

        self.fill_codex()
        result = self.run_codex(force=dict(code=1, say="warning\nError: database is locked\n\n"), probe=STILL)
        self.assertEqual((result["failed"], result["error"]), (["thread"], "Error: database is locked"))
        assert_cause(self.run_codex(force=dict(code=7), probe=STILL), "7")
        with patch.object(erase, "FORCE_TIMEOUT", 3):
            assert_cause(self.run_codex(force=dict(sleep=20, say="working"), probe=STILL), "TimeoutExpired")
        # The cause goes away with the failure.
        self.main.unlink()
        self.assertIsNone(self.run_codex(force=FAILED, probe=GONE)["error"])
        with patch.object(erase, "erase", side_effect=RuntimeError("unexpected")):
            self.assertEqual(erase.main(["claude", SID])["error"], "RuntimeError: unexpected")

    def test_error_is_also_written_to_stderr(self):
        # A folder where a file belongs makes the last stage fail without any patching.
        home = self.folder()
        (home / ".claude/history.jsonl").mkdir(parents=True)
        done = self.launch(home, "claude", SID)
        result = json.loads(done.stdout)
        self.assertEqual((done.returncode, result["prompts"]), (0, "not-regular"))
        self.assertIn("history.jsonl", result["error"])
        self.assertEqual(done.stderr.decode().strip(), result["error"])

    # Paths

    def test_final_symlink_is_unlinked_not_followed(self):
        outside = self.folder()
        folder = self.put(outside / "folder/keep.txt").parent
        file = self.put(outside / "file.txt")
        links = [(self.project / SID, folder), (self.claude / "file-history" / SID, folder),
                 (self.claude / "debug" / (SID + ".txt"), file), (self.claude / "tasks" / TEAM, folder),
                 (self.project / (SID + ".jsonl"), file)]
        for link, target in links:
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(target, target_is_directory=target.is_dir())
        # A link nested inside a removed directory is an entry, not a way out.
        nested = self.put(self.claude / "session-env" / SID / "x").parent
        (nested / "out").symlink_to(folder, target_is_directory=True)
        before = tree(outside)
        self.assertTrue(self.run_claude()["ok"])
        self.assertEqual([link for link, _ in links if os.path.lexists(link)], [])
        self.assertFalse(nested.exists())
        self.assertEqual(tree(outside), before)

    @unittest.skipUnless(os.name == "nt", "native Windows only")
    def test_final_junction_is_removed_not_followed(self):
        outside = self.folder()
        self.put(outside / "keep.txt")
        links = [self.project / SID, self.claude / "file-history" / SID]
        nested = self.put(self.claude / "session-env" / SID / "x").parent
        for link in [*links, nested / "out"]:
            link.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], check=True, capture_output=True)
        self.assertTrue(self.run_claude()["ok"])
        self.assertEqual([link for link in [*links, nested] if os.path.lexists(link)], [])
        self.assertEqual((outside / "keep.txt").read_bytes(), b"x")

    def test_absent_optional_directory_is_not_outside(self):
        transcript = self.put(self.project / (SID + ".jsonl"))
        result = self.run_claude()
        self.assertEqual((result["ok"], result["refused"], result["prompts"]), (True, None, "none"))
        self.assertFalse(transcript.exists())
        self.assertEqual(sorted(path.name for path in self.claude.iterdir()), ["projects"])
        self.codex.mkdir()
        result = self.run_codex()
        self.assertEqual((result["ok"], result["refused"]), (True, None))

    def test_refuses_invalid_id(self):
        self.fill_claude()
        before = tree(self.home)
        for sid in ("", SID[:-1], SID + "0", SID + "\n", "../" + SID[3:], "*" * 36, SID.replace("-", "/"), None, 5, [SID]):
            with self.subTest(sid=sid):
                self.assert_refused(erase.erase(dict(provider="claude", id=sid), self.home), "invalid")
        self.assert_refused(erase.erase(dict(provider="codebuddy", id=SID), self.home), "invalid")
        self.assert_refused(self.run_claude(dry="true"), "invalid")
        self.assertEqual(tree(self.home), before)

    def test_refuses_directory_that_is_not_real_at_any_level(self):
        levels = {"claude": ["", "projects", "file-history", "debug", "session-env", "tasks", "teams", "projects/-sample"],
                  "codex": ["", "shell_snapshots", "generated_images"]}
        for provider, names in levels.items():
            for name in names:
                with self.subTest(provider=provider, level=name):
                    self.home, outside = self.folder(), self.folder()
                    self.claude, self.codex = self.home / ".claude", self.home / ".codex"
                    self.fill_claude() if provider == "claude" else self.fill_codex()
                    level = self.home / ("." + provider) / name
                    level.rename(outside / "moved")
                    level.symlink_to(outside / "moved", target_is_directory=True)
                    before = tree(self.home), tree(outside)
                    result = self.run_claude() if provider == "claude" else self.run_codex()
                    self.assert_refused(result, "outside")
                    self.assertEqual((tree(self.home), tree(outside)), before)

    # Prompt history

    def test_prompts_removes_target_lines_keeps_others_and_unparsable(self):
        keep = [json.dumps(dict(sessionId=OTHER, display="mentions " + SID)).encode() + b"\r\n",
                b"{broken " + SID.encode() + b"\n", b"\xff\xfe\n", b"\n", b"[1]\n", b'"text"\n',
                json.dumps(dict(session_id=SID)).encode() + b"\n",
                '{"sessionId": "x",  "display": "两个 空格\u2028"}'.encode()]
        drop = json.dumps(dict(sessionId=SID, display="drop")).encode() + b"\n"
        path = self.put(self.claude / "history.jsonl")
        path.write_bytes(drop + drop.join(keep))
        if os.name != "nt":
            path.chmod(0o640)
        self.assertEqual(self.forget(), "removed")
        self.assertEqual(path.read_bytes(), b"".join(keep))
        if os.name != "nt":
            self.assertEqual(path.stat().st_mode & 0o777, 0o640)

    def test_prompts_failure_keeps_ok_true(self):
        self.fill_claude()
        with patch.object(erase.os, "replace", side_effect=PermissionError):
            result = self.run_claude()
        self.assertTrue(result["ok"])
        self.assertEqual((result["failed"], result["prompts"]), (["prompts"], "error"))
        self.assertEqual(result["done"], CLAUDE_ITEMS[:-1])
        self.assertFalse((self.project / (SID + ".jsonl")).exists())
        again = self.run_claude()
        self.assertEqual((again["ok"], again["failed"], again["prompts"]), (True, [], "removed"))

    def test_prompts_not_regular_is_reported_and_unchanged(self):
        self.fill_claude()
        target = self.folder() / "history.jsonl"
        self.history.replace(target)
        self.history.symlink_to(target)
        before = target.read_bytes()
        result = self.run_claude()
        self.assertEqual((result["ok"], result["failed"], result["prompts"]), (True, ["prompts"], "not-regular"))
        self.assertTrue(self.history.is_symlink())
        self.assertEqual(target.read_bytes(), before)

    def appending(self, path, times):
        """Append one line from another session right after each of the first reads."""
        read, count = Path.read_bytes, []

        def read_bytes(target):
            data = read(target)
            if target == path:
                count.append(1)
                if len(count) <= times:
                    with open(path, "ab") as stream:
                        stream.write(json.dumps(dict(sessionId=OTHER, display="late %d" % len(count))).encode() + b"\n")
            return data
        return patch.object(Path, "read_bytes", read_bytes), count

    def test_prompts_retries_when_file_changes_then_reports_changing(self):
        path = self.prompts(self.claude, "sessionId")
        hook, reads = self.appending(path, 2)
        with hook:
            self.assertEqual(self.forget(), "removed")
        self.assertEqual(len(reads), 3)
        self.assertNotIn(SID.encode(), path.read_bytes())
        self.assertIn(b"late 2", path.read_bytes())
        path = self.prompts(self.claude, "sessionId")
        hook, reads = self.appending(path, 99)
        with hook:
            self.assertEqual(self.forget(), "changing")
        self.assertEqual(len(reads), 3)
        self.assertTrue(path.read_bytes().startswith("".join(self.lines).encode()))
        self.assert_no_temp(self.claude)

    def test_prompts_gives_up_on_held_lock_without_touching_lock_or_temp(self):
        path = self.prompts(self.claude, "sessionId")
        lock = self.put(self.claude / "history.jsonl.erase.lock", "")
        temp = self.put(self.claude / "history.jsonl.erase.tmp", "belongs to the holder")
        self.hold_lock(self.claude)
        before = [(p.stat().st_mtime_ns, p.stat().st_size, p.stat().st_ino) for p in (path, lock, temp)]
        self.assertEqual(erase.LOCK_WAIT, 5)
        with patch.object(erase, "LOCK_WAIT", 0.5):
            self.assertEqual(self.forget(), "busy")
        self.assertEqual([(p.stat().st_mtime_ns, p.stat().st_size, p.stat().st_ino) for p in (path, lock, temp)], before)
        self.assertEqual(temp.read_bytes(), b"belongs to the holder")

    def test_prompts_lock_is_free_after_holder_exits(self):
        path = self.prompts(self.claude, "sessionId")
        holder = self.hold_lock(self.claude)
        with patch.object(erase, "LOCK_WAIT", 0):
            self.assertEqual(self.forget(), "busy")
        holder.kill()
        holder.wait()
        self.assertEqual(self.forget(), "removed")
        self.assertEqual(path.read_bytes(), self.kept)

    def test_prompts_leaves_no_temp_file_and_keeps_lock_file(self):
        self.prompts(self.claude, "sessionId")
        self.put(self.claude / "history.jsonl.erase.tmp", "left by a crash")
        for expected in ("removed", "none"):
            self.assertEqual(self.forget(), expected)
            self.assert_no_temp(self.claude)
            self.assertEqual((self.claude / "history.jsonl.erase.lock").read_bytes(), b"")

    def test_prompts_detects_append_made_after_the_first_stat(self):
        path = self.prompts(self.claude, "sessionId")
        hook, reads = self.appending(path, 1)
        with hook:
            self.assertEqual(self.forget(), "removed")
        self.assertEqual(len(reads), 2)
        self.assertEqual(path.read_bytes(), self.kept + json.dumps(dict(sessionId=OTHER, display="late 1")).encode() + b"\n")

    def test_prompts_replace_failure_reports_error(self):
        path = self.prompts(self.claude, "sessionId")
        with patch.object(erase.os, "replace", side_effect=PermissionError):
            self.assertEqual(self.run_claude()["prompts"], "error")
        self.assertEqual(path.read_bytes(), "".join(self.lines).encode())
        self.assert_no_temp(self.claude)

    # Open sessions

    def test_refuses_live_claude_pid(self):
        self.fill_claude()
        record = self.claude / "sessions/1.json"
        self.put(self.claude / "sessions/0.json", "{no process has this pid")
        self.put(record, json.dumps(dict(sessionId=SID, pid=os.getpid())))
        before = tree(self.home)
        self.assert_refused(self.run_claude(), "live")
        self.assertEqual(tree(self.home), before)
        self.assert_refused(erase.erase(dict(provider="claude", id=SID.upper()), self.home), "live")
        ended = int(subprocess.check_output([sys.executable, "-c", "import os; print(os.getpid())"]))
        self.put(record, json.dumps(dict(sessionId=SID, pid=ended)))
        self.put(self.claude / "sessions/2.json", json.dumps(dict(sessionId=OTHER, pid=os.getpid())))
        self.assertTrue(self.run_claude()["ok"])

    def test_unparsable_claude_pid_file_with_live_pid_is_live(self):
        self.fill_claude()
        record = self.claude / "sessions" / (str(os.getpid()) + ".json")
        for text in ("", '{"pid":%d,"sessionId":"%s' % (os.getpid(), SID[:9])):
            self.put(record, text)
            before = tree(self.home)
            self.assert_refused(self.run_claude(), "live")
            self.assertEqual(tree(self.home), before)
        record.unlink()
        ended = int(subprocess.check_output([sys.executable, "-c", "import os; print(os.getpid())"]))
        self.put(self.claude / "sessions" / (str(ended) + ".json"), "{half written")
        self.put(self.claude / "sessions/notes.json", "{not named after a process")
        self.assertTrue(self.run_claude()["ok"])

    def test_refuses_recent_write_for_claude_and_codex(self):
        self.fill_claude()
        self.put(self.project / (SID + ".jsonl"), age=2)
        before = tree(self.claude)
        self.assert_refused(self.run_claude(), "live")
        self.assertEqual(tree(self.claude), before)
        self.put(self.project / (SID + ".jsonl"), age=30)
        self.assertTrue(self.run_claude()["ok"])
        self.fill_codex()
        for archived in (False, True):
            path = self.rollout(SID, archived=archived, age=2)
            before = tree(self.codex)
            self.assert_refused(self.run_codex(), "live")
            self.assertEqual((tree(self.codex), [call["step"] for call in self.calls()]), (before, ["help"]))
            self.rollout(SID, archived=archived, age=30)
            self.assertTrue(path.is_file())
        self.rollout(OTHER, age=2)
        self.assertTrue(self.run_codex()["ok"])

    def test_codex_session_held_open_by_a_process_is_live(self):
        self.fill_codex()
        for archived in (False, True):
            path = self.rollout(SID, archived=archived)
            self.opened = {path}
            before = tree(self.home)
            self.assert_refused(self.run_codex(), "live")
            self.assertEqual((tree(self.home), [call["step"] for call in self.calls()]), (before, ["help"]))
        self.opened = {self.rollout(OTHER)}
        self.assertTrue(self.run_codex()["ok"])
        # The lookup itself.
        with patch.object(erase.subprocess, "run") as run, patch.object(erase.shutil, "which", return_value="lsof"):
            run.return_value = subprocess.CompletedProcess([], 0, b"4321\n", b"")
            self.assertTrue(IS_OPEN(path, windows=False, proc=self.home / "no proc"))
            run.return_value = subprocess.CompletedProcess([], 0, b"lsof: WARNING: can't stat() nfs file system\n", b"")
            self.assertFalse(IS_OPEN(path, windows=False, proc=self.home / "no proc"), "Only process ids count")
            self.assertEqual(run.call_args[0][0][1:], ["-t", "--", str(path)])
            self.assertEqual(run.call_args[1]["timeout"], 5)
            run.return_value = subprocess.CompletedProcess([], 1, b"", b"warning")
            self.assertFalse(IS_OPEN(path, windows=False, proc=self.home / "no proc"))
            for error in (FileNotFoundError(), subprocess.TimeoutExpired("lsof", 5)):
                run.side_effect = error
                self.assertFalse(IS_OPEN(path, windows=False, proc=self.home / "no proc"), "A lookup that fails never refuses")
            run.reset_mock()
            self.assertFalse(IS_OPEN(path, windows=True, proc=self.home / "no proc"))
            run.assert_not_called()
        if os.name == "nt":
            return
        # Linux without lsof: the links under /proc say what each process has open.
        proc = self.folder()
        (proc / "self").mkdir()
        for pid, target in (("12", self.home / "gone"), ("34", path)):
            (proc / pid / "fd").mkdir(parents=True)
            (proc / pid / "fd/3").symlink_to(target.resolve())
        with patch.object(erase.shutil, "which", return_value=None):
            self.assertTrue(IS_OPEN(path, windows=False, proc=proc))
            (proc / "34/fd/3").unlink()
            self.assertFalse(IS_OPEN(path, windows=False, proc=proc))
            self.assertFalse(IS_OPEN(path, windows=False, proc=proc / "missing"))

    def test_windows_liveness_never_calls_os_kill(self):
        row = b'"node.exe","4321","Console","1","90,000 K"\r\n'
        none = "信息: 没有运行的任务匹配指定标准。\r\n".encode("gbk")
        with patch.object(erase.os, "kill", side_effect=AssertionError("os.kill ends the process on Windows")) as kill, \
                patch.object(erase.subprocess, "run") as run:
            run.return_value = subprocess.CompletedProcess([], 0, row, b"")
            self.assertTrue(erase.alive(4321, windows=True))
            self.assertEqual(run.call_args[0][0][:3], ["tasklist", "/FI", "PID eq 4321"])
            self.assertEqual(run.call_args[1]["timeout"], 5)
            run.return_value = subprocess.CompletedProcess([], 0, none, b"")
            self.assertFalse(erase.alive(4321, windows=True))
            kill.assert_not_called()

    def test_liveness_unknown_counts_as_alive(self):
        with patch.object(erase.subprocess, "run") as run:
            for error in (FileNotFoundError(), subprocess.TimeoutExpired("tasklist", 5)):
                run.side_effect = error
                self.assertTrue(erase.alive(4321, windows=True))
            run.side_effect = None
            for code, text in ((1, b"ERROR: Access denied"), (0, b"")):
                run.return_value = subprocess.CompletedProcess([], code, text, b"")
                self.assertTrue(erase.alive(4321, windows=True))
        with patch.object(erase.os, "kill", side_effect=PermissionError):
            self.assertTrue(erase.alive(4321, windows=False))
        with patch.object(erase.os, "kill") as kill:
            for pid in (None, "4321", 0, -1, True, 1.5):
                self.assertTrue(erase.alive(pid, windows=False), pid)
            kill.assert_not_called()

    # Codex

    def test_codex_without_cli_touches_nothing(self):
        self.fill_codex()
        before = tree(self.home)
        with patch.object(erase.shutil, "which", return_value=None):
            self.assert_refused(erase.erase(dict(provider="codex", id=SID), self.home), "no-codex")
        self.assert_refused(erase.erase(dict(provider="codex", id=SID), self.home, [str(self.home / "missing")]), "no-codex")
        self.assert_refused(self.run_codex(help=dict(code=2)), "no-codex")
        self.assertEqual([call["step"] for call in self.calls()], ["help"])
        with patch.object(erase, "HELP_TIMEOUT", 0.2):
            self.assert_refused(self.run_codex(help=dict(sleep=5)), "no-codex")
        self.assertEqual(tree(self.home), before)

    def test_codex_runs_force_delete_with_pinned_home_and_removes_snapshots(self):
        self.fill_codex()
        with patch.dict(os.environ, CODEX_HOME=str(self.folder())):
            result = self.run_codex(force=dict(unlink=[str(self.main)]))
        self.assertEqual(result["done"], ["snapshots", "images", "thread", "prompts"])
        self.assertEqual([call["args"] for call in self.calls()], [["delete", "--help"], ["delete", "--force", SID]])
        self.assertEqual({call["home"] for call in self.calls()}, {str(self.codex)})
        self.assertEqual(self.calls()[1]["stdin"], "")
        self.assertFalse(self.snapshot.exists())
        self.assertTrue(self.other_snapshot.is_file())

    def test_codex_child_record_whose_id_differs_from_its_file_name_is_not_trusted(self):
        self.fill_codex()
        liar = self.put(self.codex / "sessions/2026/12/20" / ("rollout-2026-12-20T10-00-00-" + SID[:-4] + "beef.jsonl"),
                        json.dumps(dict(type="session_meta", payload=dict(
                            id=OTHER, source={"subagent": {"thread_spawn": {"parent_thread_id": SID}}}))) + "\n")
        # Before the delete it is skipped: another session's pictures are not removed on its word.
        self.assertTrue(self.run_codex()["ok"])
        self.assertTrue(self.other_images.is_file())
        # After a failed delete nobody can say whose it is, so the result is not reported as clean.
        self.fill_codex()
        result = self.run_codex(force=FAILED, probe=GONE)
        self.assertEqual((result["ok"], result["failed"]), (False, ["thread"]))
        self.assertIn(liar.name, result["error"])
        self.assertTrue(self.other_images.is_file())

    def test_codex_removes_image_folders_of_session_and_descendants(self):
        self.fill_codex()
        self.rollout(CHILD, SID)
        self.rollout(GRANDCHILD, CHILD, archived=True)
        self.rollout(SAME_PREFIX, OTHER)
        # None of these says who spawned it. The scan before the delete skips them.
        for number, text in enumerate(("", "[]\n", '{"type":"session_me', '{"id":"x"}\n')):
            self.put(self.codex / "sessions" / ("rollout-%d.jsonl" % number), text)
        # Neither id is usable here, and the file name must not become a path.
        self.put(self.codex / "sessions/...jsonl",
                 json.dumps(dict(payload=dict(
                     id="../sessions", source=dict(subagent=dict(thread_spawn=dict(parent_thread_id=SID)))))) + "\n")
        images = self.codex / "generated_images"
        mine = [self.images] + [self.put(images / sid / "ig_1.png").parent for sid in (CHILD, GRANDCHILD)]
        neighbor = self.put(images / SAME_PREFIX / "ig_1.png")
        result = self.run_codex(True)
        self.assertIn("images", result["done"])
        self.assertTrue(all(path.is_dir() for path in mine))
        result = self.run_codex()
        self.assertEqual((result["ok"], result["done"]), (True, ["snapshots", "images", "thread", "prompts"]))
        self.assertEqual([path for path in mine if path.exists()], [])
        self.assertTrue(neighbor.is_file())
        self.assertTrue(self.other_images.is_file())
        self.assertTrue(self.main.is_file(), "Rollouts belong to Codex")

    def test_codex_preflight_requires_force_in_help(self):
        self.fill_codex()
        before = tree(self.home)
        # A version without the subcommand prints its general help and exits 0.
        self.assert_refused(self.run_codex(help=dict(code=0, say="Usage: codex [OPTIONS] [PROMPT]")), "no-codex")
        self.assertEqual([call["step"] for call in self.calls()], ["help"])
        self.assertEqual(tree(self.home), before)

    def test_codex_exit_zero_is_done(self):
        self.fill_codex()
        result = self.run_codex(force=dict(code=0), probe=STILL)
        self.assertEqual((result["ok"], result["failed"], result["children"]), (True, [], []))
        self.assertNotIn("probe", [call["step"] for call in self.calls()])

    def test_codex_removes_prompt_lines(self):
        self.fill_codex()
        self.assertEqual(self.run_codex()["prompts"], "removed")
        self.assertEqual(self.history.read_bytes(), self.kept)

    def test_codex_abnormal_exit_with_leftover_child_rollout_fails_and_lists_children(self):
        self.fill_codex()
        self.rollout(CHILD, SID)
        self.rollout(GRANDCHILD, CHILD, archived=True)
        self.rollout(SAME_PREFIX, OTHER)
        result = self.run_codex(force=dict(FAILED, unlink=[str(self.main)]), probe=GONE)
        self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, ["thread"], "skipped"))
        self.assertEqual(result["children"], [CHILD, GRANDCHILD])
        self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())

    def test_codex_leftover_found_by_prescan_even_when_its_parent_rollout_is_gone(self):
        self.fill_codex()
        child = self.rollout(CHILD, SID)
        grandchild = self.rollout(GRANDCHILD, CHILD, archived=True)
        result = self.run_codex(force=dict(FAILED, unlink=[str(self.main), str(child)]), probe=GONE)
        self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, ["thread"], "skipped"))
        self.assertEqual(result["children"], [GRANDCHILD])
        # Descendants that are gone from disk are not reported.
        self.fill_codex()
        self.rollout(CHILD, SID)
        result = self.run_codex(force=dict(FAILED, unlink=[str(self.main), str(child), str(grandchild)]), probe=GONE)
        self.assertEqual((result["ok"], result["children"]), (True, []))

    def test_codex_unparsable_rollout_on_abnormal_path_fails_and_names_the_file(self):
        self.fill_codex()
        broken = self.put(self.rollout(GRANDCHILD), "")
        result = self.run_codex(force=FAILED, probe=GONE)
        self.assertEqual((result["ok"], result["failed"], result["children"]), (False, ["thread"], []))
        self.rollout(CHILD, SID)
        for text in ("", "\n", '{"type":"session_me', "[]\n", '{"payload":1}\n', '{"payload":{"source":"cli"}}\n',
                     '{"payload":{"id":5}}\n', '{"timestamp":"2025-01-01"}\n', '{"id":5}\n'):
            with self.subTest(text=text):
                self.put(broken, text)
                result = self.run_codex(force=FAILED, probe=GONE)
                self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, ["thread"], "skipped"))
                self.assertIn(broken.name, result["error"])
                self.assertEqual(result["children"], [CHILD], "Known leftovers are still listed")
        self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())
        # Files that vanish during the scan prove nothing either way.
        gone = [self.codex / "sessions/gone.jsonl"]
        with patch.object(erase, "rollouts", side_effect=lambda base: iter(gone)):
            self.assertTrue(self.run_codex(force=FAILED, probe=GONE)["ok"])

    def test_codex_old_format_rollout_without_payload_is_not_a_child(self):
        self.fill_codex()
        self.main.unlink()
        # Early Codex versions wrote the session id at the top level, before sub-agents existed.
        self.put(self.rollout(GRANDCHILD), '{"id":"%s","timestamp":"2025-01-01T00:00:00Z"}\n' % GRANDCHILD)
        result = self.run_codex(force=FAILED, probe=GONE)
        self.assertEqual((result["ok"], result["failed"], result["children"]), (True, [], []))

    def test_codex_probe_not_found_but_main_rollout_still_there_fails(self):
        self.fill_codex()
        result = self.run_codex(force=FAILED, probe=GONE)
        self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, ["thread"], "skipped"))
        self.assertIn(self.main.name, result["error"])
        self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())

    def test_codex_nonzero_then_probe_not_found_is_done(self):
        self.fill_codex()
        self.main.unlink()
        self.rollout(CHILD, OTHER)
        result = self.run_codex(force=FAILED, probe=GONE)
        self.assertEqual((result["ok"], result["failed"], result["children"], result["prompts"]), (True, [], [], "removed"))
        self.assertEqual([call["args"] for call in self.calls()][1:], [["delete", "--force", SID], ["delete", SID]])

    def test_codex_nonzero_then_probe_still_there_fails(self):
        self.fill_codex()
        self.main.unlink()
        for probe in (STILL, dict(code=1, say="Error: something else"), dict(code=0)):
            result = self.run_codex(force=FAILED, probe=probe)
            self.assertEqual((result["ok"], result["failed"], result["prompts"], result["children"]),
                             (False, ["thread"], "skipped", []))
        self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())

    def test_codex_timeout_then_probe_decides(self):
        self.fill_codex()
        with patch.object(erase, "FORCE_TIMEOUT", 3):
            started = time.monotonic()
            result = self.run_codex(force=dict(sleep=20), probe=STILL)
            self.assertLess(time.monotonic() - started, 15)
            self.assertEqual((result["ok"], result["failed"]), (False, ["thread"]))
            self.assertEqual([call["step"] for call in self.calls()], ["help", "force", "probe"])
            # Codex did finish in the end: the session's own rollout is gone as well.
            self.main.unlink()
            self.assertTrue(self.run_codex(force=dict(sleep=20), probe=GONE)["ok"])
            self.main = self.rollout(SID)
        with patch.object(erase, "PROBE_TIMEOUT", 3):
            result = self.run_codex(force=FAILED, probe=dict(GONE, sleep=20))
            self.assertEqual((result["ok"], result["failed"]), (False, ["thread"]), "A probe that hangs proves nothing")

    # Hardening

    def test_directory_where_a_file_is_expected_is_not_removed(self):
        def folder_at(path):
            if path.exists():
                path.unlink()
            inner = self.put(path / "keep.txt")
            when = time.time() - 3600
            os.utime(path, (when, when))
            return inner
        for path, item in ((self.claude / "debug" / (SID + ".txt"), "debug"),
                           (self.project / (SID + ".jsonl"), "transcript")):
            with self.subTest(item=item):
                self.fill_claude()
                inner = folder_at(path)
                result = self.run_claude()
                self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, [item], "skipped"))
                self.assertIn(path.name, result["error"])
                self.assertEqual(inner.read_bytes(), b"x")
                shutil.rmtree(path)
        with self.subTest(item="prompts"):
            self.fill_claude()
            temp = self.claude / "history.jsonl.erase.tmp"
            inner = folder_at(temp)
            result = self.run_claude()
            self.assertEqual((result["ok"], result["failed"], result["prompts"]), (True, ["prompts"], "error"))
            self.assertIn(temp.name, result["error"])
            self.assertEqual(inner.read_bytes(), b"x")
            self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())
        with self.subTest(item="snapshots"):
            self.fill_codex()
            inner = folder_at(self.snapshot)
            result = self.run_codex()
            self.assertEqual((result["ok"], result["failed"]), (False, ["snapshots"]))
            self.assertIn(self.snapshot.name, result["error"])
            self.assertEqual(inner.read_bytes(), b"x")

    def test_parent_swapped_for_a_link_after_preflight_is_not_followed(self):
        def swap(folder, outside):
            folder.rename(self.folder() / "moved")
            folder.symlink_to(outside, target_is_directory=True)
        for provider, name, items in (("claude", "file-history", ["file-history"]), ("claude", "projects/-sample", ["sidecar"]),
                                      ("claude", "debug", ["debug"]), ("codex", "generated_images", ["images"])):
            with self.subTest(level=name):
                self.home, outside = self.folder(), self.folder()
                self.claude, self.codex = self.home / ".claude", self.home / ".codex"
                self.fill_claude() if provider == "claude" else self.fill_codex()
                self.put(outside / SID / "keep.txt")
                self.put(outside / (SID + ".txt"))
                before = tree(outside)
                level = self.home / ("." + provider) / name
                with patch.object(erase, "is_live", side_effect=lambda *_: swap(level, outside)):
                    result = self.run_claude() if provider == "claude" else self.run_codex()
                self.assertEqual((result["ok"], result["failed"], result["prompts"]), (False, items, "skipped"))
                self.assertTrue(result["error"])
                self.assertEqual(tree(outside), before)
        # The home itself, right before the last stage: no lock file is created out there either.
        with self.subTest(level="home"):
            self.home, outside = self.folder(), self.folder()
            self.claude = self.home / ".claude"
            self.fill_claude()
            self.prompts(outside, "sessionId")
            before, forget = tree(outside), erase.forget_prompts

            def late(*args):
                swap(self.claude, outside)
                return forget(*args)
            with patch.object(erase, "forget_prompts", late):
                result = self.run_claude()
            self.assertEqual((result["ok"], result["failed"], result["prompts"]), (True, ["prompts"], "error"))
            self.assertEqual(tree(outside), before)

    def test_lock_file_that_is_a_link_is_not_followed(self):
        lock = self.claude / "history.jsonl.erase.lock"
        outside = self.put(self.folder() / "file.txt")
        for target in (self.claude / "history.jsonl.erase.tmp", self.project / (SID + ".jsonl"), outside, None):
            with self.subTest(target=target):
                self.fill_claude()
                if target:
                    lock.symlink_to(target)
                else:
                    lock.mkdir()
                result = self.run_claude()
                self.assertEqual((result["ok"], result["failed"], result["prompts"]), (True, ["prompts"], "not-regular"))
                self.assertIn(lock.name, result["error"])
                self.assertEqual(self.history.read_bytes(), "".join(self.lines).encode())
                self.assertFalse((self.project / (SID + ".jsonl")).exists())
                self.assert_no_temp(self.claude)
                self.assertEqual(outside.read_bytes(), b"x")
                lock.unlink() if target else lock.rmdir()
        # A link that shows up between the look and the open.
        if hasattr(os, "O_NOFOLLOW"):
            self.fill_claude()
            lock.symlink_to(self.claude / "elsewhere")
            info = erase.info
            with patch.object(erase, "info", lambda path: None if path == lock else info(path)):
                self.assertEqual(self.run_claude()["prompts"], "not-regular")
            self.assertFalse((self.claude / "elsewhere").exists())

    def test_liveness_is_the_last_preflight_step(self):
        self.fill_codex()
        before = tree(self.home)
        self.assert_refused(self.run_codex(help=dict(touch=[str(self.main)])), "live")
        self.assertEqual(tree(self.home), before)
        self.rollout(SID)
        spawned = erase.spawned

        def slow_scan(base):
            os.utime(self.main)
            return spawned(base)
        with patch.object(erase, "spawned", slow_scan):
            self.assert_refused(self.run_codex(), "live")
        self.assertEqual(tree(self.home), before)

    @unittest.skipUnless(hasattr(os, "mkfifo"), "needs named pipes")
    def test_fifo_in_place_of_a_record_does_not_block(self):
        def within(call):
            # A read that blocks would hang the suite. A daemon thread can be left behind.
            results = []
            thread = threading.Thread(target=lambda: results.append(call()), daemon=True)
            thread.start()
            thread.join(20)
            self.assertTrue(results, "Blocked or raised")
            return results[0]
        self.fill_claude()
        (self.claude / "sessions").mkdir()
        os.mkfifo(self.claude / "sessions" / (str(os.getpid()) + ".json"))
        os.mkfifo(self.claude / "sessions/1234.json")
        self.assertTrue(within(self.run_claude)["ok"])
        self.fill_codex()
        pipe = self.rollout(GRANDCHILD)
        pipe.unlink()
        os.mkfifo(pipe)
        self.assertTrue(within(self.run_codex)["ok"], "The scan before the delete skips it")
        self.main.unlink()
        result = within(lambda: self.run_codex(force=FAILED, probe=GONE))
        self.assertEqual((result["ok"], result["failed"]), (False, ["thread"]))
        self.assertIn(pipe.name, result["error"])

    def test_parent_is_read_only_from_the_fixed_field(self):
        link = dict(parent_thread_id=SID)
        for source in (dict(unrelated=link), link, dict(subagent=link), dict(subagent=dict(other=link)),
                       dict(thread_spawn=link), dict(subagent="review"), [link]):
            with self.subTest(source=source):
                self.fill_codex()
                self.put(self.rollout(OTHER), json.dumps(dict(payload=dict(id=OTHER, source=source, **link))) + "\n")
                self.assertTrue(self.run_codex()["ok"])
                self.assertTrue(self.other_images.is_file())
                self.main.unlink()
                result = self.run_codex(force=FAILED, probe=GONE)
                self.assertEqual((result["ok"], result["children"]), (True, []))

    def test_prefix_collision_counts_sidecar_and_file_history(self):
        for neighbor in (self.claude / "projects/-other" / SAME_PREFIX, self.project / SAME_PREFIX,
                         self.claude / "file-history" / SAME_PREFIX):
            with self.subTest(neighbor=neighbor):
                self.fill_claude()
                self.put(neighbor / "x")
                result = self.run_claude()
                self.assertEqual((result["ok"], result["failed"]), (True, []))
                self.assertTrue((self.claude / "tasks" / TEAM / "1.json").is_file())
                self.assertTrue((self.claude / "teams" / TEAM / "config.json").is_file())
                self.assertFalse((self.claude / "tasks" / SID).exists())
                self.assertTrue((neighbor / "x").is_file())
                shutil.rmtree(neighbor)

    def test_prompts_keep_non_standard_json_and_handle_huge_numbers(self):
        def line(sid, value):
            return ('{"sessionId":"%s","value":%s}\n' % (sid, value)).encode()
        huge = "9" * 5000
        keep = [line(SID, "NaN"), line(SID, "Infinity"), line(SID, "[-Infinity]"), line(OTHER, huge), line(OTHER, "1.0")]
        # An id written in upper case is the same session.
        drop = [line(SID, huge), line(SID, "-" + huge), line(SID, huge + ".5e" + huge), line(SID.upper(), "1")]
        path = self.put(self.claude / "history.jsonl")
        path.write_bytes(b"".join(drop + keep))
        self.assertEqual(self.run_claude()["prompts"], "removed")
        self.assertEqual(path.read_bytes(), b"".join(keep))
        self.assertEqual(self.run_claude()["prompts"], "none")

    def test_finds_files_whose_name_differs_only_in_case(self):
        # The names are looked up in the listing, so this holds on case-sensitive disks too.
        sid = "abcdef12-1234-1234-1234-123456789abc"
        child, upper = "abcdef13-1234-1234-1234-123456789abc", sid.upper()

        def run(provider):
            return erase.erase(dict(provider=provider, id=sid), self.home, self.fake() if provider == "codex" else None)
        mine = [self.put(self.project / (upper + ".jsonl")), self.put(self.project / upper / "x").parent,
                self.put(self.claude / "file-history" / upper / "x").parent, self.put(self.claude / "debug" / (upper + ".txt")),
                self.put(self.claude / "session-env" / upper / "x").parent, self.put(self.claude / "tasks" / upper / "x").parent,
                self.put(self.claude / "tasks/session-ABCDEF12/x").parent]
        record = self.put(self.claude / "sessions/1.json", json.dumps(dict(sessionId=upper, pid=os.getpid())))
        self.assert_refused(run("claude"), "live")
        record.unlink()
        self.assertTrue(run("claude")["ok"])
        self.assertEqual([path for path in mine if path.exists()], [])
        main = self.rollout(upper, age=2)
        self.assert_refused(run("codex"), "live")
        self.rollout(upper)
        self.rollout(child.upper(), upper)
        mine = [self.put(self.codex / "shell_snapshots" / (upper + ".1.sh"))]
        mine += [self.put(self.codex / "generated_images" / name / "x").parent for name in (upper, child.upper())]
        self.assertTrue(run("codex")["ok"])
        self.assertEqual([path for path in mine if path.exists()], [])
        self.assertTrue(main.is_file())

    def test_refuses_symlinked_codex_sessions_root(self):
        for name in ("sessions", "archived_sessions"):
            with self.subTest(level=name):
                self.home, outside = self.folder(), self.folder()
                self.codex = self.home / ".codex"
                self.fill_codex()
                self.rollout(OTHER, SID, archived=True)
                (self.codex / name).rename(outside / "moved")
                (self.codex / name).symlink_to(outside / "moved", target_is_directory=True)
                before = tree(self.home), tree(outside)
                self.assert_refused(self.run_codex(), "outside")
                self.assertEqual((tree(self.home), tree(outside), self.calls()), (*before, []))

    @unittest.skipIf(os.name == "nt", "no /proc on native Windows")
    def test_proc_scan_skips_one_unreadable_fd_not_the_process(self):
        path, proc = self.rollout(SID), self.folder()
        (proc / "34/fd").mkdir(parents=True)
        # Not a link, so reading it fails the way a descriptor that just closed does.
        (proc / "34/fd/3").write_text("")
        (proc / "34/fd/4").symlink_to(path.resolve())
        listdir = os.listdir
        with patch.object(erase.shutil, "which", return_value=None), \
                patch.object(erase.os, "listdir", lambda folder: sorted(listdir(folder))):
            self.assertTrue(IS_OPEN(path, windows=False, proc=proc))

    # Protocol

    def test_dry_changes_nothing_and_runs_no_force_delete(self):
        self.fill_claude()
        self.fill_codex()
        before = tree(self.home)
        result = self.run_claude(dry=True)
        self.assertEqual(result, dict(ok=False, done=CLAUDE_ITEMS, failed=[], prompts="skipped", children=[], error=None, refused=None))
        result = self.run_codex(True)
        self.assertEqual((result["ok"], result["done"]), (False, ["snapshots", "images", "thread", "prompts"]))
        self.assertEqual([call["step"] for call in self.calls()], ["help"])
        self.assertEqual(tree(self.home), before)

    def test_second_run_is_noop(self):
        self.fill_claude()
        self.fill_codex()
        self.run_claude()
        self.run_codex(force=dict(unlink=[str(self.main)]))
        before = tree(self.home)
        for result in (self.run_claude(), self.run_codex(force=FAILED, probe=GONE)):
            self.assertEqual((result["ok"], result["failed"], result["prompts"]), (True, [], "none"))
        self.assertEqual(tree(self.home), before)

    def test_plain_argument_form_equals_json_request(self):
        def launch(home, *args):
            done = self.launch(home, *args)
            self.assertEqual((done.returncode, done.stderr), (0, b""))
            return json.loads(done.stdout)
        homes = [self.folder(), self.folder()]
        for home in homes:
            self.fill_claude(home)
        plain = launch(homes[0], "claude", SID)
        self.assertEqual(plain, launch(homes[1], json.dumps(dict(provider="claude", id=SID))))
        self.assertEqual((plain["ok"], plain["prompts"]), (True, "removed"))
        self.assertEqual(tree(homes[0]), tree(homes[1]))
        self.assertFalse((homes[0] / ".claude/projects/-sample" / (SID + ".jsonl")).exists())
        for args in ([], ["{"], ["{}"], ["claude"], ["claude", SID, "extra"], ["claude", "nope"]):
            self.assert_refused(launch(homes[0], *args), "invalid")


if __name__ == "__main__":
    unittest.main(verbosity=2)
