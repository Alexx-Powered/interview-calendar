"""Serve the current Markdown question bank and interview records."""

import argparse
import hashlib
import json
import re
import stat
import subprocess
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from urllib.request import Request, urlopen

from build_preview import (
    INTERVIEW_COLLECTIONS, INTERVIEW_FOLDER, INTERVIEW_TEMPLATE, ROOT, collect_catalog, HAS_QUIZ,
    configure_storage, is_visible_entry, library_view, render_interviews, render_preview, write_text_atomic,
)
from interview_privacy import PRIVACY_FILE, InterviewPrivacy
from interview_storage import StorageError, choose_folder, default_folder, load_storage


HOST = "127.0.0.1"
PORT = load_storage(ROOT).port
URL = f"http://{HOST}:{PORT}/"
ALLOWED_HOSTS = {f"{HOST}:{PORT}", f"localhost:{PORT}"}
PREVIEW_HEADER = "X-Backend-QA-Preview"
PREVIEW_VERSION = "12"
INSTANCE = hashlib.sha256(str(ROOT).encode()).hexdigest()[:24]
STORAGE_ROUTE = "/api/interviews/storage"
SAVE_ROUTE = "/api/interviews"
CREATE_ROUTE = "/api/interviews/create"
PRIVACY_ROUTE = "/api/interviews/company-privacy"
RENAME_KNOWLEDGE_CATEGORY_ROUTE = "/api/interviews/knowledge/rename-category"
EDIT_LOCK = Lock()
MAX_SAVE_BYTES = 4 * 1024 * 1024
KNOWLEDGE_CATEGORY_LINE = re.compile(r"^(\ufeff?\s*(?:[-+*]\s+)?分类\s*[:：]\s*)(.*?)(\s*)$")


class KnowledgeCategoryConflict(ValueError):
    """The category membership or a note changed after the page was opened."""


def rename_category_line(original, line_number, old_name, new_name, privacy):
    # Keep the original BOM, line endings and the spacing around the category.
    parts = re.split(r"(\r\n|\r|\n)", original)
    index = 2 * line_number
    match = KNOWLEDGE_CATEGORY_LINE.fullmatch(parts[index]) if index < len(parts) else None
    if not match or privacy.mask(match[2].strip()) != old_name:
        raise KnowledgeCategoryConflict()
    parts[index] = match[1] + new_name + match[3]
    return "".join(parts)


def new_document_path(folder, label, *, kind):
    _, directory = INTERVIEW_COLLECTIONS[kind]
    folder.mkdir(parents=True, exist_ok=True)
    if not is_visible_entry(folder, stat.S_ISDIR):
        raise ValueError("The interview folder must be a local directory")
    if directory:
        folder = folder / directory
        folder.mkdir(exist_ok=True)
        if not is_visible_entry(folder, stat.S_ISDIR):
            raise ValueError("The document folder must be a local directory")

    fallback_name = directory or INTERVIEW_FOLDER
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', ' ', label)
    stem = ' '.join(stem.split())[:100].strip(' .') or fallback_name
    if re.match(r'^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)', stem, re.IGNORECASE):
        stem = f"{directory or '面试'} - {stem}"
    used_names = {entry.name.casefold() for entry in folder.iterdir()}
    if not directory:
        used_names.add(INTERVIEW_TEMPLATE.casefold())
    filename = f"{stem}.md"
    suffix = 2
    while filename.casefold() in used_names:
        filename = f"{stem} ({suffix}).md"
        suffix += 1
    return folder / filename


class PreviewHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host", "").lower() not in ALLOWED_HOSTS:
            self.send_error(HTTPStatus.FORBIDDEN)
            return

        path = self.path.partition("?")[0]
        if path == "/favicon.ico":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.end_headers()
            return
        if path not in {"/", "/index.html", "/interviews.html"}:
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        try:
            if path == "/interviews.html" or not HAS_QUIZ:
                with EDIT_LOCK:
                    storage = load_storage(ROOT)
                    view = library_view(storage).payload()
                payload = render_interviews(view, editable=True, storage=storage).encode("utf-8")
            else:
                payload = render_preview(collect_catalog(ROOT)).encode("utf-8")
        except (OSError, ValueError) as exc:
            self.log_error("Could not render the preview: %s", exc)
            self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR, "Could not read the Markdown files. Check the server log.")
            return

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if self.command == "GET":
            self.wfile.write(payload)

    do_HEAD = do_GET

    def do_POST(self):
        if self.path not in {SAVE_ROUTE, CREATE_ROUTE, PRIVACY_ROUTE, RENAME_KNOWLEDGE_CATEGORY_ROUTE, STORAGE_ROUTE}:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        host = self.headers.get("Host", "").lower()
        if host not in ALLOWED_HOSTS or self.headers.get("Origin") != f"http://{host}":
            self.send_json(HTTPStatus.FORBIDDEN, {"message": "请在本机面试记录页面保存。"})
            return
        if self.headers.get_content_type() != "application/json":
            self.send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"message": "保存请求格式无效。"})
            return

        try:
            length = int(self.headers.get("Content-Length", ""))
            if length > MAX_SAVE_BYTES:
                self.send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"message": "这次保存的记录超过 4 MB。"})
                return
            if length <= 0:
                raise ValueError("empty request")
            submitted = json.loads(self.rfile.read(length))
            if not isinstance(submitted, dict):
                raise ValueError("record must be an object")
        except (OSError, ValueError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "保存请求格式无效。"})
            return

        if self.path == STORAGE_ROUTE:
            self.storage_settings(submitted)
        elif self.path == PRIVACY_ROUTE:
            self.change_privacy(submitted)
        elif self.path == RENAME_KNOWLEDGE_CATEGORY_ROUTE:
            self.rename_knowledge_category(submitted)
        else:
            self.save_document(submitted, creating=self.path == CREATE_ROUTE)

    def current_storage(self, submitted):
        storage = load_storage(ROOT)
        if submitted.get("storageVersion") == storage.version:
            return storage
        self.send_json(HTTPStatus.CONFLICT, {"message": "保存位置已变更。请保留未保存内容，刷新后再操作。"})
        return None

    def storage_settings(self, submitted):
        action = submitted.get("action")
        try:
            with EDIT_LOCK:
                storage = self.current_storage(submitted)
                if storage is None:
                    return
                if action == "switch":
                    copy = submitted.get("copy", False)
                    if not isinstance(copy, bool):
                        raise ValueError("复制选项无效。")
                    storage = configure_storage(storage, submitted.get("folder"), copy=copy)
                elif action not in ("get", "choose"):
                    raise ValueError("无法识别的保存位置操作。")
            folder = choose_folder(storage.folder) if action == "choose" else str(storage.folder)
            self.send_json(HTTPStatus.OK, {"folder": folder, "defaultFolder": str(default_folder(ROOT))})
        except (subprocess.SubprocessError, OSError, ValueError, RuntimeError) as exc:
            if action == "choose":
                message = "无法打开目录选择器，请直接粘贴文件夹的完整路径。"
            elif isinstance(exc, StorageError):
                message = str(exc)
            else:
                message = "未切换目录。请检查目录权限、UTF-8 编码及匿名配置。原目录未修改。"
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": message})

    def check_privacy_version(self, submitted, privacy):
        if submitted.get("privacyVersion", "") == privacy.preferences["version"]:
            return True
        self.send_json(HTTPStatus.CONFLICT, {"message": "公司名称设置已在别处修改。请刷新页面后再操作。"})
        return False

    def change_privacy(self, submitted):
        company = submitted.get("company")
        hidden = submitted.get("hidden")
        bulk = submitted.get("all") is True and "company" not in submitted
        single = "all" not in submitted and isinstance(company, str) and company
        if not isinstance(hidden, bool) or not (bulk or single):
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "请选择要切换的公司。"})
            return
        try:
            with EDIT_LOCK:
                storage = self.current_storage(submitted)
                if storage is None:
                    return
                privacy = library_view(storage)
                if not self.check_privacy_version(submitted, privacy):
                    return
                try:
                    if bulk:
                        updated = privacy.set_all_hidden(hidden)
                    else:
                        updated, company = privacy.change(company, hidden)
                except KeyError:
                    self.send_json(HTTPStatus.NOT_FOUND, {"message": "找不到对应的公司。请刷新页面。"})
                    return
                view = updated.payload()
                offline = ROOT / "interviews.html"
                write_text_atomic(offline, render_interviews(view, storage=storage))
                try:
                    settings = json.dumps(updated.preferences, ensure_ascii=False, indent=2)
                    storage.privacy_root.mkdir(parents=True, exist_ok=True)
                    write_text_atomic(storage.privacy_root / PRIVACY_FILE, settings + "\n")
                except OSError:
                    write_text_atomic(offline, render_interviews(privacy.payload(), storage=storage))
                    raise
        except (OSError, ValueError) as exc:
            self.log_error("Could not update company privacy: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"message": "公司名称设置保存失败。请检查工作区内的离线 HTML 和设置文件。"})
            return
        self.send_json(HTTPStatus.OK, {"view": view, "company": company})

    def rename_knowledge_category(self, submitted):
        category = submitted.get("category")
        name = submitted.get("name")
        references = submitted.get("references")
        if (not isinstance(category, str) or not isinstance(name, str) or not isinstance(references, list)
                or not category.strip() or not name.strip() or re.search(r"[\x00\r\n]", category + name)):
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "请输入有效的分类名称。"})
            return
        category, name = category.strip(), name.strip()
        if "未分类" in {category, name}:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "「未分类」是系统分组，请使用其他名称。"})
            return

        requested = {}
        for reference in references:
            if not isinstance(reference, dict):
                self.send_json(HTTPStatus.BAD_REQUEST, {"message": "分类请求无效。"})
                return
            path, revision, line = (reference.get(key) for key in ("path", "revision", "line"))
            if (not isinstance(path, str) or not isinstance(revision, str) or path in requested
                    or (line is not None and (type(line) is not int or line < 0))):
                self.send_json(HTTPStatus.BAD_REQUEST, {"message": "分类请求无效。"})
                return
            requested[path] = (revision, line)
        if not any(line is not None for _, line in requested.values()):
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "这个分类没有可重命名的知识点。"})
            return

        try:
            with EDIT_LOCK:
                storage = self.current_storage(submitted)
                if storage is None:
                    return
                privacy = library_view(storage)
                catalog = privacy.catalog
                if not self.check_privacy_version(submitted, privacy):
                    return
                entries = {privacy.public_path(entry["path"]): entry for entry in catalog["knowledge"]}
                if entries.keys() != requested.keys() or any(
                    privacy.public_revision(entry["revision"]) != requested[path][0] for path, entry in entries.items()
                ):
                    raise KnowledgeCategoryConflict()
                restored_name = privacy.restore(name)
                changes = []
                for path, entry in entries.items():
                    _, line = requested[path]
                    if line is None:
                        continue
                    target = storage.target(entry["path"])
                    original = target.read_bytes()
                    if hashlib.sha256(original).hexdigest() != entry["revision"]:
                        raise KnowledgeCategoryConflict()
                    source = rename_category_line(original.decode("utf-8"), line, category, restored_name, privacy)
                    entry.update(markdown=source.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n"),
                                 revision=hashlib.sha256(source.encode("utf-8")).hexdigest())
                    changes.append((target, original, source, entry))
                updated = InterviewPrivacy(catalog, privacy.preferences)
                offline = render_interviews(updated.payload(), storage=storage)
                written = []
                try:
                    for target, original, source, _ in changes:
                        if target.read_bytes() != original:
                            raise KnowledgeCategoryConflict()
                        write_text_atomic(target, source)
                        written.append((target, original, source))
                except (OSError, KnowledgeCategoryConflict):
                    recovery_failed = False
                    for target, original, source in reversed(written):
                        try:
                            if target.read_bytes() != source.encode("utf-8"):
                                raise OSError("Knowledge file was changed after the category save")
                            write_text_atomic(target, original.decode("utf-8"))
                        except OSError as exc:
                            recovery_failed = True
                            self.log_error("Could not roll back knowledge category rename: %s", exc)
                    if recovery_failed:
                        self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"message": "分类保存中断，部分知识点可能已更新。请刷新后核对。"})
                        return
                    raise
                offline_updated = self.write_interview_offline(offline)
        except KnowledgeCategoryConflict:
            self.send_json(HTTPStatus.CONFLICT, {"message": "知识点已在别处变更。请刷新页面后重新命名。"})
            return
        except (OSError, ValueError) as exc:
            self.log_error("Could not rename the knowledge category: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"message": "分类重命名失败。请检查知识点文件。"})
            return

        self.send_json(HTTPStatus.OK, {
            "kind": "knowledge-category", "previousCategory": category, "category": updated.mask(restored_name),
            "notes": [updated.public_entry(entry) for _, _, _, entry in changes],
            "offlineUpdated": offline_updated, "companyPrivacy": updated.public_settings(),
        })

    def write_interview_offline(self, offline):
        try:
            write_text_atomic(ROOT / "interviews.html", offline)
            return True
        except OSError as exc:
            self.log_error("Markdown saved, offline preview not updated: %s", exc)
            return False

    def save_document(self, submitted, *, creating):
        try:
            path, revision, source, name = (submitted.get(key) for key in ("path", "revision", "markdown", "name"))
            if not isinstance(source, str) or not source.strip():
                raise ValueError("record fields are missing")
            if creating:
                if not isinstance(name, str) or not name.strip():
                    raise ValueError("record name is missing")
                kind = submitted.get("kind", "record")
                if not isinstance(kind, str) or kind not in INTERVIEW_COLLECTIONS:
                    raise ValueError("unknown document kind")
            elif not all(isinstance(value, str) for value in (path, revision)):
                raise ValueError("record reference is missing")
            else:
                kind = next((kind for kind, (_, directory) in INTERVIEW_COLLECTIONS.items()
                             if directory and path.startswith(f"{INTERVIEW_FOLDER}/{directory}/")), "record")
            source = source.replace("\r\n", "\n").replace("\r", "\n")
        except ValueError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"message": "保存请求无效。请保留这份记录的标题和内容。"})
            return

        try:
            with EDIT_LOCK:
                storage = self.current_storage(submitted)
                if storage is None:
                    return
                privacy = library_view(storage)
                catalog = privacy.catalog
                if not self.check_privacy_version(submitted, privacy):
                    return
                collection, _ = INTERVIEW_COLLECTIONS[kind]
                documents = catalog[collection]
                if creating:
                    target = new_document_path(storage.folder, privacy.restore(name), kind=kind)
                    entry = {"name": target.stem, "path": f"{INTERVIEW_FOLDER}/{target.relative_to(storage.folder).as_posix()}"}
                    source = privacy.restore(source)
                    documents.append(entry)
                else:
                    entry = next((item for item in documents if privacy.public_path(item["path"]) == path), None)
                    if entry is None:
                        self.send_json(HTTPStatus.NOT_FOUND, {"message": "找不到对应的 Markdown 记录。"})
                        return
                    if privacy.public_revision(entry["revision"]) != revision:
                        self.send_json(HTTPStatus.CONFLICT, {"message": "这份 Markdown 已在别处修改。请保留当前编辑，刷新后合并再保存。"})
                        return
                    target = storage.target(entry["path"])
                    source = privacy.restore(source, entry["markdown"])
                new_revision = hashlib.sha256(source.encode("utf-8")).hexdigest()
                entry.update(markdown=source, revision=new_revision)
                updated = InterviewPrivacy(catalog, privacy.preferences)
                offline = render_interviews(updated.payload(), storage=storage)
                write_text_atomic(target, source, create=creating)
                offline_updated = self.write_interview_offline(offline)
        except (OSError, ValueError) as exc:
            self.log_error("Could not save the interview Markdown: %s", exc)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"message": "保存失败。请检查记录文件和本地预览窗口。"})
            return

        self.send_json(HTTPStatus.CREATED if creating else HTTPStatus.OK, {
            **updated.public_entry(entry), "previousPath": path, "kind": kind, "offlineUpdated": offline_updated,
            "companyPrivacy": updated.public_settings(),
        })

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header(PREVIEW_HEADER, PREVIEW_VERSION)
        self.send_header("X-Interview-Instance", INSTANCE)
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()


def preview_is_running(url):
    try:
        with urlopen(Request(url, method="HEAD"), timeout=2) as response:
            return (response.headers.get(PREVIEW_HEADER) == PREVIEW_VERSION
                    and response.headers.get("X-Interview-Instance") == INSTANCE)
    except OSError:
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--open", action="store_true", help="Open the preview in the default browser.")
    parser.add_argument("--page", choices=("quiz", "interviews"), default="quiz" if HAS_QUIZ else "interviews", help="Choose the page opened by the preview.")
    args = parser.parse_args()
    page_url = URL + ("interviews.html" if args.page == "interviews" else "")

    try:
        server = ThreadingHTTPServer((HOST, PORT), PreviewHandler)
    except OSError as exc:
        if args.open and preview_is_running(page_url):
            webbrowser.open(page_url)
            return
        parser.exit(1, f"Cannot start {URL} ({exc}). If the preview is already running, refresh its tab.\n")

    with server:
        print(f"Preview: {page_url}", flush=True)
        if args.open:
            webbrowser.open(page_url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
