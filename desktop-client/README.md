> Windows x64 独立安装包与内嵌 mpv 播放器见 [原生客户端](native/README.md)。下文介绍旧版启动器。

# LibreTV Windows 桌面客户端（Rust）

## 设计
本目录包含独立的 Rust 桌面启动器，直接复用上一级 LibreTV 的 Next.js 前端和 API 服务。无须复制前端文件：网页与客户端始终使用同一份主题、天气背景、影片推荐、搜索、直播、播放、历史、收藏、下载管理、设置等代码。

当前第一版采用 Rust + Windows 上已安装的 Microsoft Edge（Chromium 应用窗口模式，Chrome 作为备选），不依赖外部 Rust crate。它不是 Tauri/WebView2 嵌入式宿主、也不是纯 Rust 视频解码器。此方案可以在无法访问 crates.io 的环境中直接编译；将来可以换成 Tauri/Wry 原生 WebView 宿主而不更改业务代码。

## 本机运行
1. 确认上一级目录已有 Node.js、npm 依赖和生产构建。
2. 双击 `dist\LibreTV.exe`。客户端将自动定位上一级项目，后台启动 Next.js，并打开没有普通浏览器标签与地址栏的独立应用窗口。
3. 桌面服务绑定 `127.0.0.1:8098`，与网页预览 8080 相互独立；只允许本机访问。
4. 设置、观看历史、收藏、缓存等保留在客户端专属 Chromium profile 中。网页与客户端使用不同浏览器存储，并不实时同步，可通过 LibreTV 的配置导出/导入迁移设置、观看历史和收藏。

不要单独把 exe 拷贝到其他目录后期待它独立运行；它需要现有 LibreTV 生产构建和 Node.js。可用环境变量 `LIBRETV_PROJECT_DIR` 指向项目根目录；如需使用便携 Node，将可信的 Node.js 可执行文件放到 `desktop-client/runtime/node.exe`。

## 修改前端后重新构建
在 LibreTV 项目根目录运行：
```powershell
powershell -ExecutionPolicy Bypass -File .\desktop-client\build-client.ps1
```

若已成功运行 `npm run build`，可添加 `-SkipWebBuild`。

## 数据与排错
- 默认数据目录：`%LOCALAPPDATA%\LibreTV Desktop`
- 后台日志：`server.log`、`server-error.log`
- 启动失败：`client-error.log`
- 可选环境变量 `LIBRETV_DESKTOP_DATA_DIR` 覆盖独立数据目录。
- `LibreTV.exe --check` 检查项目、构建、浏览器，并写入 `client-check.txt`，不打开窗口。
- 启动器等待首次 Chromium 应用进程退出后关闭自己启动的服务；如果连接了已经运行的 LibreTV 服务，则不会关闭它。
- 端口被其他服务占用时不会尝试终止该进程。

## 未来正式版
待能获取 Tauri/Wry 依赖后，可以进一步实现内嵌 WebView2、托盘、开机启动（可选）、安装包及打包 Node sidecar。当前项目仍为原有 Next.js 服务与 Rust 应用壳，保留网站原生播放能力及网络源配置。

