"""Build the offline HTML preview from the Markdown category files."""

import base64
import hashlib
import json
import re
import stat
from pathlib import Path

from interview_privacy import PRIVACY_FILE, InterviewPrivacy, documents, read_privacy
from interview_storage import CONFIG, INTERVIEW_FOLDER, StorageError, load_storage, prepare_storage, write_text_atomic


ROOT = Path(__file__).resolve().parent
PREFERRED_STACKS = {name: index for index, name in enumerate(("C++", "Python", "操作系统", "数据结构"))}
HAS_QUIZ = (ROOT / "index.source.html").is_file()
INTERVIEW_TEMPLATE = "撰写模板.md"
PROJECT_FOLDER = "项目描述"
KNOWLEDGE_FOLDER = "知识补全"
INTERVIEW_COLLECTIONS = {
    "record": ("records", None),
    "project": ("projects", PROJECT_FOLDER),
    "knowledge": ("knowledge", KNOWLEDGE_FOLDER),
}
RUNTIME_MARKER = "<!-- MARKDOWN_RUNTIME -->"
MERMAID_MARKER = "<!-- MERMAID_RUNTIME -->"
MERMAID_ASSET = "mermaid-tiny-12.3.0"
EDITOR_MARKER = "<!-- INTERVIEWS_EDITOR_RUNTIME -->"
EDITOR_ASSET = "codemirror-6.44.1"
HIGHLIGHT_MARKER = "// HIGHLIGHT_RUNTIME"
CATALOG_MARKER = "__CATALOG_JSON__"
STYLE_MARKER = "/* QUIZ_STYLE */"
SCRIPT_MARKER = "// QUIZ_SCRIPT"


def is_visible_entry(path, check_type):
    if path.name.startswith("."):
        return False
    properties = path.lstat()
    attributes = getattr(properties, "st_file_attributes", 0)
    ignored = stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_REPARSE_POINT
    return check_type(properties.st_mode) and not attributes & ignored


def read_markdown(path, root, *, revision=False):
    raw = path.read_bytes()
    document = {
        "name": path.stem,
        "markdown": raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n"),
        "path": path.relative_to(root).as_posix(),
    }
    if revision:
        document["revision"] = hashlib.sha256(raw).hexdigest()
    return document


def markdown_files(folder):
    files = sorted(folder.iterdir(), key=lambda path: (path.name.casefold(), path.name))
    return [path for path in files if path.suffix.casefold() == ".md" and is_visible_entry(path, stat.S_ISREG)]


def collect_catalog(root):
    library = load_storage(root).folder
    folders = sorted(
        (folder for folder in root.iterdir() if folder.name not in {INTERVIEW_FOLDER, "assets"}
         and not library.is_relative_to(folder) and is_visible_entry(folder, stat.S_ISDIR)),
        key=lambda folder: (PREFERRED_STACKS.get(folder.name, len(PREFERRED_STACKS)), folder.name.casefold(), folder.name),
    )
    catalog = []
    for folder in folders:
        categories = [read_markdown(path, root) for path in markdown_files(folder)]
        if categories:
            catalog.append({"name": folder.name, "categories": categories})
    return catalog


def collect_interviews(root, storage=None):
    folder = (storage or load_storage(root)).folder
    payload = {key: [] for key, _ in INTERVIEW_COLLECTIONS.values()}
    template = ROOT / "assets" / "interview-template.md"
    payload["template"] = {"path": f"{INTERVIEW_FOLDER}/{INTERVIEW_TEMPLATE}", "name": Path(INTERVIEW_TEMPLATE).stem,
                           "markdown": template.read_text(encoding="utf-8-sig")}
    def read_entry(path, *, revision=True):
        entry = read_markdown(path, folder, revision=revision)
        entry["path"] = f"{INTERVIEW_FOLDER}/{entry['path']}"
        return entry

    if not folder.exists() or not is_visible_entry(folder, stat.S_ISDIR):
        return payload

    for path in markdown_files(folder):
        if path.name.casefold() == INTERVIEW_TEMPLATE.casefold():
            payload["template"] = read_entry(path, revision=False)
        else:
            payload["records"].append(read_entry(path))

    for key, directory in INTERVIEW_COLLECTIONS.values():
        if directory is None:
            continue
        collection = folder / directory
        if collection.exists() and is_visible_entry(collection, stat.S_ISDIR):
            payload[key] = [read_entry(path) for path in markdown_files(collection)]

    return payload


def load_markdown_runtime():
    return (ROOT / "assets/vendor/markdown-it-15.0.3.html").read_text(encoding="utf-8")


def embed_json(payload):
    return json.dumps(payload, ensure_ascii=False).replace("<", "\\u003c")


