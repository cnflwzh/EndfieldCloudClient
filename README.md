# 云·终末地桌面客户端

单窗口 Electron 客户端，默认打开 [《云·终末地》官方网页版](https://endfield.hypergryph.com/cloud)。游戏内按 **F12** 打开设置，可调整画质、更换入口或开启「显示性能 HUD」。首次启动使用窗口模式、自动编码、极速接收缓冲和原始画质。

## 启动与打包

Windows 安装包为 `release/1.0.5/云·终末地 安装程序 1.0.5.exe`。阅读并接受第三方客户端免责声明后，可以浏览或输入安装位置。免安装版可直接运行 `release/1.0.5/win-unpacked/EndfieldCloudClient.exe`，请保留整个目录。更新前先结束本局并退出旧版。新旧版本共用登录分区、配置目录与单实例锁。

应用图标使用官网为 Windows 和 macOS 提供的 1024 像素原图。[官方图标清单](https://endfield.hypergryph.com/cloud/manifest.webmanifest)

从源码运行建议使用 Node.js 24 LTS。首次安装会下载锁定版本的 Electron。

```powershell
npm ci
npm start
```

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | TypeScript 严格类型检查 |
| `npm run build` | 编译主进程、沙箱 preload 和 Main World 注入脚本 |
| `npm run test:local` | 打开可手动操作的本地回环页 |
| `npm run smoke` | 在独立临时配置中运行自动化，结束后退出 |
| `npm run pack` | 生成当前平台的免安装目录 |
| `npm run dist` | 使用 electron-builder 打包到 release，Windows 生成 NSIS 安装包 |

构建后也可以用 `npx electron . --test` 直接启动手动回环。自动化会聚焦测试窗口、切换全屏和短暂锁鼠，请让主窗口保持前台。本地回环使用动态 Canvas、两个真实的 PeerConnection 和接收端 video，无需登录、摄像头或外部信令服务。

## 快捷键

同一用户配置第一次打开正式客户端时会显示快捷键提示，点击「知道了」即可关闭。快捷键仅在游戏主窗口聚焦时响应。单独按 F1 至 F10 全部交给游戏，用于角色切换等游戏操作。

| 按键 | 操作 |
| --- | --- |
| F11 或 Alt+Enter | 切换宿主窗口全屏 |
| F12 | 打开或关闭设置，打开时释放鼠标 |
| Ctrl+F5 | 忽略 HTTP 缓存，强制刷新当前网页。进行中的串流会断开，需要重新连接 |
| Ctrl+Shift+G | 打开或聚焦 GPU 诊断 |
| Ctrl+Shift+W | 打开或聚焦 WebRTC 诊断 |
| Ctrl+Shift+Q | 紧急释放鼠标并退出全屏 |

点击 Windows 标题栏右上角 × 或按 Alt+F4 会退出游戏窗口。强制刷新会保留当前网址、登录分区和本地设置。

启用「窗口接管全屏」后，游戏调用 Fullscreen API 时由宿主切换窗口模式。Windows 客户端会同时接管可见游戏元素的锁鼠，使用 Win32 Raw Input 接收相对位移。第一次 Esc 即可传给游戏，长按也能保持宿主全屏。游戏可以在打开菜单时主动释放鼠标。按 F12、切走窗口或按 Ctrl+Shift+Q 都会释放宿主锁鼠。

如果 Windows 无法捕获目标元素，客户端会回退到 Chromium Pointer Lock。关闭接管或使用 macOS、Linux 时也使用浏览器锁鼠；在这条路径上，第一次 Esc 可能只释放鼠标，需要再按一次才能触发游戏的按键菜单。自动化会在输出中标明实际走过的路径。

## 配置与画质

在 F12 面板填写 HTTPS 游戏入口后点「重载」。点击 `Auto / AV1 / H.265 / H.264 / VP9` 可保存接收偏好。点「按此偏好重新连接」会刷新当前游戏页。面板显示本机可选的编码，以及当前连接远端提供的视频编码。若远端只提供 H.264，本局实际码流会继续使用 H.264。在 F12 面板勾选「显示性能 HUD」可查看正在接收的编码。

极速模式将浏览器支持的接收缓冲目标设为零；实际缓冲时间受网络、帧间隔和播放调度影响。切回平滑模式会恢复接收器原先的缓冲设置。

F12 的「请求串流分辨率」提供自动、720p、1080p、1440p、4K 和自定义宽高，单位为物理像素。「4K」向官方网页播放器请求 3840×2160。连接尚未建立时会保存偏好，等播放器同步时应用。选择「自动」会恢复网页的尺寸请求。开启「显示性能 HUD」后，「实收」显示 WebRTC 入站视频的分辨率。云端是否提供请求的尺寸取决于该次会话；更换为其他网页时，需要对方提供兼容的播放器接口。

按 F12 可调锐化、对比度、饱和度和亮度。面板会标明滤镜已应用到游戏画布或视频。「恢复默认画质」会清除客户端叠加的滤镜并恢复视频原有样式。性能 HUD 贴在游戏画面的左上边缘，用一行透明底、带轻微阴影的文字显示。

设置保存在 `app.getPath('userData')/config.json`，Windows 默认位置为 `%APPDATA%\Endfield Cloud Client\config.json`。退出后可直接编辑。登录数据使用独立的 `persist:endfield-cloud` 分区。手动回环使用单独的 `local-test` 配置，自动化使用临时目录。

账号登录由官网处理。主窗口和登录弹窗共享 Chromium 会话，Windows 的 Cookie 数据库位于 `%APPDATA%\Endfield Cloud Client\Partitions\endfield-cloud\Network\Cookies`。从 1.0.5 起，发行包和项目本地的 Electron 均开启 Cookie 落盘加密。旧版已有的 Cookie 会在下次写入时加密。升级后请继续使用开启加密的版本，旧版打开同一份数据可能损坏 Cookie 存储并导致重新登录。此开关只保护 Cookie 值，官网的 Local Storage 和 IndexedDB 有各自的存储方式。[Electron 的 Cookie 加密说明](https://www.electronjs.org/docs/latest/tutorial/fuses#cookieencryption)

## 检查硬解

1. 开始接收游戏画面，按 **F12** 勾选「显示性能 HUD」，再按 F12 收起设置。HUD 显示当前接收编码、解码器、画面尺寸、FPS、码率、RTT、单帧解码、缓冲和丢包率。
2. 看到 **HW 硬解** 和具体实现（如 D3D11VideoDecoder）时，此路视频报告了硬件解码。**SW 软解** 表示软件解码，如 FFmpeg 或 libvpx。单帧解码超过 10 ms 时标黄，超过 16.7 ms 时标红。网页缺少解码字段时，HUD 会短暂查询本机 Chromium 诊断，并按渲染进程、入站报告 ID、SSRC 和视频轨道核对。若仍缺少依据则显示「硬解未知」。关闭 HUD 会停止查询。
3. 按 **Ctrl+Shift+W**，找到收包和 `framesDecoded` 持续增加的连接，展开视频 `inbound-rtp`。检查 `decoderImplementation` 和 `powerEfficientDecoder`，沿 `codecId` 查看实际 MIME 类型。如果缺少对应字段，保留「未知」结论。必要时在重连游戏前先打开诊断页。
4. 按 **Ctrl+Shift+G**，查看 *Graphics Feature Status → Video Decode* 和 *Video Acceleration Information*。这些字段说明系统加速状态与支持的编码档位；当前会话是否使用硬解仍以该路视频的解码器统计为准。

HUD 的码率、单帧解码时间、缓冲时间和丢包率取相邻样本差值。切换连接、重置统计或首个采样周期可能显示 `—`。关闭 HUD 会清除定时器。

## Windows 发行版验证

可对指定版本的免安装程序运行回环冒烟。自动化会操作本机前台键鼠，请在结束游戏后运行。

```powershell
node scripts/smoke.mjs "release/1.0.5/win-unpacked/EndfieldCloudClient.exe"
```

1.0.3 的 Windows 验证使用了发行包内的代码和独立临时配置。

- 安装向导显示中文免责声明，勾选后才能继续，可以浏览或编辑安装目录。验收到选择目录时取消。安装程序与主程序内嵌的 256 像素图标均与官方桌面图标的缩放结果相符。
- F12 设置中的 HUD 开关在页面重载后保持。真实本地 WebRTC 码流由 H.264 切换为 VP9，两次都从 Chromium 诊断匹配到 D3D11 硬解；关闭 HUD 后采样停止。
- 分辨率测试用本地播放器替身记录 SDK 调用，通过 WebRTC 数据通道收到 3840×2160 和自定义 3440×1440 请求。切回自动恢复网页最近请求的尺寸。HUD 继续显示测试视频实际的 640×360。此测试未测量官方服务器的 4K 输出。
- 对同一张色卡逐项操作四个滑块，Canvas 和 WebRTC 接收视频的最终合成像素均发生变化；每次恢复默认后，像素均恢复到基线。

1.0.2 的针对性回归使用独立配置和隐藏测试窗口，加载 Windows 发行包内的主进程与 preload。在本地 WebRTC 回环中，向窗口发送原生关闭消息后，设置了 `beforeunload` 拦截的页面成功退出。模拟漏收松键和刷新途中按键时，Ctrl+F4 均成功唤出或收起面板；网页已有模态弹窗时设置面板也可交互。Ctrl+F5 重新请求了仍在有效期内的缓存资源，保留了当前地址与会话存储，回环视频恢复解码。

以下为 2026-12-07 在 Windows x64 对 1.0.0 免安装版的验收记录。退出码为 0，运行时为 Electron 45.6.1 和 Chromium 156.0.8078.129。

- 全屏锁鼠时，短按 Esc 收到按下与释放，长按收到按下、重复和释放。模拟游戏菜单第一次 Esc 打开并解锁，再按一次关闭并重新锁鼠。测试期间 Blink HTML 全屏进入次数为 0。
- Win32 送入的鼠标位移 `(13, 7)` 与按住左键时的反向位移 `(-25, -13)` 均精确到达接收元素。打开设置面板、紧急退出及窗口失焦均成功解除系统光标约束。
- 本地 VP9 视频真实解码至 640×360，编码偏好 API 和 SDP 回退都保留了关联 RTX。HUD 隐藏后两个采样周期内没有新的遥测调用。刷新、重定向、画质持久化及两种诊断窗口关闭均通过断言。
- 当前设备报告 H.265 接收能力。本次 VP9 回环未报告解码器实现，HUD 显示硬解未知。退出阶段 Chromium 记录了一条 GPU command-buffer 状态错误。正式账号进游戏后的登录、支付、串流表现及硬解状态尚待实机验收。
