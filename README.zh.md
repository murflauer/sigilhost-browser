![SigilHost Browser](docs/cover-zh.png)

# SigilHost Browser

[Русский](README.md) | [English](README.en.md) | [فارسی (ایران)](README.fa.md) | [Türkmençe (Türkmenistan)](README.tk.md) | **简体中文 (中国)**

免费的 Chrome 扩展，通过你的订阅转发浏览器流量。适用于 SigilHost 订阅以及任何包含 VLESS、VMess、Trojan 和 Shadowsocks 服务器的其他订阅。代理仅在 Chrome 内部生效，不会更改 Windows 设置。

## 功能

- 一键连接和断开；扩展图标上显示绿色的 `ON` 徽标。
- 服务器列表：同时显示 5 行，其余通过滚动查看；不显示地址和域名。
- 打开弹窗时会自动并行检测所有服务器的延迟：300 毫秒以内为绿色，600 毫秒以内为黄色，更高为橙色，红色表示「无响应」（总计限时 10 秒）。
- 「到期」和「流量」信息块、配置名称以及来自订阅的公告。
- 实时切换服务器，以及每小时自动更新一次订阅。
- 删除订阅需二次确认（3 秒）。
- 设置：程序版本、Xray 内核、语言（俄语、英语、波斯语、土库曼语、中文）以及客户端自动更新。
- 支持任何 `http://` 或 `https://` 订阅链接；如果未指定协议，会自动添加 `https://`。
- 支持 Xray JSON 配置（包括 SigilHost 为 v2rayNG 提供的响应）以及 `vless://`、`vmess://`、`trojan://`、`ss://` 链接列表（包括 base64 编码）。

## 安装

1. 下载 [`sigilhostbrowser.zip`](https://github.com/murflauer/sigilhost-browser/releases/latest) 并将压缩包解压到任意方便的位置。
2. 从解压后的文件夹中运行 `install.cmd`。该脚本会为 Chrome、Edge 和 Chromium 注册本地助手。
3. 打开 `chrome://extensions` 并开启「开发者模式」。
4. 点击「加载已解压的扩展程序」，然后选择解压后文件夹中的 `extension` 文件夹。
5. 如果 Chrome 在安装助手之前就已打开，请重启它。通过 Chrome 工具栏上的拼图图标固定扩展图标。

## 使用方法

1. 点击 Chrome 工具栏上的 **SigilHost Browser** 图标。
2. 点击链条图标，粘贴订阅链接，然后点击「加载」。加载完成后卡片会自动关闭。
3. 打开弹窗后会自动开始检测，所有服务器并行测试：各行随响应到达逐步填充，整个检测不超过 10 秒。选择服务器并点击「连接」。
4. 配置卡片中的圆形箭头用于更新订阅，速度计用于重新检测延迟。
5. 订阅卡片中的「删除订阅」链接：第一次点击会进入 3 秒确认状态，第二次点击会删除订阅（代理断开，Xray 停止）。
6. 在设置（齿轮）中，可以切换语言、开启或关闭自动更新以及检查更新。

## 重要说明

- 代理仅在 Chrome 中生效（即加载扩展的那个配置文件）；其他程序直接连接网络。Xray 仅监听 `127.0.0.1:10808`。
- 如果在代理开启时关闭 Chrome，`xray.exe` 可能会在后台保留到下次启动 Chrome。
- 订阅和设置保存在 `chrome.storage.local` 中；HWID 和日志保存在 `%LOCALAPPDATA%\SigilHostBrowser` 中。
- HWID 请求头（`x-hwid`、`x-device-os`、`x-ver-os`、`x-device-model`）会发送到所有订阅；不支持 HWID 的服务器会忽略它们。`x-hwid` 始终为 `sigilhostbrowser`，因此 `hwid.txt` 不会影响设备数量限制。
- 路由和 `geoip`/`geosite` 数据库会自动从订阅中获取；如果没有数据库链接，助手会创建可用的占位文件。设置中不显示这一部分。
- 客户端自动更新通过 GitHub Releases 实现；可在扩展设置中开启或关闭。

## 卸载

1. 点击「断开连接」按钮关闭代理。
2. 在 `chrome://extensions` 中删除扩展。
3. 删除注册表项 `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.sigilhost.xray`、`HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.sigilhost.xray`、`HKCU\Software\Chromium\NativeMessagingHosts\com.sigilhost.xray`。
4. 删除 `%LOCALAPPDATA%\SigilHostBrowser` 文件夹和解压后的 `sigilhostbrowser` 文件夹。

## 面向开发者

- 本地助手通过脚本 `native\build.ps1` 构建（需要 .NET Framework 4.x 的 `csc.exe`），并通过脚本 `install.ps1` 安装。
- 发布用压缩包通过脚本 `package.ps1` 构建 → `dist\sigilhostbrowser.zip`。
- 检查 Xray 配置：`xray\xray.exe run -test -c <file>`。
- 当前客户端版本为 `1.0.3`，助手版本为 `1.0.3`。
- 发布版本和更新压缩包发布在 [GitHub Releases](https://github.com/murflauer/sigilhost-browser/releases/latest) 页面。
