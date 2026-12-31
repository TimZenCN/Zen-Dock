# Zen-Dock

[![CI](https://github.com/TimZenCN/Zen-Dock/actions/workflows/ci.yml/badge.svg)](https://github.com/TimZenCN/Zen-Dock/actions/workflows/ci.yml)

**本地服务面板。** 把常驻服务管起来、把一次性脚本点着跑、把静态页面挂上去——全在一个窗口里。

`Node 20+` · `零依赖` · `无构建步骤` · `MIT` · `Windows`

[English](README.en.md) | 简体中文 |

![Zen-Dock 主界面](docs/images/workspace.png)

## 环境要求

- **核心**：Node 20+，零依赖
- **桌面窗口**：Python 3.10+ + 系统 WebView2 运行时
- Windows 是主要目标平台。Linux/macOS 上核心能跑，桌面外壳的 Windows 分支会退化

## 特性

- **零依赖、无构建。** 不需要 `npm install`，没有打包器，源码直交付。`node index.mjs` 就能跑。
- **同一个界面管理四种条目。** 常驻服务、一次性脚本、静态页面和 Windows 文件直启。
- **日志活过重启。** 每个服务一份 `logs/<id>.log`，带时间戳和来源标记，超过 2MB 自动轮转。崩溃之后重启 hub 还能翻到当时的输出。
- **真正的桌面窗口。** 不是浏览器套壳：无边框、自绘标题栏、托盘常驻、全局热键、开机自启。
- **圆环坞。** 按 `Alt+X` 在鼠标位置打开快捷坞。主页在 12 点，其余最多 7 项按设置顺序排列。圆环与面板使用同一份快捷项列表。运行、启动中和异常状态有不同颜色的标记。
- **命令行。** `zd` 管理全部功能，支持 `--json`，适合脚本和 AI 调用。
- **改配置不用重启。** `hub.config.json` 热重载，页面和 CLI 改的是同一份。

## 快速开始

### Windows 安装版

运行 `Zen-Dock-Setup.exe`，从开始菜单打开 Zen-Dock。安装包按当前用户安装，自带面板需要的 Node.js 和 Python。系统缺少 WebView2 时，安装程序会调用微软的引导程序。

配置、运行状态、日志和 WebView2 数据在 `%LOCALAPPDATA%\Zen-Dock`，升级和卸载都会保留。迁移源码版时，先退出旧版，再从开始菜单打开 **Zen-Dock CLI**。在首次打开新面板之前执行：

```powershell
zd import-config "D:\旧版目录\hub.config.json"
```

导入会保留旧文件，将配置中的相对工作目录、脚本与站点路径转换为原位置的绝对路径。目标配置已存在时，请先移走它作为备份再导入。注册的服务和脚本仍使用各自命令所需的运行环境。

构建需要 Windows x64、Python 3.13 和 Inno Setup 6。安装 `packaging/requirements-build.txt` 中的构建依赖，再运行 `python packaging/build.py`，产物为 `dist\Zen-Dock-Setup.exe`。Windows CI 会构建安装包并验证覆盖安装。

### 浏览器

```bash
node index.mjs                 # 起服务，自动开浏览器
node index.mjs --no-open       # 不自动开
node index.mjs --port 7718     # 换端口（hub 端口用 --hub-port）
```

默认 `http://127.0.0.1:7717`。Windows 下也可以双击 `zen-dock.ps1`（支持 `-Restart` 先杀掉占用端口的旧实例）。

### 桌面窗口

双击 `zen-dock-window.bat`。**首次使用**先跑 `shell/setup.bat`，它会建 `.venv` 并装 pywebview / pystray / pillow / numpy（需要 Python 3.10+）。

窗口是无边框的，标题栏和三个窗口按钮都由页面自己画：

- 拖标题栏移动、双击最大化/还原、四边四角 5px 内缩放
- 关闭时做什么在**设置 → 窗口**里选：退出程序 / 最小化到托盘
- 加 `--hidden` 静默启动进入托盘。默认延迟 1 秒预加载隐藏主页，在「设置 → 窗口」里关闭预加载可节省后台内存。

**外壳和核心是分开的。** `index.mjs` 依然是零依赖的纯 Node 服务，不装 pywebview 也能用浏览器访问，`shell/` 只是多一层可选外壳。端口上已经有服务在跑时（比如你先用浏览器开了），窗口会直接连过去，关窗口**不会**杀那个服务。

### 命令行

```powershell
.\install-cli.ps1          # 写进用户 PATH，不碰系统 PATH，不需要管理员
```

装完**新开一个终端**，`zd` 就能用了。查状态 `-Status`，撤销 `-Uninstall`。原 PATH 会备份到 `shell/path-backup-<时间>.txt`。

## 界面

### 圆环坞

按 `Alt+X` 在鼠标位置打开圆环。顶部的房子图标打开主页，其余快捷项按设置顺序顺时针排列。圆心显示当前快捷键，在「设置 → 快捷坞」修改后，下次打开即可看到新组合。

![圆环坞](docs/images/shortcut-ring.png)

鼠标移过时，扇区保持原位，边缘亮起，邻近扇区会有淡淡的反光。停留可查看完整名称。点空白处或再按一次热键即可关闭。

工作台默认采用双栏布局，左侧按类型筛选或按 `Ctrl+K` 搜索项目，右侧查看状态、日志和脚本参数。在「设置 → 通用」可切换双栏、网格和列表视图，也可单独控制动效与点击音效。

### 设置

左侧五个分组：通用 / 窗口 / 快捷坞 / 系统 / 关于。**动画**在「通用」里：模式（完整 / 减弱 / 关闭）、节奏滑块（100~800ms）。节奏是全局基准——既是圆环展开时长，也是所有界面动画的倍率；拖动即时预览。系统开启「减少动态效果」时，即便选「完整」也自动按「减弱」渲染。

![通用设置](docs/images/settings.png)

![动画设置](docs/images/motion.png)

### 关于

版本、作者、许可证、环境、路径、快捷键。

![关于页](docs/images/about.png)

元数据都从 `package.json` 读（`author` / `repository` / `license`），代码里不写死。版本检查走服务端请求 GitHub 的 `releases/latest`，结果缓存 10 分钟（未认证 API 只有 60 次/小时）。

## 条目类型

| kind      | 干什么                   | 关键字段                                      |
| --------- | --------------------- | ----------------------------------------- |
| `service` | 常驻进程，有端口、能探活、能启停      | `cmd` `args` `cwd` `port` `url` `urlFrom` |
| `script`  | 一次性脚本，点一下跑完           | `shell` `path` `params`                   |
| `page`    | 静态页面/目录，挂在 `/s/<id>/` | `dir` `entry`                             |
| `launch`  | Windows 文件、文件夹或应用入口 | `targets` |

```json
{
  "id": "api",
  "kind": "service",
  "name": "API Server",
  "cmd": "node",
  "args": ["server.js"],
  "cwd": "./services/api",
  "port": 8080,
  "url": "http://127.0.0.1:8080/"
}
```

### 直接启动文件

在「添加」中选择「直接启动文件」，每行填写一个文件、文件夹或 `shell:AppsFolder\应用标识`，然后点击条目的「打开」。Windows 按列表顺序收取打开请求，各应用可以同时运行。相对路径以配置文件所在目录为基准。

```powershell
zd add launch my-tools --target 'D:\Tools\MyApp.lnk' --target 'D:\Documents'
zd edit my-tools --target 'D:\Tools\MyApp.exe' --target 'D:\Documents'
zd open my-tools
```

配置中的 `kind` 为 `launch`，`targets` 是有序的字符串数组。编辑时传入的 `--target` 列表替换整份列表。该功能通过 Windows Script Host 调用系统 Shell。

### 地址要等服务自己说的时候

有些服务启动后才打印真实地址，而且每次都不一样（典型是一次性 token）。配 `urlFrom`，hub 在输出里匹配，第一个捕获组当 URL：

```json
{
  "id": "dsh-web",
  "kind": "service",
  "cmd": "node",
  "args": ["D:/tools/node_modules/@deepseek-ai/dsh/lib/bin.js", "web", "--no-open"],
  "port": 3080,
  "urlFrom": "dsh web: (http\\S+)",
  "startTimeoutMs": 30000
}
```

抓到的地址存进 `runtime.url`，「打开页面」和 `zd open` 都优先用它。启动会等地址出现再返回（默认最多 10 秒，`urlWaitMs` 可调），避免刚变绿就点、撞上 401。

### 脚本参数

`shell` 支持 `powershell` / `python` / `bat`。`params` 会在详情页渲染成输入框：

```json
{
  "kind": "script",
  "shell": "powershell",
  "path": "./scripts/deploy.ps1",
  "params": [
    { "name": "port", "flag": "--port", "type": "number", "default": 8080 },
    { "name": "verbose", "flag": "--verbose", "type": "boolean", "default": false }
  ]
}
```

## 配置

配置在 `hub.config.json`，可以直接手改（热重载），也可以在页面上点「+ 添加」。

面板和离线 CLI 用同一个写入锁协调保存。如果写入程序被强制结束，确认没有任何 Zen-Dock 进程正在保存配置后，可以删除残留的空目录 `hub.config.json.lock` 再重试。

首次运行会自动从 `hub.config.example.json` 复制一份。**`hub.config.json` 不进仓库**——它含本机绝对路径，属于个人配置。模板里的路径以 `./` 开头就按项目根解析，所以跨机器也能直接用。

快捷坞的形态与顺序

```json
"dockMode": "ring",
"dockItems": ["api", "web", "build", "deploy", "backup", "notes"]
```

`dockItems` 为 `null` 时自动填前 7 个可用项，`[]` 表示清空。

### 给快捷项绑定图标

在「设置 → 快捷坞」点击条目旁的「绑定 SVG」，选择内置图标或本地静态 SVG。也可以在添加或编辑项目时设置。图标内容保存在条目的 `dockSvg` 字段，移动原文件不影响显示。启用后图标替代名称，停用会保留绑定，移除会清空绑定。没有启用图标时优先显示 `shortName`，未设置则使用项目名称。

```powershell
zd add page guide --dir ./sites/demo --dock-svg .\guide.svg
zd edit guide --dock-svg .\book.svg --short-name 手册
zd edit guide --dock-svg-enabled false
zd edit guide --dock-svg-enabled true
zd edit guide --clear-dock-svg
zd settings clickSound=false preloadHome=false
```

图标使用 UTF-8，最大 64 KiB，建议带 `viewBox`。支持常见几何图形、路径、描边和渐变。单色图标可使用 `currentColor` 跟随界面前景色。请将文字转换成路径，去掉脚本、外部资源和动画。Windows 圆环通过 Direct2D 在后台渲染，无法渲染时回退文字。

![快捷坞图标与简称设置](docs/images/shortcut-editor.png)

## 命令行

```
zd                        列出所有项
zd status                 hub 自身：地址、项数、在跑什么
zd start <id>             启动，等端口探活通过才返回
zd stop <id>              停止，taskkill 整棵进程树
zd restart <id>
zd run <id> [--参数 值]   跑脚本，参数按 params 映射
zd logs <id> [-f] [-n 50] 看日志，-f 跟随
zd open <id>              打开页面或直启条目的目标
zd add / zd edit / zd rm  增删改
zd settings [key=value]   读写设置
zd stop-all               全停
zd up                     前台启动 hub
zd help [命令]
```

注册新项不带参数走交互向导，带参数直接写：

```bash
zd add service api --name "API Server" --cmd node --args "server.js" --port 8080
zd add script deploy --shell powershell --path "run.ps1"
zd add page notes --dir "./sites/notes"
```

**hub 没在跑的时候**，`list` `show` `add` `edit` `rm` `settings` 照常可用（直接读写配置文件）；`start` `stop` `run` `logs` `open` 会报错——进程状态只活在 hub 内存里，CLI 自己去 spawn 会让两边状态打架。

所有命令支持 `--json`：

```bash
zd --json list | jq '.items[] | select(.runtime.status == "running") | .id'
```

退出码：`0` 成功，`1` 出错，`2` hub 没在跑。`--no-color` 或 `NO_COLOR` 关颜色，输出重定向时自动关。

## 设计取舍

**零依赖。** 没有打包器、没有框架、没有 `node_modules`。代价是 UI 用模板字符串写（`lib/panel.js` 和 `lib/panel-ui.js`），收益是 clone 下来就能跑，不会因为依赖腐烂而半年后装不上。

**状态由端口决定。** `starting → running` 的判定是 **TCP 探活**，不是「进程起来了就算」。卡片变绿的含义是「端口真的能连上了」。没配 `port` 的 service 只检查进程存活。

**停止就是强杀。** Windows 上 Node 的 `SIGTERM` 就是 `TerminateProcess`；`taskkill` 不带 `/F` 发的是 `WM_CLOSE`，只对 GUI 窗口有效。所以「停止」一律 `taskkill /PID x /T /F`，杀整棵树——否则 `npm run dev` 的孙子进程会留着占端口。需要收尾的服务请自己处理信号。

**启动去重。** 端口探活看不见「不带端口的重复实例」和「卡在启动阶段的重复实例」。所以启动前额外扫一次全量命令行（PowerShell + CIM），发现同一条命令已经在跑就**接管**而不是再 spawn 一个。匹配用命令行指纹：可执行体名 + 全部参数 token，顺序无关、正反斜杠归一化。要关掉给 item 加 `"dedupe": false`。

**重复启动自动开页面。** 对一个已经在跑的服务再执行 `start`（或命中接管）时，不会重启新实例；如果它有 Web 页面，会顺手打开：优先日志里抓到的真实地址（`urlFrom`），其次配置的 `url`，最后按 `port` 访问 `http://127.0.0.1:<port>/`。三者都没有就跳过，并在命令行和日志里说明。设置项 `autoOpenOnDuplicate`（默认开启）可以关掉，`zd settings autoOpenOnDuplicate=false` 或设置页里改。

**接管。** hub 重启时用配置所对应的命令行核对 `hub.state.json` 里记录的进程，或用监听端口定位候选进程。新版状态还记录创建时间或启动时间，帮助识别已被复用的 PID。接管后标记 `external: true`，停止前会再次核验进程创建时间。端口未就绪时会限时探活。

**编码。** 子进程输出按字节找 `\n` 再解码，UTF-8 严格解码失败自动回退 GBK——GBK 的 `.bat` 和 PowerShell 5.1 的中文输出都不乱码。Python 单独设 `PYTHONUTF8=1` + `-u` 保证实时输出。

**崩溃不自动重启。** 自己用的工具，崩了就崩了，看日志改代码。自动重启只会掩盖 bug。

## 安全

只绑 `127.0.0.1`，另外校验 `Origin` 和 `Sec-Fetch-Site`。

这层不是多余的：你开着的任何网页都能 `fetch('http://127.0.0.1:7717/api/items/x/run')`，没有校验等于给所有网站开了个能执行脚本的后门。

跳转外链走 `/api/open-external`，前端只能传 `kind`（`author` / `repo` / `releases` / `license`），真实地址由服务端从 `package.json` 拼出来——这个端点没有接收任意 URL 的能力。

不做 token，因为只本机用。要开局域网访问得自己加。

## 已知限制

- **静态页面的绝对路径会 404。** 站点根是 `/s/<id>/` 不是域名根，`/css/a.css` 找不到。注入 `<base>` 只能修好相对路径。
- **落盘日志只留一代。** `logs/<id>.log` 超过 2MB 轮转成 `.log.1`，旧的直接覆盖。日志用来定位「最近崩在哪」，不是审计归档。内存里另外保留 500 行给 SSE 回放，两者内容一致。
- **不做反向代理。** 各服务保留自己的端口，hub 只负责发现、启停、跳转。
- **桌面外壳只在 Windows 测过。** `desktop.py` 里的 `taskkill`、`CREATE_NO_WINDOW`、`MessageBoxW` 都是 Windows 分支，依赖系统 WebView2 运行时。
- **圆环文字空间有限。** 按实际像素宽度最多显示两行，超长时才省略。可设置简称或 SVG，悬停查看完整名称。
- **主页预加载占用内存。** 关闭 `preloadHome` 后，第一次打开主页才会初始化 WebView2。
- **圆环靠近屏幕边缘时会朝屏幕内侧展开。** 鼠标越贴边，弧度越浅。所有按钮都保留，角落会沿屏幕边缘挪动整条弧来腾出空间。
- **面板坞失焦关闭没有退场动画。** 那条路径在 Python 侧直接销毁窗口，从子线程调 WebView2 的 `evaluate_js` 会撞 COM 线程限制。点卡片、看日志这些 JS 可控的关闭路径有淡出。主窗口从托盘唤起是页面内淡入，不是 Win32 层动画。
- **热键是全局独占的。** 注册成功后别的程序收不到这个组合，撞了在设置里换一个。
- **托盘图标可能被系统折叠。** Windows 默认把新图标塞进 `^` 区，需要自己拖出来固定。
- **`zd` 的 Ctrl+C 只在真终端里可靠。** Windows 没有 POSIX 信号，从 Git Bash 用 `kill -INT` 可能到不了。按不动就再按一次，第二次强制退出。
- **`--port` 是 item 的端口，hub 端口是 `--hub-port`。**
- **用 `Start-Process` 开新窗口的脚本，hub 显示「完成」而不是「运行中」。** 这类脚本自己立刻退出，真正的进程在 hub 之外——看不到日志也停不掉。这是脚本本来的设计。

## 目录

```
index.mjs                    入口
zen-dock.ps1                 浏览器启动（PowerShell）
zen-dock-window.bat          桌面窗口启动
zd.cmd / zd                  CLI 包装
install-cli.ps1              写用户 PATH（幂等 + 备份）
hub.config.example.json      配置模板（进仓库）
hub.config.json              你的实际配置（不进仓库，首次运行自动生成）
bin/zd.mjs                   CLI 入口
lib/
  server.js                  路由 + Origin 校验 + SSE
  config.js                  配置读写校验（原子写）+ 相对路径解析
  services.js                常驻进程：spawn / 探活 / 强杀 / 接管 / 去重
  scripts.js                 三种 shell + 参数拼接
  logs.js                    环形缓冲 + 落盘轮转 + GBK 回退解码
  sites.js                   静态托管 + <base> 注入
  system.js                  开浏览器 / 开资源管理器 / 开机自启 / 关于信息
  panel.js                   管理页 + 面板坞（内联 CSS/JS）
  cli/                       client / format / commands
shell/
  desktop.py                 桌面外壳（pywebview + WebView2 + pystray）
  ring.py                    圆环坞：分层窗口 + GDI+ 自绘
  hotkey.py                  全局热键（RegisterHotKey）
  setup.bat                  首次建 .venv
sites/<id>/                  静态页面
logs/<id>.log                各服务的落盘日志（运行时生成，已忽略）
test-scripts/                测试与诊断脚本
  run.mjs                    统一入口（npm test 调的就是它）
  fixtures/                  三种 shell 的冒烟夹具
docs/images/                 README 配图
```

## 开发与测试

```bash
npm test        # 语法 + 日志 + 指纹匹配，不需要 hub、不需要 .venv
npm run test:all   # 再加上隔离的端到端测试
```

`npm test` 是 CI 跑的那一份，覆盖 JS 语法、Python 语法（有 `.venv` 才跑）、日志、进程指纹和重复启动打开地址。`npm run test:all` 使用临时目录和随机回环端口，适合在自己的 hub 运行时执行。

需要单独跑某一个：

```bash
node test-scripts/smoke.mjs          # 独立 hub、配置并发和三种 shell 冒烟（Windows）
node test-scripts/dedupe.mjs         # 命令行指纹匹配，9 项
node test-scripts/dedupe-e2e.mjs     # 真实进程验证接管、并发启停与重启
node test-scripts/logs.mjs           # 落盘、轮转、清空与失败恢复

.venv/Scripts/python.exe test-scripts/probe_ring_draw.py         # 位图 alpha
.venv/Scripts/python.exe test-scripts/probe_ring_window.py       # Win32 链路
.venv/Scripts/python.exe test-scripts/probe_ring_transparent.py  # 屏幕合成
.venv/Scripts/python.exe test-scripts/probe_ring_fps.py          # 三轮复用唤出帧率 / 稳定性

.venv/Scripts/python.exe test-scripts/snap_panel.py              # 界面截图
.venv/Scripts/python.exe test-scripts/shot_readme.py             # 生成 README 配图
```

改 UI 之后用 `snap_panel.py` 快速看效果，不用反复开关窗口。

## 许可证

[MIT](LICENSE) © 2026 TimZenCN
