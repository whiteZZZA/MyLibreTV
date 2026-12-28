# LibreTV Native 0.3.8 · Windows x64

0.3.8 修复百度网盘扫码确认并支持加密记住登录。首次更新后请在「设置 → 源管理 → 网盘」扫码一次。

0.3.7 新增网盘账号、按文件转存与内嵌播放，详见 [网盘播放](../../docs/source-formats.md)。

0.3.6 将同名影片按来源平铺，支持 TVBox 订阅、CatVodOpen 基础脚本、网盘站分享链接和 M3U / TXT 直播。用法见 [片源说明](../../docs/source-formats.md)。

## 安装与使用

两个版本都内置 Node 22、libmpv 和应用文件，适用于 Windows 10/11 x64，建议 .NET Framework 4.8。正常安装时会在桌面和开始菜单创建 LibreTV Native 快捷方式，并在开始菜单添加 LibreTV Compact。

- Lite 版为 `dist/LibreTV-Setup-0.3.8-x64-Lite.exe`。已安装 WebView2 时不需下载组件，缺少时会调用微软引导程序在线安装。
- Offline 版为 `dist/LibreTV-Setup-0.3.8-x64-Offline.exe`。内置微软 WebView2 离线安装器，适合无网络的机器。
- 默认路径为 `%LOCALAPPDATA%\Programs\LibreTV Native`，用户数据位于 `%LOCALAPPDATA%\LibreTV Native`。支持通过 Windows 卸载，保留用户数据。
- 可选便携安装参数 `/S /PORTABLE /D=绝对路径`。最后一个参数必须是目标目录。程序与数据留在所选目录，数据放在 Data 子目录，不写入桌面、开始菜单或卸载注册表。安装目录中有 Uninstall.exe。请先退出本程序再升级。
- 项目中的本机便携安装位于 `../installed/`，运行 LibreTV.exe 或 LibreTV Compact.lnk。已有的旧版桌面入口保持不变。

## 播放与搜索

0.3.5 并行创建本地服务和窗口，验证服务实例后才导航。默认晴天保留静态背景，切换到雨、雪、夜间仍有动态效果，窗口失去焦点时暂停粒子绘制。运行时编译缓存保存在个人数据目录的 NodeCache 下。

HLS 初始缓冲目标为 4 秒，播放过程中发生缓存不足时，恢复阈值依次升到 7 秒和 10 秒。距上一次中断超过 90 秒后恢复初始目标。前向预读目标为 90 秒，前向及回看缓存分别限制在 80 MiB 和 8 MiB。进度条下显示可播放的缓存秒数。首次起播和主动跳转不计作连续播放中断。

默认窗口保留完整 WebView2 界面。首页可通过“打开视频”选择本地文件，网络点播可在设置中添加片源。mpv 默认直接播放，依赖代理等特殊请求的片源可切至网页引擎。直播使用网页引擎。点播在 mpv 和网页引擎的右下角都有「片头片尾」。片头填片头长度，片尾填片尾开始的秒数（鼠标移入输入框自动填入当前播放位置），同名剧集共用。支持秒数或分秒（如 1:30），填 0 关闭对应项。连续播放进入片尾时按自动连播设置处理。完整界面启用广告过滤后，原生引擎会检查单一画质的 M3U8 点播列表，仅对两域名、少量相同短插播重复出现且与正片分组明确的情况进行过滤。其他结构、检查超时或点重试时直连原始地址。精简模式始终直连。临时播放列表仅在本机内存保留 90 秒，媒体分片仍由 mpv 直接请求。

运行 `LibreTV.exe --compact` 可选原生精简界面。按 Enter 搜索或点击“搜索”，双击结果或点“播放选中影片”。支持选集、暂停、进度、倍速、音量、F11 全屏及 Esc 退出全屏。精简模式使用独立数据目录中的 sources.json 和 Videos，不读取 WebView2 的 IndexedDB 片源和历史。各片源分批并发查询，先收到的结果先显示。精简模式专注搜索与点播，需要直播、收藏、网页播放器时使用完整界面。

两个界面共享以下可选配置，修改后重新启动。