def load_mermaid_runtime():
    vendor = ROOT / "assets" / "vendor"
    license_text = (vendor / f"{MERMAID_ASSET}.LICENSE.txt").read_text(encoding="utf-8").strip()
    bundle = base64.b64encode((vendor / f"{MERMAID_ASSET}.js.gz").read_bytes()).decode("ascii")
    return (
        f"<!-- {MERMAID_ASSET}\n{license_text}\n-->\n"
        f'<script type="application/octet-stream" id="interviews-mermaid-runtime">{bundle}</script>'
    )


def load_interview_editor_runtime():
    vendor = ROOT / "assets" / "vendor"
    license_text = (vendor / f"{EDITOR_ASSET}.LICENSE.txt").read_text(encoding="utf-8").strip()
    bundle = (vendor / f"{EDITOR_ASSET}.min.js").read_text(encoding="utf-8")
    return f"<!-- {EDITOR_ASSET}\n{license_text}\n-->\n<script>\n{bundle}\n</script>"


def render_preview(catalog):
    return render_template("index.source.html", {
        HIGHLIGHT_MARKER: (ROOT / "assets" / "vendor" / "highlight-11.12.0.min.js").read_text(encoding="utf-8"),
        CATALOG_MARKER: embed_json(catalog),
        STYLE_MARKER: (ROOT / "assets" / "quiz.css").read_text(encoding="utf-8"),
        SCRIPT_MARKER: (ROOT / "assets" / "quiz.js").read_text(encoding="utf-8"),
    })


def render_interviews(payload, *, editable=False, storage=None):
    storage = storage or load_storage(ROOT)
    options = {"editable": editable, "management": editable, "editorPort": storage.port}
    if editable:
        options["storageVersion"] = storage.version
    logo = (ROOT / "assets" / "interview-logo.png").read_bytes()
    logo_url = "data:image/png;base64," + base64.b64encode(logo).decode("ascii")
    return render_template("interviews.source.html", {
        "__INTERVIEW_FAVICON__": logo_url,
        "__INTERVIEW_LOGO__": logo_url,
        "__INTERVIEWS_JSON__": embed_json({**payload, **options}),
        "<!-- QUIZ_LINK -->": '<a class="button button-quiet" href="index.html">后端题库</a>' if HAS_QUIZ else "",
        MERMAID_MARKER: load_mermaid_runtime(),
        EDITOR_MARKER: load_interview_editor_runtime() if editable else "",
        "/* INTERVIEWS_STYLE */": (ROOT / "assets" / "interviews.css").read_text(encoding="utf-8"),
        "// INTERVIEWS_SCRIPT": (ROOT / "assets" / "interviews.js").read_text(encoding="utf-8"),
        "// INTERVIEW_EDITOR_SCRIPT": (ROOT / "assets" / "interviews-editor.js").read_text(encoding="utf-8"),
    })


def render_template(name, replacements):
    template = (ROOT / name).read_text(encoding="utf-8-sig")
    replacements = {RUNTIME_MARKER: load_markdown_runtime(), **replacements}
    for marker in replacements:
        if template.count(marker) != 1:
            raise ValueError(f"{name} 必须包含且只包含一个 {marker}")

    pattern = "|".join(re.escape(marker) for marker in replacements)
    return re.sub(pattern, lambda match: replacements[match.group()], template)


def library_view(storage):
    return InterviewPrivacy(collect_interviews(storage.app, storage), read_privacy(storage.privacy_root))


def configure_storage(current, location, *, copy=False, port=None):
    """Prepare the new view before switching. Never move or replace source notes."""
    new = prepare_storage(current, location, port)
    if copy:
        if (new.folder == current.folder or any(new.folder.iterdir())
                or (new.privacy_root / PRIVACY_FILE).exists()):
            raise StorageError("复制需要一个空目录。已有资料请直接切换，或另选空目录。")
        entries = collect_interviews(current.app, current)
        pairs = [(current.target(entry["path"]), new.target(entry["path"])) for entry in documents(entries)]
        pairs.append((current.privacy_root / PRIVACY_FILE, new.privacy_root / PRIVACY_FILE))
        for source, target in pairs:
            if source.is_file() and not source.is_symlink():
                target.parent.mkdir(exist_ok=True)
                with target.open("xb") as output:
                    output.write(source.read_bytes())
    view = library_view(new)
    html = render_interviews(view.payload(), storage=new)
    output = new.app / "interviews.html"
    previous = output.read_text(encoding="utf-8") if output.exists() else None
    write_text_atomic(output, html)
    try:
        write_text_atomic(new.app / CONFIG, new.as_json())
    except OSError:
        if previous is None:
            output.unlink(missing_ok=True)
        else:
            write_text_atomic(output, previous)
        raise
    return new


def build_preview():
    if HAS_QUIZ:
        write_text_atomic(ROOT / "index.html", render_preview(collect_catalog(ROOT)))
    storage = load_storage(ROOT)
    view = library_view(storage).payload()
    write_text_atomic(ROOT / "interviews.html", render_interviews(view, storage=storage))
    print(f"已生成 interviews.html（{len(view['records'])} 份面试记录，{len(view['projects'])} 份项目描述）")


if __name__ == "__main__":
    build_preview()
