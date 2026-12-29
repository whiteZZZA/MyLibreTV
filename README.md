# LibreTV 蜡笔小新魔改版

基于 [LibreSpark/LibreTV](https://github.com/LibreSpark/LibreTV) 二次开发的免费在线视频聚合搜索与观看平台，并附带 **Windows 原生桌面客户端**（WebView2 + mpv 硬解）。

> 🏠 上游项目：[LibreSpark/LibreTV](https://github.com/LibreSpark/LibreTV)
>
> ⬇️ 安装包下载：[Releases](https://github.com/whiteZZZA/MyLibreTV/releases)（v0.0.1 包含 Windows 客户端 Lite / Offline 安装包与网页端 standalone 包）
>
> 📖 片源格式与网盘播放说明：[docs/source-formats.md](docs/source-formats.md)
>
> 🪟 Windows 客户端构建与诊断：[desktop-client/native/README.md](desktop-client/native/README.md)

本分支在上游 v2.24.1 的基础上增加了大量功能与修复，见下方「本分支新增」。

## 本分支新增

- **Windows 原生客户端**：WinForms + WebView2 完整界面，可选原生精简界面；libmpv（D3D11 硬解）直接渲染视频画面，内置 Node 22 运行时与 Next.js standalone 服务，免安装依赖；安装向导可自定义安装目录，支持便携安装（`/S /PORTABLE`）；打版本 tag 时由 GitHub Actions 自动构建并发布 Lite / Offline 安装包
- **网盘播放**：夸克 / 百度 / UC 扫码登录（加密持久化），粘贴分享链接自动识别提取码，自动展开分享目录并把全部集数平铺成卡片网格，点选即自动转存到自己的网盘并播放；多集分享支持上下集、剧集侧栏、自动连播，历史记录可恢复集数上下文
  - 支持4K视频播放
  - 百度优先使用原始文件 `dlink` 直连（mpv 硬解 MKV），不依赖在线转码权限；上游错误码解析为可读提示
  - 原生引擎失败时给出 mpv 具体错误原因，一键切回网页引擎；远程流自动跟随系统代理、Chrome UA、20s 网络超时
- **数据源订阅**：兼容 LibreTV-SourceList JSON、TVBox 配置（含 `type: "pan"` / `"pan_html"` 网盘目录站）与接口目录三种格式，支持每日静默刷新
- **天气主题（背景场景）**：首页支持 晴天 / 下雨 / 下雪 / 星空夜晚 四套蜡笔风动态背景与自动轮播，详见下方「天气主题」
- **红果短剧**：顶部导航「直播」右侧新增「红果」入口；全屏上下滑动（滚轮 / ↑↓ / 按钮）刷红果热播短剧，支持搜索、真人 / 漫剧 / AI剧频道、选集与自动连播；服务端自动解密 CENC 视频流（Windows 客户端走 mpv 原生硬解，网页端用内置播放器播放）
- **客户端版本检测与自动更新**：Windows 客户端右上角「检查更新」按钮（有新版本时显示红点）；弹窗以 Markdown 展示 GitHub 最新 Release 更新内容，下方「稍后」与「重启以更新」；点击后自动下载 Lite 安装包、静默覆盖安装并重启客户端
- **片头片尾**：面板输入框支持鼠标悬停自动填入当前播放秒数；片尾按「片尾开始位置（绝对秒数）」记录，跨集套用时按各集时长保护短片
- **网页播放器**：网盘 MP4 直链使用原生 `<video>` 播放（修复 hls.js 误解析 MP4 导致的重试失败）；HLS 分片预取、广告过滤、跳过片段、自动连播等沿用上游
- **本地 VOD 服务**：`vod-server/` 可把本地文件夹变成 Apple CMS 接口（`start-libretv.bat` 随 Web 端自动启动）

## 核心特性（继承上游）

- **聚合搜索**：多采集站服务端并行搜索，同名影片跨源聚合
- **HLS 播放**：ArtPlayer + hls.js，广告分片过滤、跳过片段、自动连播、倍速、快捷键、移动端长按 3 倍速
- **直播 / IPTV**：M3U / TXT 订阅解析，分组浏览、EPG 节目单、频道收藏
- **进度同步**：播放进度与观看历史存于本机 IndexedDB，精确到秒的续播
- **换源测速**：跨源搜索同名资源并测速排序，一键切换保留集数位置
- **首页推荐**：豆瓣 / Bangumi / 影视榜单（60s API），服务端直连 + 缓存
- **PWA**：可安装到桌面 / 主屏幕，亮暗双主题无首屏闪烁

## 天气主题（背景场景）

首页顶部导航栏的「背景场景」下拉框（移动端在菜单「场景与外观」里）可切换四套蜡笔风动态背景：

| 场景 | 效果 |
| --- | --- |
| ☀️ 晴天 | 默认场景：野原家街景插画 + 缓缓漂移的暖色光斑与微风运镜 |
| 🌧️ 下雨 | Canvas 实时雨丝（最高约 170 条）与地面雨滴涟漪，屋顶/路面逐渐打湿（约 15 秒过渡） |
| ❄️ 下雪 | 飘雪粒子 + 积雪逐渐变白（约 40 秒过渡），左下角还会出现雪人 |
| 🌙 星空夜晚 | 星空夜景 + 闪烁星点，标题与搜索面板自动适配夜间配色 |
| 🔄 自动轮播 | 每 75 秒在这四个场景间循环（页面不可见时暂停计时） |

细节：
- **独立于亮暗主题**：场景切换只影响首页背景，不改变日常/星空亮暗配色；选择结果存入 `localStorage`，刷新与重启后保持；
- **性能友好**：粒子动画用 Canvas 绘制并限制帧率，标签页隐藏 / 窗口失焦时暂停；Windows 客户端下不再叠加 CSS 动画与重型混合层，并只加载当前选中的场景图片；
- **无障碍**：系统开启 `prefers-reduced-motion` 时自动关闭粒子动画与过渡效果；
- 背景只在首页展示，播放页等其它页面自动回退到晴天静态背景。

## 红果短剧

顶部导航栏「直播」右侧的 **红果** 按钮（移动端在折叠菜单里）进入沉浸式短剧流：

- **上下刷**：每屏一部短剧，鼠标滚轮 / 触屏上下滑 / 键盘 ↑↓ / 右侧箭头都可切换；当前屏会自动加载简介、集数、演员与选集按钮。
- **搜索**：顶部搜索框支持按剧名搜索红果短剧（如「总裁」「重生」「逆袭」），结果同样是可上下刷的列表，可随时「返回热播」。
- **频道**：🔥 热播 / 🎬 真人 / 🎨 漫剧 / 🤖 AI剧 四个热播榜切换。
- **播放**：点击海报或「立即播放」进入全屏播放器；**点击画面暂停/继续**（网页端与客户端 mpv 均支持）；**时间进度条**始终显示在画面下方（含当前时间/总时长、拖动跳转、播放/暂停、倍速、全屏）；**上滑/下滑（触屏）或滚轮**切换上下集；底部还可直接选 1–N 集、上一集/下一集、自动下一集（可从最新一集开始），并记住每部剧上次看到的集数。
- **播放器差异**：网页端使用浏览器内置 `<video>`（当前版本红果片源为 HEVC，需浏览器支持 HEVC 硬件解码，Chrome/Edge 一般可用）；Windows 客户端内 WebView2 不支持 HEVC，会自动改用内置 **mpv 原生硬解**（带进度、倍速、全屏控制）。
- **实现说明**：接入 [aar0u/CatVodSpiderJS](https://github.com/aar0u/CatVodSpiderJS) 的 Hongguo JS Spider（vendored 于 `src/lib/hongguo/vendor/hongguo.js`，仅把 FongMi 宿主模块替换为本目录下的最小 Node 适配层），由服务端 Node 运行；详情/分集与播放地址优先使用 [openhongguo](https://github.com/beilunyang/openhongguo) SDK（WASM，匿名设备档案 + 最新协议签名），失败时回退原 hongguo.js 实现；接口位于 `/api/hongguo/*`（feed / search / detail / play / media / image）。播放时服务端下载 CENC-AES-CTR 加密的 MP4 并用 ClearKey 解密（解密实现来自 [zfdang/hongguo-open-player](https://github.com/zfdang/hongguo-open-player)），解密文件缓存在系统临时目录 `libretv-hongguo-media`（约 30 分钟，自动清理），通过支持 Range 的本地流提供给播放器；封面经 `/api/hongguo/image` 代理补 Referer。
- **注意**：红果接口与签名由第三方脚本维护，若平台协议变化可能需要同步上游脚本；播放需本机能够访问红果相关域名；视频仅在线播放，不会保存到你的网盘或媒体库。

## 界面截图

### 网页端

| 首页 | 播放页 |
| --- | --- |
| ![网页端 - 首页](docs/screenshots/web-01-home.jpg) | ![网页端 - 播放页](docs/screenshots/web-03-watch.jpg) |
| **配置视频源**（点播源订阅管理） | |
| ![网页端 - 配置视频源](docs/screenshots/web-02-sources.jpg) | |

### Windows 客户端

| 首页 | 播放页（mpv 原生硬解） |
| --- | --- |
| ![客户端 - 首页](docs/screenshots/client-01-home.jpg) | ![客户端 - 播放页](docs/screenshots/client-04-watch.jpg) |
| **配置视频源**（点播源订阅管理） | **选择网盘集数**（自动展开平铺） |
| ![客户端 - 配置视频源](docs/screenshots/client-02-sources.jpg) | ![客户端 - 选择网盘集数](docs/screenshots/client-03-drive.jpg) |

> 网盘集数选择界面在网页端与客户端为同一套组件；网页端需先在「设置 → 源管理 → 网盘」登录对应网盘账号。

## 部署

### Docker（上游镜像）

```bash
# 在 .env 中设置 PASSWORD
echo "PASSWORD=your-password" > .env
docker compose pull && docker compose up -d
```

环境变量与上游一致（`PASSWORD`、`PROXY_SECRET`、`DEFAULT_SOURCES`、`DEFAULT_SUBSCRIPTIONS`、`DEFAULT_LIVE_SOURCES`、`HTTPS_PROXY` 等），详见上游文档：[部署文档](https://libretv.is-an.org/wiki/Deployment.html)。

### 手动运行（本分支）

```bash
npm install
npm run build
npm start   # 监听 8080
```

> `.env.local` 可配置 `DEFAULT_SUBSCRIPTIONS`（默认数据源订阅）、`SOURCE_ALLOW_PRIVATE` 等。

### Windows 客户端

安装包在 `desktop-client/native/dist/`（Lite / Offline 两个版本），安装向导可选择安装目录（默认 `%LOCALAPPDATA%\Programs\LibreTV Native`），支持便携安装。打版本 tag（如 `v0.0.1`）时会由 `.github/workflows/release-windows.yml` 自动构建并上传安装包到对应 Release。首次更新后请在「设置 → 源管理 → 网盘」扫码一次。

从源码构建客户端：

```powershell
npm ci
Set-Location desktop-client/native
python .\fetch-tools.py
powershell -NoProfile -ExecutionPolicy Bypass -File .\build-installer.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\test-installer.ps1
```

完整说明（构建依赖、诊断模式、测试脚本）见 [desktop-client/native/README.md](desktop-client/native/README.md)。

## 网盘播放

1. 「设置 → 源管理 → 网盘」中连接自己的账号（夸克 / 百度扫码，UC 粘贴本人会话 Cookie）
2. 粘贴完整分享链接或整段分享文字（可含提取码），或从影片详情点「网盘播放」
3. 选择网盘后自动展开全部集数，点任意一集 → 自动转存到你的 `/LibreTV` 目录并播放；重复播放复用已转存文件

详细兼容范围与账号安全说明见 [docs/source-formats.md](docs/source-formats.md)。

## 数据源订阅

「设置 → 源管理 → 数据源订阅」填入订阅地址（LibreTV-SourceList JSON / TVBox 配置 / 接口目录），自动导入点播源与直播源；部署者可用 `DEFAULT_SUBSCRIPTIONS` 预置。格式与兼容性说明见 [docs/source-formats.md](docs/source-formats.md) 与上游 [数据源文档](https://libretv.is-an.org/wiki/Data-Sources.html)。

## 开发

```bash
npm install
PASSWORD=dev-password npm run dev   # http://localhost:8080
npm test                            # 核心库单元测试（网盘 / CMS / m3u8 / ssrf / skip-marks 等）
npm run typecheck
npm run lint
```

Windows 客户端离线回归：

```bash
node desktop-client/native/test-web-restart.cjs    # 需先 npm run build
```

## 与上游的差异同步

本分支基于上游 `2.24.1`（commit `ddb96fd`）。上游更新后可按需 cherry-pick；网盘、桌面客户端相关代码集中在：

```
src/lib/drive/          # 网盘登录 / 分享 / 转存 / 播放流
src/lib/drives.ts       # 分享口令解析
src/components/drive-panel.tsx  # 网盘选择 UI（标签页 + 平铺集数）
src/app/api/drive/      # 网盘 API 与本地流代理
desktop-client/         # Windows 原生客户端（宿主 / WebView / mpv）
```

## 许可与致谢

- 上游项目：[LibreSpark/LibreTV](https://github.com/LibreSpark/LibreTV)（AGPL-3.0）
- 本分支同样以 [AGPL-3.0-or-later](LICENSE) 开源
- Windows 客户端使用了 Node.js、mpv/libmpv（LGPL）、WebView2 等第三方组件，许可清单见 `desktop-client/native/ThirdParty.txt`

> ⚠️ 本项目不存储、不制作任何视频内容，仅提供第三方公开资源的解析与播放能力；请支持正版。
