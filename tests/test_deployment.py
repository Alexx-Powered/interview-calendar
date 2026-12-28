"""Exercise a disposable, empty installation. No user's documents are read."""
import json
from pathlib import Path
import shutil
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

import serve_preview as server
from build_preview import ROOT, configure_storage, library_view
from interview_storage import load_storage, StorageError


class LocalCalendar(unittest.TestCase):
    def setUp(self):
        self.box = ROOT / (".calendar-test-" + uuid4().hex)
        self.box.mkdir()
        self.addCleanup(self.clean)
        self.app = self.box / "程序"
        self.app.mkdir()
        self.first = self.box / "资料 A"
        self.second = self.box / "资料 B"
        self.storage = configure_storage(load_storage(self.app), str(self.first))
        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.PreviewHandler)
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        self.patches = patch.multiple(server, ROOT=self.app, ALLOWED_HOSTS={self.url[7:]})
        self.patches.start()
        self.addCleanup(self.patches.stop)
        self.addCleanup(self.http.server_close)
        threading.Thread(target=self.http.serve_forever, args=(0.03,), daemon=True).start()
        self.addCleanup(self.http.shutdown)

    def clean(self):
        assert self.box.resolve().parent == ROOT and self.box.name.startswith(".calendar-test-")
        shutil.rmtree(self.box)

    def post(self, op, status=200, **data):
        data.setdefault("storageVersion", self.storage.version)
        req = Request(self.url + "/api/interviews" + op, json.dumps(data).encode(),
                      {"Origin": self.url, "Content-Type": "application/json"})
        try:
            response = urlopen(req, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            body = json.load(response)
            self.assertEqual(response.code, status, body.get("message"))
            return body

    def test_empty_and_reopen(self):
        with urlopen(self.url + "/interviews.html", timeout=10) as response:
            page = response.read().decode()
        self.assertIn("保存位置", page)
        self.assertNotIn(str(self.first), page)
        self.assertFalse(library_view(self.storage).payload()["records"])
        self.assertEqual(self.post("/storage", action="get")["folder"], str(self.first))
        self.post("/create", 201, name="测试", markdown="# 公司甲")
        self.post("/storage", action="switch", folder=str(self.second))
        self.post("/create", 409, name="错写", markdown="# 旧标签页")
        self.storage = load_storage(self.app)
        self.assertFalse(any(self.second.iterdir()))
        self.post("/storage", action="switch", folder=str(self.first))
        self.assertEqual(library_view(load_storage(self.app)).payload()["records"][0]["markdown"], "# 公司甲")

    def test_copy_and_privacy(self):
        for kind in ("record", "project", "knowledge"):
            result = self.post("/create", 201, name="公司甲", kind=kind, markdown="# 公司甲\n\n测试\n")
            self.post("", path=result["path"], revision=result["revision"], markdown="# 公司甲\n\n编辑\n")
            self.post("", 409, path=result["path"], revision=result["revision"], markdown="# 冲突")
        self.post("/company-privacy", all=True, hidden=True)
        before = library_view(self.storage).payload()
        self.post("/storage", action="switch", copy=True, folder=str(self.second))
        self.storage = load_storage(self.app)
        self.assertEqual(library_view(self.storage).payload(), before)
        self.assertNotIn("公司甲", (self.app / "interviews.html").read_text(encoding="utf-8"))
        self.assertEqual(len(list(self.second.rglob("*.md"))), 3)
        for path in self.first.rglob("*.md"):
            self.assertEqual(path.read_bytes(), (self.second / path.relative_to(self.first)).read_bytes())
        self.post("/storage", 400, action="switch", copy=True, folder=str(self.first))
        self.assertEqual(load_storage(self.app), self.storage)

    def test_invalid_target(self):
        for target in ("relative", "", str(self.app)):
            with self.assertRaises(StorageError):
                configure_storage(self.storage, target)
        self.second.mkdir()
        (self.second / "bad.md").write_bytes(b"\xff\xfe")
        self.post("/storage", 400, action="switch", folder=str(self.second))
        self.assertEqual(self.storage, load_storage(self.app))

    def test_category(self):
        note = self.post("/create", 201, kind="knowledge", name="笔记", markdown="# 笔记\n\n- 分类：旧组\n\n正文")
        self.post("/knowledge/rename-category", category="旧组", name="新组",
                  references=[dict(path=note["path"], revision=note["revision"], line=2)])
        self.assertIn("新组", (self.first / "知识补全/笔记.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
