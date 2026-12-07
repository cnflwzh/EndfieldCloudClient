# 云终末地第三方客户端

用 Electron 在独立窗口中游玩[《云·终末地》官方网页版](https://endfield.hypergryph.com/cloud)。本项目由社区开发，账号登录、云游戏时长和支付由官网处理。

**F11** 切换全屏，**F12** 打开设置。设置中可以开启性能 HUD，调整锐化、对比度、饱和度和亮度，或选择编码偏好与请求分辨率。HUD 的「实收」显示 WebRTC 实际收到的分辨率；选择 4K 后仍取决于云端提供的码流。

| 快捷键 | 操作 |
| --- | --- |
| F11 / Alt+Enter | 切换全屏 |
| F12 | 打开或收起设置 |
| Ctrl+F5 | 强制刷新并重新连接 |
| Ctrl+Shift+Q | 释放鼠标并退出全屏 |
| Ctrl+Shift+G / Ctrl+Shift+W | 打开 GPU / WebRTC 诊断 |

## 在 Windows 上运行

安装 Node.js 24 LTS，在项目目录执行：

```powershell
npm ci
npm start
```

`npm run dist` 在 `release/<版本>/` 下生成可选择安装位置的安装程序及免安装版。免安装版请保留整个 `win-unpacked` 目录，运行其中的 `EndfieldCloudClient.exe`。

配置文件位于 `%APPDATA%\Endfield Cloud Client\config.json`。登录 Cookie 由 Electron 加密保存。开发时可用 `npm run typecheck` 检查类型，用 `npm run smoke` 运行独立配置的 WebRTC 回环；冒烟测试会短暂使用前台键鼠。

## 许可证

项目源码采用 [GNU AGPL-3.0-only](LICENSE)。应用图标取自游戏官网，权利归原权利人所有，详见[第三方声明](NOTICE.md)。
