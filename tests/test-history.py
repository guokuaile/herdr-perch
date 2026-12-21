"""Coverage for the local Perch history reader. Only use synthetic records."""
from contextlib import closing
import datetime
import json
import os
import re
from pathlib import Path
import sys
import tempfile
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
        self.assertEqual(item["prompt"], "/note-flow save this [hidden] [hidden]")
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
                         ["/note-flow save [hidden]"])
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
