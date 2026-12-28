"""Coverage for the local Perch history reader. Only use synthetic records."""
from contextlib import closing
import datetime
import json
import os
import re
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import sqlite3

sys.path.insert(0, str(Path(sys.argv.pop(1)).resolve() / "mods/perch"))
import desk
import quota
import transcript
import wallpaper

SID = "12345678-1234-1234-1234-123456789abc"
NOW = 1797746400000
PROMPT = ("<command-message>note-flow</command-message>\n<command-name>/note-flow</command-name> "
          "<command-args>save this https://private.invalid/a token=abcdef</command-args>")
CMD = "<command-name>/model</command-name><command-message>model</command-message><command-args></command-args>"


class TestReader(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.log = self.home / ".claude/projects/sample" / (SID + ".jsonl")
        self.log.parent.mkdir(parents=True)
        self.record = dict(session_id=SID, provider="claude", transcript_path=str(self.log))
        self.cache = self.home / "claude-agent-state/rate-limits.json"
        self.cache.parent.mkdir()

    def append(self, content, role="user", **kw):
        row = dict(sessionId=SID, type=role, message=dict(content=content), timestamp=NOW)
        row.update(kw)
        with self.log.open("a") as fp:
            fp.write(json.dumps(row) + "\n")

    def test_document_links_are_local_and_unambiguous(self):
        folder = self.home / "workspace/notes"
        folder.mkdir(parents=True)
        self.record["cwd"] = str(folder)
        self.append("read files")
        doc = folder / "笔记 流程.md"
        remote = self.home / ".ssh/private.md"
        remote.parent.mkdir()
        remote.touch()
        (folder / "shortcut.md").symlink_to(remote)
        for name in [doc.name, "same.md", "also/same.md", ".env", "secret.json", "run.command"]:
            target = folder / name
            target.parent.mkdir(exist_ok=True)
            target.touch()
        paths = [doc.name, "same.md", "also/same.md", "gone.txt", "shortcut.md",
                 str(remote), ".env", "secret.json", "run.command", "https://invalid/page.md"]
        self.append([dict(type="tool_use", name="Read", input={"file_path":v}) for v in paths], "assistant")
        result = desk.summary(self.record, self.home)
        turn = result["timeline"][0]
        self.assertEqual(list(turn["links"]), [doc.name])
        self.assertNotIn(str(self.home), json.dumps(result))
        handle = turn["links"][doc.name]
        self.assertEqual(desk.reference(self.record,self.home,handle), str(doc.resolve()))
        self.assertIsNone(desk.reference(self.record,self.home,"wrong"))
        doc.unlink()
        self.assertIsNone(desk.reference(self.record,self.home,handle))


    def test_editor_launch_failures(self):
        req = {"mode":"open","id":SID,"handle":"test"}
        with patch.object(desk, "reference", return_value="sample.md"), \
             patch("shutil.which", return_value="editor"), patch("subprocess.Popen") as launch:
            launch.return_value.wait.return_value = 1
            self.assertTrue(desk.snapshot(req, self.home).get("error"))

    def test_local_backgrounds(self):
        target = self.home / "profile/backgrounds"
        file = self.home / "夏 夜 & moon.png"
        source = next((Path(wallpaper.__file__).parent / "lands").glob("*.png"))
        file.write_bytes(source.read_bytes())
        result = wallpaper.import_image(file, target)
        installed = target.parent / result["path"]
        self.assertGreater(result["ratio"], 0)
        self.assertEqual(file.read_bytes(), installed.read_bytes())
        self.assertEqual(wallpaper.import_image(installed, target), result)
        for invalid in (b"", b"not-an-image", b"\xff\xd8\xff\xd9", file.read_bytes()[:-9]):
            file.write_bytes(invalid)
            with self.assertRaises(ValueError):
                wallpaper.import_image(file, target)
        self.assertEqual(list(target.iterdir()), [installed])

    def test_cross_platform_sanitization(self):
        self.assertNotIn("private", transcript.clean(r"check C:\Users\private\demo.txt"))
        self.assertNotIn("private", transcript.clean(r"check \\server\share\private\note.md"))
        folder = self.home / "repo"
        folder.mkdir()
        for name in (".ssh/notes.md", ".env.local/config.json", ".git/info.txt"):
            f = folder / name
            f.parent.mkdir()
            f.touch()
            self.assertIsNone(desk.document(str(f), str(folder), self.home))
        local = folder / "readme.md"
        local.touch()
        self.assertIsNone(desk.document(str(local), local.anchor, self.home))
        self.assertTrue(desk.owned(local), "A new file should match the process user or token's default owner")
        self.assertEqual(desk.document("readme.md", str(folder), self.home), str(local.resolve()))
        with patch.object(desk, "owned", return_value=False):
            self.assertIsNone(desk.document("readme.md", str(folder), self.home))
        if os.name == "nt":
            self.assertIsNone(desk.document(r"\\server\share\file.md", str(folder), self.home))
            self.assertIsNone(desk.document("readme.md:stream.md", str(folder), self.home))

    def test_cli_indices_and_project_boundaries(self):
        folder = self.home / "Projects" / "Example"
        folder.mkdir(parents=True)
        cdir = self.home / ".claude/projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(folder))
        cdir.mkdir()
        self.log = cdir / (SID + ".jsonl")
        self.append("question")
        self.append("answer", "assistant")
        history = dict(sessionId=SID, project=str(folder), timestamp=42, display="question")
        (self.home/".claude/history.jsonl").write_text(json.dumps(history))
        other = "22345678-1234-1234-1234-123456789abc"
        path = self.home / ".codex/sessions" / ("rollout-" + other + ".jsonl")
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(dict(type="session_meta", payload=dict(id=other)))+"\n"+"".join(
            json.dumps(dict(type="response_item", payload=dict(type="message", role=r, content=m)))+"\n"
            for r,m in [("user", "question"), ("assistant", "answer")]))
        with closing(sqlite3.connect(self.home/".codex/state_5.sqlite")) as conn, conn:
            conn.execute("CREATE TABLE threads(id,rollout_path,updated_at,cwd,title,model,source,has_user_event,archived)")
            conn.execute("INSERT INTO threads VALUES(?,?,?,?,?,?,'cli',1,0)", (other,str(path),41,str(folder),"question","demo"))
        conn.close()
        for key in (SID,other):
            page=desk.snapshot(dict(mode='history',id=key),self.home)
            self.assertEqual(len(page['history']),2)
            self.assertEqual(page['detail']['key'],key)
            self.assertEqual(page['detail']['timeline'][0]['prompt'],'question')
            self.assertEqual(page['detail']['timeline'][0]['reply'],'answer')
        self.assertNotIn('history',desk.snapshot(dict(mode='live'),self.home))
        task=self.home/'.claude/tasks'/SID/'1.json'
        task.parent.mkdir(parents=True)
        task.write_text(json.dumps(dict(subject="local plan",status="pending")))
        self.assertEqual(desk.project_tasks(self.home,SID)[0]['text'],"local plan")
        stray=self.home/'sibling.md'
        stray.touch()
        self.assertIsNone(desk.document(str(stray),str(folder),self.home))

    def test_skill_and_noise(self):
        self.append(CMD)
        self.append(PROMPT, isMeta=True)
        self.append(PROMPT, isSidechain=True)
        self.append(PROMPT, isCompactSummary=True)
        self.append("<command-message>hidden</command-message>")
        self.append("<local-command-stdout>noise</local-command-stdout>")
        self.append([dict(type="text", text=PROMPT)])
        self.append([dict(type="tool_result", content="private")])
        self.append("saved", "assistant")
        d = desk.summary(self.record, self.home)
        self.assertEqual(len(d["timeline"]), 1)
        item = d["timeline"][0]
        self.assertEqual(item["prompt"], "/note-flow save this https://private.invalid/a [hidden]")
        self.assertEqual(item["reply"], "saved")

    def test_public_article_reference_only(self):
        url = "https://mp.weixin.qq.com/s/AbcdeF01GHIJk_lmn-2345"
        raw = url + "?token=secret#private"
        self.append(PROMPT.replace("save this https://private.invalid/a token=abcdef", raw))
        self.assertEqual(desk.summary(self.record, self.home)["timeline"][0]["prompt"], "/note-flow " + url)
        self.assertEqual(transcript._skill("note-flow", url), "/note-flow " + url)
        for bad in [url.replace(".com/", ".com.invalid/"), url + "/secret", url + " token=secret",
                    url.replace("https:", "http:"), url.replace("mp.", "user@mp."), url[:-1]]:
            result = transcript._skill("note-flow", bad)
            self.assertIn("[hidden]", result)
            self.assertNotIn("https", result)
            self.assertNotIn("secret", result)
        self.assertEqual(transcript.clean(url), "[hidden]")
        # In the timeline a link is readable, but never with its login, a parameter's value or a credential.
        whole = lambda args: transcript._skill("note-flow", args, True)
        self.assertEqual(whole(url + " token=secret"), "/note-flow " + url + " [hidden]")
        self.assertEqual(whole(url.replace("mp.", "user:pw@mp.")), "/note-flow [hidden]")
        self.assertEqual(whole(url.replace("https:", "http:") + "?a=1&b=2"), "/note-flow [hidden]")
        self.assertEqual(whole(url.replace("https:", "http:")), "/note-flow " + url.replace("https:", "http:"))
        self.assertEqual(whole(raw), "/note-flow " + url)

    def test_large_tail_and_card_limit(self):
        self.append("first request")
        for _ in range(7):
            self.append([dict(type="tool_result", content="x" * 1048576)])
        self.append("done", "assistant", uuid="m", message=dict(content="done", usage=dict(output_tokens=11)))
        before = desk.summary(self.record, self.home, False)
        self.assertNotIn("timeline", before)
        self.assertEqual(before["tokens"], 11)
        info = desk.summary(self.record, self.home)
        self.assertEqual([(t["prompt"], t["reply"]) for t in info["timeline"]], [("first request","done")])
        self.assertEqual(info["tokens"], 11)
        self.assertFalse(info["partial"])
        self.assertTrue(desk.summary(self.record, self.home, previous=info["stamp"])["unchanged"])

    def claude_sessions(self, count):
        """Sessions typed into Claude, oldest first: one prompt each in the shared prompt history."""
        folder = self.home / "Projects" / "demo"
        folder.mkdir(parents=True, exist_ok=True)
        logs = self.home / ".claude/projects" / re.sub(r"[^a-zA-Z0-9]", "-", str(folder))
        logs.mkdir(parents=True, exist_ok=True)
        ids = [SID[:-2] + "%02d" % i for i in range(count)]
        lines = []
        for i, sid in enumerate(ids):
            (logs / (sid + ".jsonl")).write_text(json.dumps(dict(sessionId=sid, type="user", message=dict(content="q"), timestamp=NOW)) + "\n")
            lines.append(json.dumps(dict(sessionId=sid, display="request %02d" % i, project=str(folder), timestamp=NOW + i)) + "\n")
        return ids, lines, folder, logs

    def test_history_pages_searches_and_keeps_the_selection(self):
        ids, lines, _, _ = self.claude_sessions(6)
        (self.home / ".claude/history.jsonl").write_text("".join(lines))
        def listed(**kw):
            saved, _, issues, more = desk.history(self.home, **kw)
            self.assertEqual(issues, [])
            return [r["title"] for r in saved], more
        self.assertEqual(listed(), (["request %02d" % i for i in (5, 4, 3, 2, 1, 0)], 0))
        self.assertEqual(listed(count=2), (["request 05", "request 04"], 4))
        # The selected session stays listed when it is past the page.
        self.assertEqual(listed(count=2, keep=ids[1]), (["request 05", "request 04", "request 01"], 3))
        self.assertEqual(listed(count=2, keep="missing"), (["request 05", "request 04"], 4))
        # A search covers every session, not only the page: title, project, program name.
        self.assertEqual(listed(count=2, query="request 01"), (["request 01"], 0))
        self.assertEqual(listed(count=2, query="demo"), (["request 05", "request 04"], 4))
        self.assertEqual(listed(count=2, query="claude"), (["request 05", "request 04"], 4))
        self.assertEqual(listed(count=2, query="codex"), ([], 0))
        self.assertEqual(listed(count=2, query="request", keep=ids[0]), (["request 05", "request 04", "request 00"], 3))
        self.assertEqual(listed(count=2, query="request 05", keep=ids[0]), (["request 05"], 0))
        # The window's request reaches the same reader, and odd values fall back to the first page.
        out = desk.snapshot(dict(mode="history", count=2, query="  REQUEST 0  ", id=ids[2]), self.home)
        self.assertEqual(([r["title"] for r in out["history"]], out["more"], out["detail"]["key"]),
                         (["request 05", "request 04", "request 02"], 3, ids[2]))
        for odd in [dict(count="2"), dict(count=0), dict(count=-3), dict(count=True), dict(count=10 ** 9), dict(query=7), dict(query=None)]:
            out = desk.snapshot(dict(mode="history", **odd), self.home)
            self.assertEqual((len(out["history"]), out["more"]), (6, 0), odd)
        # A page count past the ceiling keeps the long list instead of falling back to the first page.
        with patch.object(desk, "PAGE", 2):
            self.assertEqual(len(desk.snapshot(dict(mode="history", count=10 ** 9), self.home)["history"]), 6)
            self.assertEqual(len(desk.snapshot(dict(mode="history", count="many"), self.home)["history"]), 2)

    def test_a_prompt_history_past_the_bound_says_what_is_left_out(self):
        ids, lines, _, _ = self.claude_sessions(3)
        (self.home / ".claude/history.jsonl").write_bytes("".join(lines).encode())
        listed = lambda: ([r["title"] for r in desk.history(self.home)[0]], desk.history(self.home)[2])
        self.assertEqual(listed(), (["request 02", "request 01", "request 00"], []))
        with patch.object(desk, "HISTORY_BYTES", len((lines[1] + lines[2]).encode())):
            self.assertEqual(listed(), (["request 02", "request 01"], ["Claude 输入历史太长，更早的会话没有列出"]))
            self.assertEqual(desk.snapshot(dict(mode="history"), self.home)["issues"], ["Claude 输入历史太长，更早的会话没有列出"])

    def test_history_reaches_past_the_newest_megabyte_and_48_threads(self):
        ids, lines, folder, _ = self.claude_sessions(1)
        filler = json.dumps(dict(sessionId="other", display="x" * 4096, project=str(self.home / "gone"), timestamp=NOW)) + "\n"
        (self.home / ".claude/history.jsonl").write_text(lines[0] + filler * 300)
        self.assertGreater((self.home / ".claude/history.jsonl").stat().st_size, 1024 * 1024)
        root = self.home / ".codex"
        (root / "sessions").mkdir(parents=True)
        with closing(sqlite3.connect(root / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,updated_at,cwd,title,model,source,has_user_event,archived)")
            for i in range(60):
                sid = SID[:-2] + "%02d" % (i + 20)
                path = root / "sessions" / ("rollout-" + sid + ".jsonl")
                path.write_text(json.dumps(dict(type="session_meta", payload=dict(id=sid))) + "\n")
                source, archived = ("exec", 0) if i == 0 else ("cli", 1) if i == 1 else ("cli", 0)
                db.execute("INSERT INTO threads VALUES(?,?,?,?,?,?,?,1,?)",
                           (sid, str(path), NOW // 1000 + i, str(folder), "thread %02d" % i, "gpt", source, archived))
        saved, _, issues, more = desk.history(self.home, count=100)
        self.assertEqual((issues, more), ([], 0))
        self.assertEqual(sorted(r["title"] for r in saved), sorted(["request 00"] + ["thread %02d" % i for i in range(2, 60)]))

    def test_timeline_text_is_whole_and_says_when_it_was_cut(self):
        ask = "第一行\n\n\n\n  第二行   带空格\t和制表符  \n看 /Users/demo/private/a.txt 和 https://example.invalid/x?ref=1"
        answer = "结论：可以。\n\n1. 先做甲\n2. 再做乙 token=abcdef\n" + "细节。" * 100
        self.append(ask)
        self.append(answer, "assistant")
        d = desk.summary(self.record, self.home)
        turn = d["timeline"][0]
        self.assertEqual(turn["prompt"], "第一行\n\n第二行 带空格 和制表符\n看 /Users/demo/private/a.txt 和 [hidden]")
        self.assertEqual(turn["reply"], "结论：可以。\n\n1. 先做甲\n2. 再做乙 [hidden]\n" + "细节。" * 100)
        self.assertEqual(d["last"], transcript.clean(answer))
        self.assertLessEqual(len(d["last"]), 140)
        self.assertEqual((d["more"], d["partial"]), (False, False))
        # Past the limit the text is cut, and the cut is stated with the original length.
        long = "很长的回答。" * 2000
        self.append("again")
        self.append(long, "assistant")
        reply = desk.summary(self.record, self.home)["timeline"][0]["reply"]
        self.assertEqual(reply, long[:transcript.REPLY_CHARS] + "\n…（已截断，原文 %d 字）" % len(long))
        self.assertEqual(transcript.passage(None, 10), "")
        self.assertEqual(transcript.passage("  short  ", 10), "short")
        # The cut never leaves the first half of a secret in view.
        secret = "ab " + " " * 30 + "sk-" + "A" * 30
        self.assertEqual(transcript.passage(secret, 10), "ab\n…（已截断，原文 %d 字）" % len(secret))
        # Text with no spaces at all, as in Chinese, still shows up to the limit.
        self.assertEqual(transcript.passage("x" * 50, 10), "x" * 10 + "\n…（已截断，原文 50 字）")
        long = "看日志：\n" + "字" * 20000
        self.assertEqual(transcript.passage(long, 3000), long[:3000] + "\n…（已截断，原文 %d 字）" % len(long))
        # So does the text before a link with parameters; what runs on after such a link goes with it.
        glued = "字" * 1000 + "https://h.invalid/x?a=1，" + "字" * 20000
        self.assertEqual(transcript.passage(glued, 3000), "字" * 1000 + "[hidden]")
        # The read stops at the end of a word, never inside one: a secret that lies across the read limit
        # is judged whole, whatever its length and whatever characters it holds.
        for whole, secret in [("sk-" + "Q" * 40, "QQ"), ("postgres://admin:" + "P" * 40 + "@db/x", "PP"), ("Bearer " + "T" * 40, "TT"),
                              ("postgres://us:" + "P" * 700 + "@db/x", "PP"), ("postgres://us:QQQQé" + "P" * 40 + "@db/x", "QQ")]:
            for before in (12, 3, 0):
                text = "x" * 2987 + " " * (12000 - 2987 - before) + whole + " tail"
                shown = transcript.passage(text, 3000)
                self.assertTrue(shown.startswith("x" * 2987), whole[:12])
                self.assertNotIn(secret, shown)
        # A marker is not cut in half either.
        self.assertEqual(transcript.passage("x" * 2995 + " tok" + "en=abc", 3000), "x" * 2995 + "\n…（已截断，原文 3005 字）")

    def test_timeline_shows_links_and_paths_and_hides_only_credentials(self):
        body = lambda text: transcript.passage(text, 2000)
        shown = ["改了 /Users/demo/workspace/app/src/A.java 第 26 行，还有 ~/notes/x.md 和 ./run.sh",
                 r"Windows 上是 C:\Users\demo\notes\a.md 和 \\server\share\b.md",
                 "分支 origin/main，导出 CSV/Excel，开关 on/off，100.64.0.0/10",
                 "见 [验收日志](https://github.com/demo/repo/actions/runs/12345)。",
                 "https://example.invalid/docs/guide#L10-L20，然后看 https://en.wikipedia.org/wiki/A_(b).",
                 "file:///Users/demo/a.txt 和 http://localhost:8080/docs",
                 # Words that only look like the triggers.
                 'max_tokens: 4096, "input_tokens": 123', "| password | 数据库密码 |", "token 的用法见文档",
                 "src/components/task-list-component.vue risk-assessment-report.md desk-tasks-and-notes-v1.json"]
        for text in shown:
            self.assertEqual(body(text), text)
        # A credential's name and a colon or an equals sign: the rest of that line goes, whatever its form.
        named = [("pass" + "word: hunter22 next\nnext line", "[hidden]\nnext line"),
                 ("ghp_" + "a" * 20 + " and api_" + "key = abc123 x", "[hidden] and [hidden]"),
                 ('{"pass' + 'word":"a\\"bPW"}', '{"[hidden]'),
                 ('{\\"pass' + 'word\\": \\"PW\\"}', '{\\"[hidden]'),
                 ("'pass" + "word' => 'PW'", "'[hidden]"),
                 ("pass" + "word: “a PW”", "[hidden]"),
                 ("tok" + 'en := "PW"', "[hidden]"), ("pass" + 'word == "PW"', "[hidden]"), ("tok" + "en：PW", "[hidden]"),
                 ("**pass" + "word**: PW", "**[hidden]"), ("- `tok" + "en`: PW 说明", "- `[hidden]"),
                 ("bearer access_tok" + "en: PW", "[hidden]"),
                 ("AWS_SECRET_ACCESS_" + "KEY=PW", "AWS_[hidden]"), ("secret" + "_key: PW", "[hidden]"), ("pass" + "wd=PW", "[hidden]"),
                 ("private_" + "key: PW", "[hidden]"), ("access_" + "key=PW", "[hidden]"), ("api" + "key=PW", "[hidden]"),
                 # A little punctuation, space or underscore may stand between the name and the sign.
                 ("TOK" + "EN ?= PW", "[hidden]"), ("pass" + 'word += "PW"', "[hidden]"), ("tok" + 'en ||= "PW"', "[hidden]"),
                 ("**Pass" + "word **: PW", "**[hidden]"), ("__pass" + "word__: PW", "__[hidden]"), ("pass" + "word＝PW", "[hidden]"),
                 # Nothing after the sign: the value is on the next line.
                 ("pass" + "word:\nPW next\nthird", "[hidden]\nthird"),
                 ("pass" + "word:\n\n\nPW after blank lines\nthird", "[hidden]\nthird"),
                 # Each name is its own trigger, also when an earlier one has already taken the line.
                 ("tok" + "en: abc, pass" + "word:\nPW", "[hidden]"), ("tok" + "en=abc pass" + "word:\nPW", "[hidden]"),
                 ("sec" + "ret:\n  tok" + "en:\n    PW\nnext", "[hidden]\nnext"),
                 # Columns aligned with any number of spaces. A no-break or a full-width space is a space too.
                 ("pass" + "word             = PW", "[hidden]"), ("tok" + "en\t\t: PW", "[hidden]"),
                 ("pass" + "word\u3000: PW", "[hidden]"), ("pass" + "word\u00a0= PW", "[hidden]"), ("tok" + "en\u2003\u2003：PW", "[hidden]"),
                 ('{"url":"https://h.invalid/x?a=1","pass' + 'word":"correct horse PW"}', '{"url":"[hidden]')]
        tokens = [("key sk-" + "A" * 20 + " end", "key [hidden] end"),
                  ("key: sk-" + "a" * 16 + ", (sk-" + "b" * 16 + ")", "key: [hidden], ([hidden])"),
                  ("Authorization: Bearer abcdef123456", "Authorization: [hidden]"),
                  ("Authorization: Bearer abcdefgh+PW/TAIL== next", "Authorization: [hidden] next"),
                  ("Bearer 12|abcdefghPW", "[hidden]"),
                  ("use Bearer Authorization:Bearer PW12345678", "use [hidden]"), ("Authorization: Bearer\nPW12345678 next", "Authorization: [hidden] next"),
                  ("sk-" + "a" * 12 + "-Bearer PW12345678", "[hidden]"),
                  # A key that runs straight into a prefixed token: each is found on its own.
                  ("sk-" + "a" * 12 + "gh" + "p_" + "a" * 8 + "/PW", "[hidden]"), ("SK-" + "a" * 12 + "xo" + "xb-" + "a" * 8 + "=PW~x", "[hidden]"),
                  ("github_" + "pat_" + "A" * 10 + "PW end", "[hidden] end"), ("ghs_" + "A" * 6 + "PW end", "[hidden] end"),
                  ("xa" + "pp-1-A0123456789-abcdef and xo" + "xe-1-abcdefghijk", "[hidden] and [hidden]")]
        # A link with a login or parameters goes as a whole, up to the next whitespace.
        links = [("open https://u:PW@host.invalid/a/b?id=7#frag，再试 之后", "open [hidden] 之后"),
                 ("https://h.invalid/cb?name=张三&sig=PW 完", "[hidden] 完"),
                 ("https://oss.invalid/报告（终稿）.pdf?Signature=PW", "[hidden]"), ("https://h.invalid/it's.pdf?x=PW", "[hidden]"),
                 ("1.https://h.invalid/cb?sig=PW", "[hidden]"), ("HTTPS://user:PW@h.invalid/a", "[hidden]"),
                 ("com.googleusercontent.apps.1234567890-abcdefghijklmnopqrst://oauth2?code=PW", "[hidden]"),
                 ("https://h.invalid/p;jsessionid=PW/q", "[hidden]"), ("(https://host.invalid/q?a=(PW).", "([hidden]"),
                 ("postgres://admin:PW@db:5432/x", "[hidden]"), ("redis://:PW@r:6379", "[hidden]"),
                 ("postgres://admin:a/b@PW@db/x", "[hidden]"), ("postgres://admin:p#PW@db/x", "[hidden]"),
                 ("postgres://admin:p'PW@db/x", "[hidden]"), ("postgres://admin:12/PW@db", "[hidden]"),
                 ("jdbc:mysql://db.invalid/x?user=PW", "jdbc:[hidden]"),
                 ("https://h.invalid/x?PW", "[hidden]"), ("https://www.youtube.com/watch?v=PW", "[hidden]"),
                 # Another rule's match inside a link does not take the link's own trigger away.
                 ("postgres://admin:PW-sec" + "ret@[::1]:5432/x", "[hidden]"), ("https://PW:tok" + "en:@h.invalid/x", "[hidden]"),
                 ("https://h.invalid/PW;tok" + "en=abc", "[hidden]"),
                 # Hiding more than needed is accepted: an @ or an = anywhere in the link is enough.
                 ("https://www.npmjs.com/package/@types/node", "[hidden]"), ("s3://bucket/dt=2026-12-28/part-0.parquet", "[hidden]"),
                 ("见https://h.invalid，邮箱a@b.invalid", "见[hidden]")]
        for text, expected in named + tokens + links:
            self.assertEqual(body(text), expected)
            self.assertNotIn("PW", transcript.clean(text, 400))
        # Titles keep the stricter rule: every link and path stays hidden there.
        for text in shown[:6] + [t for t, _ in named + tokens + links]:
            title = transcript.clean(text, 400)
            self.assertNotIn("https", title); self.assertNotIn("/Users", title); self.assertNotIn("demo", title)
        self.assertEqual(transcript.clean("看 /Users/demo/a.txt token=abc", 140, False), "看 /Users/demo/a.txt [hidden]")
        self.assertEqual(transcript.clean("看 /Users/demo/a.txt token=abc"), "看 [hidden] [hidden]")
        self.assertEqual(transcript.clean("pass" + 'word="abc"PW tail'), "[hidden]")
        self.assertEqual(transcript.clean("pass" + "word:\nPW tail"), "[hidden]")
        # Text shown on one line turns its line breaks into spaces, so there a break before the sign is a space too.
        for text in ["pass" + "word\n= PW", "tok" + "en\r\n: PW tail", "api" + "key\n\n=PW", "sec" + "ret \n : PW x"]:
            self.assertNotIn("PW", transcript.clean(text))
            self.assertNotIn("PW", transcript.clean(text, 300, False))
        self.assertEqual(transcript.clean("/Users/demo/s" + "k-learn-pipeline-example.projectx/a"), "[hidden]")
        # A short form reads on to the end of the word at its limit too, in a title and in a question line.
        long = "x" + " " * 4070 + "postgres://us:" + "PW" * 30 + "@h.invalid/x tail"
        self.assertEqual((transcript.clean(long, 300, False), transcript.clean(long, 80)), ("x [hidden]", "x [hidden]"))
        # Long unbroken text and dense triggers are searched in one pass: this used to take seconds.
        started = time.perf_counter()
        for _ in range(10):
            transcript.passage("0123456789abcdef" * 1500, 6000)
        transcript.passage(("://" + "a" * 60) * 4000, 6000); transcript.passage("a://" * 60000, 6000); transcript.passage("token:" * 40000, 6000)
        transcript.passage("token:\n" * 40000, 6000); transcript.passage("bearer " * 40000, 6000); transcript.passage("token" + " " * 300000 + "x", 6000)
        self.assertLess(time.perf_counter() - started, 1.0)
        # A whole conversation: prompt, reply and the question an answer belongs to.
        _, _, folder, logs = self.claude_sessions(0)
        self.log = logs / (SID + ".jsonl")
        self.record["transcript_path"] = str(self.log)
        ask = "看 /Users/demo/private/a.txt 和 https://example.invalid/page"
        self.append(ask)
        self.append("见 https://example.invalid/page?ref=1 和 src/main.py，密钥 token=abcdef", "assistant")
        self.append([dict(type="tool_result", tool_use_id="q", content="x")],
                    toolUseResult=dict(questions=[{}], answers={"用 /srv/app.yml 还是 https://example.invalid/a?b=1?": "前者 /srv/app.yml"}))
        turns = desk.summary(self.record, self.home)["timeline"]
        self.assertEqual([(t["prompt"], t.get("asked"), t["reply"]) for t in turns], [
            ("前者 /srv/app.yml", "用 /srv/app.yml 还是 [hidden]", ""),
            (ask, None, "见 [hidden] 和 src/main.py，密钥 [hidden]")])
        # The same session in the list: its title is the prompt with the path and the link hidden.
        (self.home / ".claude/history.jsonl").write_text(
            json.dumps(dict(sessionId=SID, display="整理 " + ask, project=str(folder), timestamp=NOW)) + "\n")
        self.assertEqual([r["title"] for r in desk.history(self.home)[0]], ["整理 看 [hidden] 和 [hidden]"])
        # When the log has no prompt in reach, the prompts from the input history follow the timeline rule.
        self.assertEqual([t["prompt"] for t in transcript.history_prompts(self.home, "claude", SID)], ["整理 " + ask])

    def test_skill_prompt_is_whole_in_the_timeline(self):
        args = "第一步：读 /Users/demo/notes/a.md\n第二步：" + "写总结。" * 60
        self.append("<command-message>note-flow</command-message>\n<command-name>/note-flow</command-name>\n<command-args>"
                    + args + "</command-args>")
        self.append("done", "assistant")
        turn = desk.summary(self.record, self.home)["timeline"][0]
        self.assertEqual(turn["prompt"], "/note-flow " + args)
        self.assertGreater(len(turn["prompt"]), 140)
        # As a title it stays short and hides the path.
        title = transcript._skill("note-flow", args)
        self.assertEqual((len(title), title.startswith("/note-flow 第一步：读 [hidden] 第二步：")), (140, True))
        self.append("<command-message>note-flow</command-message>\n<command-name>/note-flow</command-name>")
        self.assertEqual(desk.summary(self.record, self.home)["timeline"][0]["prompt"], "/note-flow")

    def test_earlier_turns_are_read_when_asked_for(self):
        for i in range(40):
            self.append("request %02d" % i)
            self.append([dict(type="tool_result", content="x" * 2048)])
            self.append("answer %02d" % i, "assistant")
        with patch.object(transcript, "MAX_BYTES", 16 * 1024):
            first = desk.summary(self.record, self.home)
            self.assertTrue(first["partial"] and first["more"])
            shown = [t["prompt"] for t in first["timeline"]]
            self.assertEqual(shown, ["request %02d" % i for i in range(39, 39 - len(shown), -1)])
            self.assertLess(len(shown), 10)
            # Asking for more turns reads the whole log, and is a different view for the change check.
            deep = desk.summary(self.record, self.home, turns=60)
            self.assertEqual([(t["prompt"], t["reply"]) for t in deep["timeline"]],
                             [("request %02d" % i, "answer %02d" % i) for i in range(39, -1, -1)])
            self.assertEqual((deep["partial"], deep["more"]), (False, False))
            self.assertNotEqual(first["stamp"], deep["stamp"])
            self.assertTrue(desk.summary(self.record, self.home, previous=deep["stamp"], turns=60)["unchanged"])
            self.assertNotIn("unchanged", desk.summary(self.record, self.home, previous=deep["stamp"]))
        # Everything fits the default window: only the newest thirty come back, and the rest is offered.
        d = desk.summary(self.record, self.home)
        self.assertEqual((len(d["timeline"]), d["more"], d["partial"]), (30, True, False))
        deeper = desk.summary(self.record, self.home, turns=40)
        self.assertEqual((len(deeper["timeline"]), deeper["more"]), (40, False))

    def test_timeline_stops_at_the_display_limit(self):
        _, _, folder, logs = self.claude_sessions(0)
        self.log = logs / (SID + ".jsonl")
        self.record["transcript_path"] = str(self.log)
        for i in range(transcript.MAX_TURNS + 5):
            self.append("request %03d" % i)
        d = desk.summary(self.record, self.home, turns=transcript.MAX_TURNS)
        self.assertEqual((len(d["timeline"]), d["more"], d["capped"]), (transcript.MAX_TURNS, False, True))
        self.assertEqual(d["timeline"][-1]["prompt"], "request 005")
        (self.home / ".claude/history.jsonl").write_text(
            json.dumps(dict(sessionId=SID, display="request", project=str(folder), timestamp=NOW)) + "\n")
        for asked, got in [(10 ** 9, transcript.MAX_TURNS), (60, 60), (30, 30), (5, 30), ("60", 30), (True, 30), (None, 30)]:
            out = desk.snapshot(dict(mode="history", turns=asked), self.home)
            self.assertEqual(len(out["detail"]["timeline"]), got, asked)

    def test_claude_queued_prompts_and_answers_are_turns(self):
        def queued(text, mode="prompt", kind="human", **kw):
            self.append("", "attachment", attachment=dict(type="queued_command", prompt=text, commandMode=mode,
                                                          origin=dict(kind=kind)), **kw)
        self.append("first request")
        self.append("working", "assistant")
        queued("typed while busy\nsecond line")
        self.append("adjusted", "assistant")
        queued("<task-notification>done</task-notification>", "task-notification", "task-notification")
        queued("from a teammate", kind="peer")
        queued("inside a helper", isSidechain=True)
        queued([dict(type="text", text="with a picture")])
        self.append("", "attachment", attachment=dict(type="hook_additional_context", prompt="not a prompt"))
        self.append("seen", "assistant")
        self.append([dict(type="tool_result", tool_use_id="q1", content="Your questions have been answered")],
                    toolUseResult=dict(questions=[dict(question="Which one?")], answers={"Which one?": "The second", "Scope?": "All of it"},
                                       annotations={}))
        self.append("going with that", "assistant")
        # A tool result that only looks similar is not an answer.
        self.append([dict(type="tool_result", tool_use_id="t2", content="x")], toolUseResult=dict(answers="none", questions=[]))
        self.append([dict(type="tool_result", tool_use_id="t3", content="x")], toolUseResult=dict(answers={"q": "a"}))
        turns = desk.summary(self.record, self.home)["timeline"]
        self.assertEqual([(t["prompt"], t.get("asked"), t["reply"]) for t in turns], [
            ("The second；All of it", "Which one?；Scope?", "going with that"),
            ("with a picture", None, "seen"),
            ("typed while busy\nsecond line", None, "adjusted"),
            ("first request", None, "working")])

    def test_codex_question_replies_are_turns(self):
        def msg(role, value):
            return json.dumps(dict(type="response_item", payload=dict(type="message", role=role, content=value))) + "\n"
        def reply(items, tag="send_user_message_question_reply"):
            return msg("user", "<%s>\n%s\n</%s>" % (tag, items if isinstance(items, str) else json.dumps(items), tag))
        self.log.write_text(
            json.dumps(dict(type="session_meta", payload={"id": SID})) + "\n"
            + msg("user", "request") + msg("assistant", "which one?")
            + reply([dict(answer="Keep the second", question="Which one? token=abcdef", questionItemId="[\"x\",0]")])
            + msg("assistant", "kept")
            + reply([dict(answer="A", question="First?"), dict(answer="B", question="Second?"), dict(answer="", question="Third?"), "odd"],
                    "user_message_question_reply")
            + msg("assistant", "both noted")
            + reply("[not json") + reply([dict(answer=[5, "All of it", None, ""], question="Typed?"), dict(answer={}, question="Odd?"),
                                         dict(answer=True, question="Flag?")]) + reply([])
            + msg("user", "<send_user_message_question_reply>[]</user_message_question_reply>"))
        turns = transcript.parse(self.log, "codex", SID)["timeline"]
        self.assertEqual([(t["prompt"], t.get("asked"), t["reply"]) for t in turns], [
            ("5、All of it", "Typed?", ""),
            ("A；B", "First?；Second?", "both noted"),
            ("Keep the second", "Which one? [hidden]", "kept"),
            ("request", None, "which one?")])

    def test_id_and_history(self):
        self.append("wrong", sessionId="other")
        self.assertIn("issue", desk.summary(self.record, self.home))
        installed = self.home / ".claude/skills/note-flow/SKILL.md"
        installed.parent.mkdir(parents=True)
        installed.touch()
        history = self.home / ".claude/history.jsonl"
        lines = [(SID, "/exit"), (SID,"/model test"), (SID, "/private/file"),
                 ("other","wrong"),(SID,"/note-flow save /private/notes")]
        history.write_text("".join(json.dumps(dict(sessionId=k, display=txt, timestamp=NOW))+"\n" for k,txt in lines))
        self.assertEqual([x["prompt"] for x in transcript.history_prompts(self.home, "claude", SID)],
                         ["/note-flow save /private/notes"])
        # The same line as a list title still hides the path.
        self.assertEqual(transcript.history_input(self.home, "claude", "/note-flow save /private/notes"), "/note-flow save [hidden]")
        self.assertEqual(transcript.history_prompts(self.home,"codex",SID), [])

    def test_codex_regular_turn(self):
        payloads = [dict(type="session_meta",payload={"id":SID})]
        for role,value in [("user","<environment_context>"),("user","request"),("assistant","answer")]:
            payloads.append(dict(type="response_item", payload=dict(type="message",role=role,content=value)))
        self.log.write_text("".join(json.dumps(item)+"\n" for item in payloads))
        result = transcript.parse(self.log, "codex", SID)
        self.assertEqual([(t["prompt"],t["reply"]) for t in result["timeline"]], [("request","answer")])

    def test_large_codex_and_aligned_tail(self):
        def msg(role, value):
            return json.dumps(dict(type="response_item", payload=dict(type="message",role=role,content=value)))+"\n"
        first, last = msg("user","long request"),msg("assistant","long answer")
        filler = json.dumps(dict(type="response_item", payload=dict(type="function_call_output",output="x"*524288)))+"\n"
        for newline in (b"\n", b"\r\n"):
            tail = last.rstrip("\n").encode() + newline
            self.log.write_bytes(first.rstrip("\n").encode() + newline + tail)
            self.assertEqual(list(transcript._read(self.log, len(tail))), [json.loads(last)])
            self.assertEqual(list(transcript._read(self.log, len(tail)-1)), [])
        with self.log.open("w", encoding="utf8") as fp:
            fp.write(first)
            for _ in range(64):
                fp.write(filler)
            fp.write(last)
        size = len(last.replace("\n", os.linesep).encode())
        self.assertEqual(list(transcript._read(self.log, size)), [json.loads(last)])
        self.assertEqual(list(transcript._read(self.log, size-1)), [])
        result = transcript.parse(self.log,"codex",SID)
        self.assertEqual([(x["prompt"],x["reply"]) for x in result["timeline"]],[("long request","long answer")])

    def test_claude_age_reset_and_missing(self):
        self.cache.write_text(json.dumps(dict(seven_day=dict(used_percentage=41, resets_at=NOW//1000+7200))))
        os.utime(self.cache, ((NOW-3600000)/1000,)*2)
        item = quota.quotas(self.home,NOW,self.home)["claude"]
        self.assertEqual(item["week"]["used"], 41)
        self.assertTrue(item["stale"])
        self.assertIsNone(item["five"])
        self.assertIsNone(quota.quotas(self.home,NOW+7200000,self.home)["claude"]["time"])
        os.utime(self.cache, ((NOW-86400001)/1000,)*2)
        self.assertIsNone(quota.quotas(self.home,NOW,self.home)["claude"]["time"])

    def test_codex_last_valid(self):
        date = datetime.datetime.fromtimestamp(NOW/1000, datetime.timezone.utc)
        file = self.home/".codex/sessions"/date.strftime("%Y/%m/%d")/"demo.jsonl"
        file.parent.mkdir(parents=True)
        def event(delta, window):
            return json.dumps(dict(type="event_msg", timestamp=NOW-delta, payload=dict(
                type="token_count",rate_limits=dict(limit_id="codex",primary=window))))+"\n"
        week = dict(window_minutes=10080,used_percent=7,resets_at=NOW//1000+60000)
        file.write_text(event(6600000,week)+event(1,None))
        q = quota.quotas(self.home,NOW,self.home)["codex"]
        self.assertEqual(q["week"]["used"], 7)
        self.assertTrue(q["stale"])
        self.assertIsNone(q["five"])
        five = dict(window_minutes=300,used_percent=0,resets_at=NOW//1000+3600)
        file.write_text(event(1000,five)+event(1,None))
        q = quota.quotas(self.home,NOW,self.home)["codex"]
        self.assertEqual(q["five"]["used"], 0)
        self.assertFalse(q["stale"])
        self.assertIsNone(q["week"])


if __name__ == "__main__":
    unittest.main()
