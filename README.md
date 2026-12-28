# 面试日历

用本地 Markdown 管理面试。打开应用默认进入「记录」，从左上角进入双月日历。约面、计划面试、实际面试和 Offer 分开记录，复盘问答可以关联不同场次。项目描述支持 Mermaid，知识点可以分类整理。

应用运行在本机，浏览器负责编辑，Python 负责读写文件。无需数据库、云账号或 API Key。前端依赖随仓库提供，安装后可以断网使用。

## 交给 AI 智能体部署

把这个链接发给有本机文件和终端权限的编程智能体。

**https://github.com/Alexx-Powered/interview-calendar**

如果智能体只总结了链接，直接复制下面这句话。

> 请按照 https://github.com/Alexx-Powered/interview-calendar 仓库的 README 和 AGENTS.md 在我的电脑上安装面试日历。先问我想把 Markdown 存在哪个专用文件夹，再自动安装、创建桌面快捷方式、启动并验证。保留已有文件和隐私设置，完成后告诉我数据目录、快捷方式和本地地址。

### 给智能体的执行步骤

1. 确认用户有本机部署意图。检查 Python 3.10 或更高版本和 Git。没有 Git 时可以下载仓库 ZIP。检查是否已有此应用，优先复用已有安装。新安装放在用户可写、长期保留的目录，例如用户主目录下的 `Apps/interview-calendar`。
2. **先询问 Markdown 保存位置**。建议问「面试资料存在哪个专用文件夹？可以用默认的 `~/InterviewCalendar/面试记录`，也可以给我一个已有的绝对路径。」如果用户已给出路径，直接沿用。已有安装则优先展示当前配置的目录。程序目录和资料目录分开。
3. 阅读安装脚本，在程序目录用选好的 Python 执行 `python -B install.py --data-dir "用户确认的绝对路径"`。参数里的路径要替换成真实路径。脚本会创建缺失的目录、检查写权限、生成离线版、创建桌面快捷方式、启动本机服务并打开浏览器。无需管理员权限。
4. 使用脚本打印的地址验证 HTTP 200，页面应有「新建记录」「保存位置」。检查桌面快捷方式指向本次安装，在「保存位置」核对目录。不向用户的目录写测试面试。报告真实验证结果。已有资料或同名快捷方式不得删除或覆盖。
5. 缺少系统组件、无法访问桌面或不能执行本地命令时，明确告知未完成的步骤。不要上传笔记、隐私映射、配置或离线 HTML。

链接本身不会运行程序。智能体仍需具备本机操作权限，并遵守所在平台的授权要求。

## 自己安装

Windows 推荐使用 Python 3.10+，可在 PowerShell 中运行以下命令。也可以从 GitHub 下载 ZIP，解压后进入程序目录，直接执行最后一行。

```powershell
git clone https://github.com/Alexx-Powered/interview-calendar.git
Set-Location interview-calendar
python -B install.py
```

按提示输入专用目录，按回车采用默认值。若使用 Windows Python 启动器，可将 `python` 换成 `py -3`。macOS 和 Linux 通常用 `python3`。安装脚本在 Windows 创建 `.lnk`，在 macOS 创建 `.command`，在 Linux 创建 `.desktop`。部分 Linux 桌面环境需要手动信任启动器，或不显示桌面图标。macOS 和 Linux 尚未做实机验证。

| 操作 | 命令 |
| --- | --- |
| 指定位置安装 | `python -B install.py --data-dir "D:\求职\面试记录"` |
| 仅安装，不启动浏览器或服务 | `python -B install.py --no-open` |
| 无桌面环境 | `python -B install.py --no-shortcut --no-open` |
| 在前台启动本地服务 | `python -B serve_preview.py --page interviews` |
| 重新生成只读离线页 | `python -B build_preview.py` |
| 用临时数据跑回归测试 | `python -B -m unittest discover -s tests -v` |

下次双击桌面「面试日历」即可。Windows 也可用 `启动面试记录.cmd`。服务只监听 `127.0.0.1`，默认从 8767 开始找可用端口。安装时可用 `--port 8877` 指定起始端口。以前台方式运行时按 Ctrl+C 停止服务。关闭网页标签不会停止后台服务。

## 数据存在哪里

在编辑版顶部点击 **保存位置**，可直接粘贴本机绝对路径，或点击「浏览…」。系统没有 Tk 或无法弹出选择器时，仍可手动输入路径。

- **切换目录** 读取所选位置已有的 Markdown。选择空目录时，列表会为空。切回原目录就能看到原资料。
- **复制并切换** 先勾选复制选项，目标必须为空。复制受管理的 Markdown 和匿名设置，保留原文件。两个目录之后独立更新。
- 目录内的一级 `.md` 文件会被识别为面试记录，请使用专用目录。请勿选择整个文档库、网络共享目录或目录链接。更换目录后，旧标签页须刷新后才能继续保存。

```text
所选资料目录/
├── 公司名 - 岗位.md
├── 项目描述/
│   └── 项目名.md
├── 知识补全/
│   └── 知识点.md
└── .interview-company-privacy.json
```

子目录在首次保存对应内容时创建。匿名配置在调整公司显示时生成。页面右上角可下载 [Markdown 模板](assets/interview-template.md)。在外部编辑器中修改文件后，刷新编辑页即可重新读取。

程序目录的 `.interview-storage.json` 保存资料路径和端口，`interviews.html` 是当前资料的只读快照。请使用本机编辑版保存，直接打开离线页无法写回磁盘。**备份整个资料目录，包括隐藏的匿名配置**。升级前先备份，保留本机配置。迁移到另一台机器时，将资料目录复制过去，重新安装并选中它。

## 隐私

匿名功能用代称替换已登记的公司名，原 Markdown 和匿名映射仍含真实名称。它不会清除自由文本中的所有身份线索，也不会自动匿名将来新建的企业。分享前请人工检查岗位、评价、薪资和导出内容。不要将整个安装目录或数据目录提交到公开仓库。

本项目以单用户本机使用为前提。请勿将服务端口转发到公网。GitHub Pages 无法提供本机 Markdown 写回功能。第三方组件及许可见 [THIRD_PARTY.md](THIRD_PARTY.md)。
