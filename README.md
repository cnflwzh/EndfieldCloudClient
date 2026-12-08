# 云终末地第三方客户端

用 Electron 在独立窗口中游玩[《云·终末地》官方网页版](https://endfield.hypergryph.com/cloud)。本项目由社区开发，账号登录、云游戏时长和支付由官网处理。

**F11** 切换全屏，**F12** 打开设置。设置中可以开启性能 HUD，调整锐化、对比度、饱和度和亮度，或选择编码偏好与请求分辨率。HUD 的「实收」显示 WebRTC 实际收到的分辨率；选择 4K 后仍取决于云端提供的码流。

在 **F12 → 游戏与窗口 → 防断线** 开启后，客户端每 5 分钟向正在串流的游戏按一次空格。默认关闭，空格可能触发跳跃等游戏动作。打开设置、在输入框打字或使用充值子窗口时会跳过当次按键。

游戏窗口和充值、登录等子窗口默认在页面上方显示完整网址。可直接选中复制，或按 **Ctrl+L**（macOS 为 **⌘L**）全选。**F12 → 游戏与窗口 → 显示当前地址栏** 同时控制这些窗口，并记住选择。

**F12 → 开发与诊断** 可以打开当前游戏页面的开发者工具、GPU 诊断或 WebRTC 诊断。

| 快捷键 | 操作 |
| --- | --- |
| F11 / Alt+Enter | 切换全屏 |
| F12 | 打开或收起设置 |
| Ctrl+F5 | 强制刷新并重新连接 |
| Ctrl+Shift+Q | 释放鼠标并退出全屏 |
| Ctrl+Shift+G / Ctrl+Shift+W | 打开 GPU / WebRTC 诊断 |

## 在 Windows 上运行

从源码运行时，推荐 Node.js 24 LTS（24.11 或更高的 24.x）。也支持 22.18 或更高的 22.x，以及 26 及以上版本。在项目目录执行：

```powershell
npm ci
npm start
```

`npm run dist` 在 `release/<版本>/` 下生成可选择安装位置的安装程序及免安装版。免安装版请保留整个 `win-unpacked` 目录，运行其中的 `EndfieldCloudClient.exe`。

配置文件位于 `%APPDATA%\Endfield Cloud Client\config.json`。登录 Cookie 由 Electron 加密保存。开发时可用 `npm run typecheck` 检查类型，用 `npm run smoke` 运行独立配置的 WebRTC 回环；冒烟测试会短暂使用前台键鼠。

## 许可证

项目源码采用 [GNU AGPL-3.0-only](LICENSE)。应用图标取自游戏官网，权利归原权利人所有，详见[第三方声明](NOTICE.md)。
