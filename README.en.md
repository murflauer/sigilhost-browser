![SigilHost Browser](docs/cover-en.png)

# SigilHost Browser

[Русский](README.md) | **English** | [فارسی (ایران)](README.fa.md) | [Türkmençe (Türkmenistan)](README.tk.md) | [简体中文 (中国)](README.zh.md)

A free Chrome extension that routes browser traffic through your subscription. Works with SigilHost subscriptions and any other subscriptions with VLESS, VMess, Trojan, and Shadowsocks servers. The proxy works only inside Chrome and does not change Windows settings.

## Features

- Connect and disconnect with a single button; a green `ON` badge on the extension icon.
- Server list: 5 rows are visible at once, the rest by scrolling; without addresses or domains.
- Ping of all servers is checked automatically when the popup opens and runs in parallel: green up to 300 ms, yellow up to 600 ms, orange above that, red for "no response" (10-second total limit).
- "Expires" and "Traffic" tiles, profile name, and announcement from the subscription.
- Switching servers on the fly and auto-refreshing the subscription once an hour.
- Deleting the subscription with double confirmation (3 seconds).
- Settings: program version, Xray core, language (Russian, English, Persian, Turkmen, Chinese), and client auto-update.
- Supports any subscription links with `http://` or `https://`; if no scheme is specified, `https://` is added.
- Understands Xray JSON configurations (including the SigilHost response for v2rayNG) and lists of `vless://`, `vmess://`, `trojan://`, `ss://` links (including in base64).

## Installation

1. [Download `sigilhostbrowser.zip`](https://github.com/murflauer/sigilhost-browser/releases/latest) and unzip the archive to a convenient folder.
2. Run `install.cmd` from the unzipped folder. The script registers the local helper for Chrome, Edge, and Chromium.
3. Open `chrome://extensions` and enable "Developer mode".
4. Click "Load unpacked" and select the `extension` folder from the unzipped archive.
5. If Chrome was open before installing the helper, restart it. Pin the icon via the puzzle piece icon on the Chrome toolbar.

## Usage

1. Click the **SigilHost Browser** icon on the Chrome toolbar.
2. Click the chain-link icon, paste the subscription link, and click "Load". The card closes after loading.
3. Ping starts automatically when the popup opens and runs in parallel across all servers: rows fill in as responses arrive, and the whole check takes no more than 10 seconds. Select a server and click "Connect".
4. The circular arrow in the profile card refreshes the subscription; the speedometer re-checks the ping.
5. The "Delete subscription" link in the subscription card: the first click enables confirmation for 3 seconds, the second deletes the subscription (the proxy is disconnected, Xray is stopped).
6. In settings (gear icon), you can change the language, enable or disable auto-update, and check for updates.

## Important to know

- The proxy works only in Chrome (in the profile where the extension is loaded); other programs connect directly. Xray listens only on `127.0.0.1:10808`.
- If you close Chrome with the proxy enabled, `xray.exe` may remain in the background until the next Chrome launch.
- The subscription and settings are stored in `chrome.storage.local`; HWID and logs are stored in `%LOCALAPPDATA%\SigilHostBrowser`.
- HWID headers (`x-hwid`, `x-device-os`, `x-ver-os`, `x-device-model`) are sent to all subscriptions; servers without HWID support ignore them. `x-hwid` is always `sigilhostbrowser`, so `hwid.txt` does not affect the device limit.
- Routing and `geoip`/`geosite` databases are taken from the subscription automatically; if there are no links to the databases, the helper creates working stubs. This section is not shown in settings.
- Client auto-update works via GitHub Releases; it can be turned on or off in the extension settings.

## Uninstallation

1. Disable the proxy with the "Disconnect" button.
2. Remove the extension at `chrome://extensions`.
3. Delete the registry keys `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.sigilhost.xray`, `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.sigilhost.xray`, `HKCU\Software\Chromium\NativeMessagingHosts\com.sigilhost.xray`.
4. Delete the `%LOCALAPPDATA%\SigilHostBrowser` folder and the unzipped `sigilhostbrowser` folder.

## Developers

- The helper is built by the `native\build.ps1` script (requires `csc.exe` from .NET Framework 4.x) and installed by the `install.ps1` script.
- The release archive is built by the `package.ps1` script → `dist\sigilhostbrowser.zip`.
- Checking the Xray configuration: `xray\xray.exe run -test -c <file>`.
- The current client version is `1.0.3`, and the helper version is `1.0.3`.
- Releases and update archives are published on [GitHub Releases](https://github.com/murflauer/sigilhost-browser/releases/latest).
