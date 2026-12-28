"""Per-install preferences and paths for a single local Markdown library."""

import json
import os
import secrets
import stat
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

INTERVIEW_FOLDER = "面试记录"
CONFIG = ".interview-storage.json"
DEFAULT_PORT = 8767


class StorageError(ValueError):
    """A user-facing location or migration error."""


@dataclass(frozen=True)
class Storage:
    app: Path
    folder: Path
    version: str
    port: int

    @property
    def privacy_root(self):
        # Preserve the settings of installations predating folder selection.
        if self.folder == self.app / INTERVIEW_FOLDER and (self.app / ".interview-company-privacy.json").is_file():
            return self.app
        return self.folder

    def target(self, logical_path):
        # References between records always use the same logical prefix.
        prefix, _, relative = logical_path.partition("/")
        if prefix != INTERVIEW_FOLDER or not relative or "\\" in relative or ".." in relative.split("/") or Path(relative).anchor:
            raise ValueError("无效的记录路径。")
        return self.folder / relative

    def as_json(self):
        return json.dumps({"folder": str(self.folder), "version": self.version, "port": self.port},
                          ensure_ascii=False, indent=2) + "\n"


def default_folder(app):
    legacy = app / INTERVIEW_FOLDER
    if legacy.is_dir() or (app / "index.source.html").is_file():
        return legacy
    return Path.home() / "InterviewCalendar" / INTERVIEW_FOLDER


def checked_folder(app, value):
    if not isinstance(value, str) or not value.strip() or any(ord(c) < 32 for c in value):
        raise StorageError("请填写本机文件夹的绝对路径。")
    folder = Path(value.strip()).expanduser()
    if not folder.is_absolute() or str(folder).startswith(("\\\\", "//")):
        raise StorageError("请使用本机绝对路径，不支持网络共享路径。")
    if folder.is_symlink() or getattr(folder, "is_junction", lambda: False)():
        raise StorageError("请直接选择实际文件夹，不能使用目录链接。")
    folder = folder.resolve()
    if (folder == folder.parent or folder == Path.home().resolve() or folder == app
            or folder.is_relative_to(app / "assets") or ".git" in folder.parts):
        raise StorageError("请为面试资料选择单独的子目录。")
    if folder.exists() and not folder.is_dir():
        raise StorageError("目标是文件，请选择文件夹。")
    flags = getattr(folder.lstat(), "st_file_attributes", 0) if folder.exists() else 0
    if folder.name.startswith(".") or flags & (stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise StorageError("请选择普通的可见文件夹。")
    return folder


def load_storage(app):
    try:
        config = json.loads((app / CONFIG).read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return Storage(app, default_folder(app), "default", DEFAULT_PORT)
    if (not isinstance(config, dict) or not isinstance(config.get("version"), str)
            or type(config.get("port")) is not int or not 1024 <= config["port"] <= 65535):
        raise ValueError("保存位置配置无效，请检查 " + CONFIG)
    return Storage(app, checked_folder(app, config.get("folder")), config["version"], config["port"])


def prepare_storage(current, location, port=None):
    folder = checked_folder(current.app, location)
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".interview-write-check-"):
        pass
    if folder == current.folder and (not port or port == current.port) and current.version != "default":
        return current
    return Storage(current.app, folder, secrets.token_urlsafe(18), port or current.port)


def write_text_atomic(output, rendered, *, create=False):
    staging = tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", newline="\n", dir=output.parent, prefix=f".{output.stem}-", suffix=".tmp", delete=False
    )
    temporary = Path(staging.name)
    try:
        with staging:
            staging.write(rendered)
        if create:
            # Use exclusive creation even on drives that do not support hard links.
            try:
                os.link(temporary, output)
            except FileExistsError:
                raise
            except OSError:
                with output.open("xb") as target:
                    target.write(temporary.read_bytes())
        else:
            temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)


def choose_folder(current):
    # Tk needs its own main thread, separate from the HTTP request handler.
    proc = subprocess.run([sys.executable, "-B", str(Path(__file__).resolve()), str(current)],
                          capture_output=True, timeout=180, check=True)
    return proc.stdout.decode("utf-8").strip()


if __name__ == "__main__":
    import tkinter
    from tkinter import filedialog
    window = tkinter.Tk()
    window.withdraw()
    window.attributes("-topmost", True)
    try:
        location = filedialog.askdirectory(parent=window, title="选择面试记录保存位置", initialdir=sys.argv[1])
        sys.stdout.buffer.write(location.encode("utf-8"))
    finally:
        window.destroy()
