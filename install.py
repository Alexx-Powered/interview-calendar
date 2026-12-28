"""Install the local interview calendar without third-party Python packages."""

import argparse
import os
from pathlib import Path
import shlex
import socket
import subprocess
import sys
import time
import webbrowser

from build_preview import ROOT, configure_storage
from interview_storage import load_storage
from serve_preview import HOST, preview_is_running


def page_url(port):
    return f"http://{HOST}:{port}/interviews.html"


def choose_port(preferred):
    if preview_is_running(page_url(preferred)):
        return preferred
    for port in range(preferred, min(65536, preferred + 50)):
        try:
            with socket.socket() as probe:
                if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                probe.bind((HOST, port))
                return port
        except OSError:
            continue
    raise OSError("本机端口不可用，请用 --port 指定其他端口。")


WINDOWS_SHORTCUT = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$desktop = $env:IC_DESKTOP
if (-not $desktop) { $desktop = [Environment]::GetFolderPath('DesktopDirectory') }
if (-not $desktop) { throw 'Desktop not available' }
[IO.Directory]::CreateDirectory($desktop) | Out-Null
$ws = New-Object -ComObject WScript.Shell
$arguments = '-B "' + $env:IC_SCRIPT + '" --open --page interviews'
for ($i = 1; $i -le 100; $i++) {
    $suffix = if ($i -eq 1) { '' } else { " ($i)" }
    $path = Join-Path $desktop ($env:IC_TITLE + $suffix + '.lnk')
    $link = $ws.CreateShortcut($path)
    if (Test-Path -LiteralPath $path) {
        if ($link.Arguments -ne $arguments -or $link.WorkingDirectory -ne $env:IC_ROOT) { continue }
    }
    $link.TargetPath = $env:IC_PYTHON
    $link.Arguments = $arguments
    $link.WorkingDirectory = $env:IC_ROOT
    $link.IconLocation = $env:IC_ICON + ',0'
    $link.WindowStyle = 7
    $link.Save()
    $saved = $ws.CreateShortcut($path)
    if ($saved.Arguments -ne $arguments -or $saved.TargetPath -ne $env:IC_PYTHON) { throw 'Invalid shortcut' }
    Write-Output $path
    exit 0
}
throw 'No available shortcut name'
"""


def create_shortcut(desktop=None):
    title = "面试日历"
    script = ROOT / "serve_preview.py"
    if sys.platform == "win32":
        env = dict(os.environ, IC_DESKTOP=str(desktop) if desktop else "", IC_ROOT=str(ROOT),
                   IC_SCRIPT=str(script), IC_TITLE=title, IC_PYTHON=sys.executable,
                   IC_ICON=str(ROOT / "assets/interview-logo.ico"))
        result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SHORTCUT],
                                env=env, stdout=subprocess.PIPE, check=True)
        return Path(result.stdout.decode("utf-8-sig").strip())

    if not desktop and sys.platform != "darwin":
        try:
            found = subprocess.check_output(["xdg-user-dir", "DESKTOP"], text=True).strip()
            if found and Path(found) != Path.home():
                desktop = Path(found)
        except (OSError, subprocess.CalledProcessError):
            pass
    desktop = desktop or Path.home() / "Desktop"
    desktop.mkdir(parents=True, exist_ok=True)
    args = [sys.executable, "-B", str(script), "--open", "--page", "interviews"]
    if sys.platform == "darwin":
        ext = ".command"
        body = "#!/bin/sh\nexec " + shlex.join(args) + "\n"
    else:
        ext = ".desktop"
        def quote_arg(value):
            for char in ('\\', '"', '`', '$'):
                value = value.replace(char, '\\' + char)
            return '"' + value.replace('\\', '\\\\').replace('%', '%%') + '"'
        command = ' '.join(quote_arg(arg) for arg in args)
        body = (f"[Desktop Entry]\nType=Application\nName={title}\nExec={command}\n"
                f"Icon={ROOT / 'assets/interview-logo.png'}\nTerminal=false\n")
    for number in range(1, 101):
        name = title if number == 1 else f"{title} ({number})"
        link = desktop / (name + ext)
        if link.is_symlink():
            continue
        if link.exists():
            if link.is_file() and link.read_bytes() == body.encode():
                return link
            continue
        with link.open("x", encoding="utf-8") as output:
            output.write(body)
        link.chmod(0o755)
        return link
    raise OSError("桌面上有太多同名快捷方式。")


def launch(port):
    url = page_url(port)
    if not preview_is_running(url):
        opts = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
        process = subprocess.Popen([sys.executable, "-B", str(ROOT / "serve_preview.py"), "--page", "interviews"],
                                   cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, **opts)
        for _ in range(50):
            time.sleep(.15)
            if preview_is_running(url):
                break
            if process.poll() is not None:
                raise OSError("预览服务未能启动，请查看 python serve_preview.py 的输出。")
        else:
            raise OSError("服务启动超时，请检查端口。")
    webbrowser.open(url)


def main():
    parser = argparse.ArgumentParser(description="安装面试日历并创建桌面快捷方式。")
    parser.add_argument("--data-dir", help="保存 Markdown 的专用文件夹绝对路径")
    parser.add_argument("--desktop-dir", type=Path, help="指定快捷方式所在文件夹")
    parser.add_argument("--port", type=int, help="首选本地端口")
    parser.add_argument("--no-open", action="store_true", help="只安装，不启动服务和浏览器")
    parser.add_argument("--no-shortcut", action="store_true", help="不创建桌面快捷方式")
    args = parser.parse_args()
    current = load_storage(ROOT)
    if args.port is not None and not 1024 <= args.port <= 65535:
        parser.error("端口范围为 1024–65535。")
    location = args.data_dir
    if not location:
        location = input(f"Markdown 专用文件夹（回车使用 {current.folder}）\n> ").strip().strip('"') or str(current.folder)
    port = choose_port(args.port or current.port)
    if port != current.port and preview_is_running(page_url(current.port)):
        parser.error("请先关闭此安装正在运行的服务，再更换端口。")
    storage = configure_storage(current, location, port=port)
    print("Markdown 目录", storage.folder)
    print("本地地址", page_url(port))
    if not args.no_shortcut:
        print("桌面快捷方式", create_shortcut(args.desktop_dir.resolve() if args.desktop_dir else None))
    if not args.no_open:
        launch(port)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"安装未完成，请检查路径和权限。{exc}")