- 在数据目录新建 Videos 子目录，直接放入 MP4、MKV 等视频文件即可按文件名搜索。仅扫描该目录顶层的普通文件。未分享文件路径，播放器按文件名摘要匹配。空目录也会占用一个预置源编号。
- 在数据目录的 sources.json 放置 UTF-8 数组，例如 `[{"name":"我的片源","url":"https://example.org/api.php/provide/vod"}]`，替换为授权的 Apple CMS 兼容服务。安装包不会携带开发机片源、密码或用户数据。

## 实现

Rust 启动器管理安装目录下的 Node.js 与 Next.js standalone，启动时生成会话密钥。正常模式使用 127.0.0.1:8098，检查服务实例后启动 WinForms + WebView2。首次启动便携版时若默认端口已被占用，会在 8099–8120 中选择空闲回环端口并记入 Data/port.txt。已有 WebView 配置的实例保持原端口以保留历史及偏好。若已固定的端口冲突，请退出占用该端口的旧版后重试。受限网络禁止本机回环时自动使用随机命名管道和精简窗口。WebView2 初始化或渲染进程失败时也会尝试切换至精简窗口。

两种界面共享 Mpv.cs，通过 wid 将 libmpv 绑定到原生 Windows 子窗口，按硬件能力自动解码。HLS 缓存策略见上文。其他网络媒体预读目标 30 秒，前向和回退缓存分别限制为 96 和 16 MiB。本地媒体预读目标 2 秒，分别限制为 16 和 4 MiB。这些限制不包含解码表面、渲染缓冲和系统缓存。

## 重新构建

构建机需要 Python 3.11+、x64 Rust 编译器（本机使用 windows-gnu）、Windows .NET Framework 自带的 x64 csc 和仓库根目录的 npm 依赖。以下命令从仓库根目录运行，已完成 npm 安装时可跳过第一行。

```powershell
npm ci
Set-Location desktop-client/native
python .\fetch-tools.py
powershell -NoProfile -ExecutionPolicy Bypass -File .\build-installer.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\test-installer.ps1
```

下载脚本将 Node、libmpv、WebView2 SDK、NSIS 和 WebView2 离线安装程序放在 tools 目录。前四项校验 SHA-256，两个 WebView2 安装程序在构建时检查微软数字签名。完整构建使用 .next-desktop。仅修改宿主时可传 -SkipWebBuild 复用上次准备的资源。dist 同时生成 EXE 与 .sha256 校验文件。构建中原有的 build/payload 会保留在 build/previous-*。

## 验证与诊断

- test-installer.ps1 使用测试目录和无系统 Node 的 PATH，逐文件验证安装结果，测试会话、首页、直播和播放页。默认测试 Lite，通过 -Edition Offline 可测试离线版。PlaybackTest.cs 验证内嵌播放、暂停、定位和继续。test-installed.cjs 的可选第二个参数是搜索关键词，有配置时可以附测流式搜索和详情。
- `LibreTV.exe --compact --diagnostics` 在数据目录的 diagnostics.log 每秒记录运行状态及进程工作集、私有提交量。只应在测试期间启用。完整模式也可传 --diagnostics 统计 WebView2 关联进程。也可在安装目录临时创建 diagnostics.flag 文件后启动，测试完退出并移除此文件。播放日志包含硬件解码、缓存时长、掉帧、音画同步偏差和约每 200 毫秒检查一次的播放后缓冲计数 stalls。null 表示该项不可用。工作集相加可能重复计入共享页，不包含独立显存。
- `--search 片名` 默认在完整界面搜索，可加 --compact 切换至精简模式。`--play-title 片名` 命中完全同名的首个结果时，完整界面跳转到播放页加载详情和第 1 集，精简模式调用播放选中影片的逻辑。普通搜索和共享链接不会自动播放。该测试不能取代鼠标交互验收。
- build-probe.ps1 在独立测试目录使用自制样片和上述参数，统计空闲、搜索及播放。需要 build/long1080.mp4、build/long2160.mp4，缺少时退回 synthetic1080.mp4、synthetic2160.mp4。测试脚本不在用户便携目录运行。
- 本地构建未签名。外部分发前请核对第三方许可、对应源代码与签名，见 ThirdParty.txt。
