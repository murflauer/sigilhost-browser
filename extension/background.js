import {
  CORE_FALLBACK,
  PING_BUDGET_MS,
  PING_URL,
  SOCKS_PORT,
  buildPingOutbound,
  buildXrayConfig,
  normalizeSubscriptionUrl,
  parseSubscriptionResponse,
  serverPingKey,
} from "./lib/xray.js";
import { detectLanguage, translate } from "./lib/i18n.js";
import { UPDATE_ASSET_NAME, UPDATE_INTERVAL_MINUTES, UPDATE_REPO } from "./lib/config.js";

const HOST_NAME = "com.sigilhost.xray";
const PROXY = { scheme: "socks5", host: "127.0.0.1", port: SOCKS_PORT };
const SCOPE = "regular";
const BYPASS = ["localhost", "127.0.0.1", "[::1]", "<local>"];
const REFRESH_ALARM = "sigilhost-subscription-refresh";
const REFRESH_MINUTES = 60;
const UPDATE_ALARM = "sigilhost-client-update";
const PING_CALL_TIMEOUT_MS = PING_BUDGET_MS + 5000;
const HOST_MISSING =
  "Локальный помощник SigilHost Browser не установлен. Запустите install.ps1 в папке sigilhostbrowser и перезапустите Chrome.";
const DEFAULTS = {
  subscriptionUrl: "",
  servers: [],
  selectedIndex: 0,
  profile: null,
  connected: false,
  announce: "",
  pings: {},
  language: "",
  autoUpdate: true,
  geoAssets: null,
};

let pingInFlight = null;
let loadPromise = null;
let loadEpoch = 0;
let dataEpoch = 0;
let updateInFlight = null;
let opQueue = Promise.resolve();
let busyOps = 0;

function exclusive(task) {
  busyOps += 1;
  const run = opQueue.then(task, task);
  opQueue = run.then(
    () => {
      busyOps -= 1;
    },
    () => {
      busyOps -= 1;
    },
  );
  return run;
}

async function describeError(error, fallbackKey) {
  const lang = await currentLanguage();
  const code = (error && error.code) || fallbackKey || "";
  const text = code ? translate(lang, code, (error && error.params) || null) : "";
  if (text && text !== code) return text;
  return (error && error.message) || text || "";
}

function codedError(code, message, params) {
  const error = new Error(message || code || "");
  error.code = code || "";
  error.params = params || null;
  return error;
}

function errorResult(code, message, params) {
  return { ok: false, code: code || "", error: message || "", params: params || null };
}

function hostFailure(error, fallbackCode) {
  if (error && error.code) return errorResult(error.code, error.message, error.params);
  return errorResult(fallbackCode || "", error && error.message ? error.message : String(error));
}

function callHost(message, timeoutMs = 30000, onProgress) {
  return new Promise((resolve, reject) => {
    let port;
    try {
      port = chrome.runtime.connectNative(HOST_NAME);
    } catch {
      reject(codedError("errHostMissing", HOST_MISSING));
      return;
    }
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        port.disconnect();
      } catch {
        // порт уже закрыт
      }
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, codedError("errHostTimeout", "Локальный помощник не ответил вовремя.")),
      timeoutMs,
    );
    port.onMessage.addListener((msg) => {
      if (onProgress && msg && msg.progress === true) {
        try {
          onProgress(msg);
        } catch {
          // ошибка обработки промежуточного результата не должна ломать пинг
        }
        return;
      }
      finish(resolve, msg);
    });
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError ? chrome.runtime.lastError.message : "";
      if (/not found|Access to the specified native messaging host|not registered/i.test(reason)) {
        finish(reject, codedError("errHostMissing", HOST_MISSING));
      } else if (reason) {
        finish(reject, codedError("errHostExited", "Локальный помощник завершился: " + reason, { reason }));
      } else {
        finish(reject, codedError("errHostDisconnected", "Локальный помощник закрыл соединение без ответа."));
      }
    });
    try {
      port.postMessage(message);
    } catch (error) {
      finish(reject, error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function setProxy() {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.set(
      {
        value: {
          mode: "fixed_servers",
          rules: { singleProxy: PROXY, bypassList: BYPASS },
        },
        scope: SCOPE,
      },
      () => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve();
      },
    );
  });
}

function clearProxy() {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.clear({ scope: SCOPE }, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

async function currentLanguage() {
  try {
    const stored = await chrome.storage.local.get("language");
    return detectLanguage(stored.language, chrome.i18n.getUILanguage());
  } catch {
    return detectLanguage("", chrome.i18n.getUILanguage());
  }
}

async function updateBadge(connected) {
  await chrome.action.setBadgeText({ text: connected ? "ON" : "" });
  if (connected) await chrome.action.setBadgeBackgroundColor({ color: "#1f7a3d" });
  const lang = await currentLanguage();
  await chrome.action.setTitle({ title: translate(lang, connected ? "badgeOn" : "badgeOff") });
}

async function getState() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

async function startConnection(state) {
  const server = state.servers[state.selectedIndex];
  if (!server) throw codedError("errNeedServer", "Сначала загрузите подписку и выберите сервер.");
  const result = await callHost({ cmd: "start", config: buildXrayConfig(server) }, 20000);
  if (!result || !result.ok) {
    throw codedError(
      (result && result.code) || "errXrayStart",
      (result && result.error) || "Xray не запустился.",
      result && result.params,
    );
  }
  await setProxy();
  await chrome.storage.local.set({ connected: true });
  await updateBadge(true);
}

async function stopConnection() {
  try {
    await clearProxy();
  } catch (error) {
    console.warn("SigilHost Xray: не удалось снять прокси Chrome:", error);
    throw codedError("errDisconnectFailed", "Не удалось снять прокси Chrome: " + (error.message || String(error)));
  }
  try {
    await callHost({ cmd: "stop" }, 8000);
  } catch (error) {
    console.warn("SigilHost Xray:", error);
  }
  await chrome.storage.local.set({ connected: false });
  await updateBadge(false);
}

async function safeStopConnection() {
  try {
    await stopConnection();
  } catch (error) {
    console.warn("SigilHost Xray: не удалось очистить состояние подключения:", error);
  }
}

function pickDefaultServer(servers) {
  const auto = servers.findIndex((server) => /автоматический\s*$/i.test(String(server.name || "").trim()));
  if (auto >= 0) return auto;
  const regular = servers.findIndex((server) => !/конкурс|tg[- ]?канал/i.test(String(server.name || "")));
  return regular >= 0 ? regular : 0;
}

async function scheduleRefresh(delayMinutes = REFRESH_MINUTES) {
  try {
    await chrome.alarms.create(REFRESH_ALARM, {
      delayInMinutes: delayMinutes,
      periodInMinutes: REFRESH_MINUTES,
    });
  } catch (error) {
    console.warn("SigilHost: не удалось запланировать обновление подписки", error);
  }
}

async function ensureRefreshAlarm() {
  const state = await getState();
  if (!state.subscriptionUrl) return;
  try {
    const existing = await chrome.alarms.get(REFRESH_ALARM);
    if (!existing) await scheduleRefresh();
  } catch (error) {
    console.warn("SigilHost: не удалось проверить таймер обновления подписки", error);
  }
}

async function syncGeoAssets(parsed, forceAssets) {
  try {
    const res = await callHost(
      {
        cmd: "assets",
        assets: parsed.assets || {},
        geoipCodes: parsed.geoipCodes || [],
        geositeCodes: parsed.geositeCodes || [],
        force: Boolean(forceAssets),
      },
      120000,
    );
    if (res && res.ok) {
      return { geoip: res.geoip || "", geosite: res.geosite || "" };
    }
    console.warn("SigilHost: не удалось подготовить базы geoip/geosite:", res && res.error ? res.error : "");
  } catch (error) {
    console.warn("SigilHost: не удалось подготовить базы geoip/geosite:", error);
  }
  return null;
}

function loadSubscription(rawUrl, guardUrl, forceAssets = false) {
  loadEpoch += 1;
  const epoch = loadEpoch;
  const job = (async () => {
    try {
      return await loadSubscriptionNow(rawUrl, epoch, guardUrl, forceAssets);
    } catch (error) {
      return hostFailure(error, "errLoadFailed");
    }
  })();
  const tracked = job.finally(() => {
    if (loadPromise === tracked) loadPromise = null;
  });
  loadPromise = tracked;
  return job;
}

async function loadSubscriptionNow(rawUrl, epoch, guardUrl, forceAssets) {
  const raw = String(rawUrl || "").trim();
  const url = normalizeSubscriptionUrl(raw);
  if (!url) {
    return raw
      ? errorResult("errHttpsOnly", "Ссылка должна начинаться с http:// или https://")
      : errorResult("noticeEnterUrl", "Вставьте ссылку подписки, например https://example.com/sub/...");
  }

  let response;
  try {
    response = await callHost({ cmd: "fetch", url }, 35000);
  } catch (error) {
    return hostFailure(error, "errFetchFailed");
  }
  if (!response || !response.ok) {
    return errorResult(
      (response && response.code) || "errFetchFailed",
      (response && response.error) || "Не удалось получить подписку.",
      response && response.params,
    );
  }

  const parsed = parseSubscriptionResponse(response, url);
  if (parsed.error) {
    const result = errorResult(parsed.code || "errFetchFailed", parsed.error, parsed.params || null);
    if (parsed.announce) result.announce = parsed.announce;
    return result;
  }
  if (!parsed.servers.length) return errorResult("errNoServers", "В подписке нет серверов.");

  if (epoch !== loadEpoch) return errorResult("errLoadCanceled", "Загрузка отменена.");

  const geoAssets = await syncGeoAssets(parsed, forceAssets);

  if (epoch !== loadEpoch) return errorResult("errLoadCanceled", "Загрузка отменена.");
  const previous = await getState();
  if (epoch !== loadEpoch) return errorResult("errLoadCanceled", "Загрузка отменена.");
  if (guardUrl && previous.subscriptionUrl !== guardUrl) {
    return errorResult("errSubChanged", "Подписка изменилась во время обновления.");
  }
  const sameUrl = previous.subscriptionUrl === url;
  const selectedIndex = sameUrl
    ? Math.min(previous.selectedIndex, parsed.servers.length - 1)
    : pickDefaultServer(parsed.servers);
  const update = {
    subscriptionUrl: url,
    servers: parsed.servers,
    profile: parsed.profile,
    selectedIndex,
    announce: parsed.announce || "",
    pings: {},
  };
  if (geoAssets) update.geoAssets = geoAssets;
  dataEpoch += 1;
  await chrome.storage.local.set(update);
  await scheduleRefresh();

  let reconnectError = "";
  let reconnectCode = "";
  let reconnectParams = null;
  await exclusive(async () => {
    if (epoch !== loadEpoch) return;
    const current = await getState();
    if (!current.connected) return;
    try {
      await startConnection(current);
    } catch (error) {
      reconnectCode = (error && error.code) || "errConnectFailed";
      reconnectParams = (error && error.params) || null;
      reconnectError = await describeError(error, "errConnectFailed");
      await safeStopConnection();
    }
  });
  return { ok: true, state: await getFullState(), reconnectError, reconnectCode, reconnectParams };
}

async function refreshSubscription() {
  if (loadPromise) return;
  const state = await getState();
  const url = state.subscriptionUrl;
  if (!url) return;
  const res = await loadSubscription(url, url, false);
  if (!res || !res.ok) {
    console.warn("SigilHost: не удалось автоматически обновить подписку:", res && res.error ? res.error : "");
  } else if (res.reconnectError) {
    console.warn("SigilHost: подписка обновлена, но подключение не восстановлено:", res.reconnectError);
  }
}

async function deleteSubscription() {
  loadEpoch += 1;
  dataEpoch += 1;
  await stopConnection();
  await chrome.storage.local.set({
    subscriptionUrl: "",
    servers: [],
    selectedIndex: 0,
    profile: null,
    announce: "",
    pings: {},
    geoAssets: null,
    connected: false,
  });
  try {
    await chrome.alarms.clear(REFRESH_ALARM);
  } catch {
    // таймер мог не быть создан
  }
  return { ok: true, state: await getFullState() };
}

async function selectServer(index) {
  const state = await getState();
  const next = Number(index);
  if (!Number.isInteger(next) || next < 0 || next >= state.servers.length) {
    return errorResult("errServerNotFound", "Сервер не найден.");
  }
  await chrome.storage.local.set({ selectedIndex: next });
  if (state.connected) {
    try {
      await startConnection(await getState());
    } catch (error) {
      await safeStopConnection();
      return {
        ok: false,
        code: error.code || "errConnectFailed",
        error: await describeError(error, "errConnectFailed"),
        state: await getFullState(),
      };
    }
  }
  return { ok: true, state: await getFullState() };
}

async function connect() {
  try {
    await startConnection(await getState());
    return { ok: true, state: await getFullState() };
  } catch (error) {
    await safeStopConnection();
    return {
      ok: false,
      code: error.code || "errConnectFailed",
      error: await describeError(error, "errConnectFailed"),
      state: await getFullState(),
    };
  }
}

async function disconnect() {
  try {
    await stopConnection();
  } catch (error) {
    return {
      ok: false,
      code: error.code || "errDisconnectFailed",
      error: await describeError(error, "errDisconnectFailed"),
      state: await getFullState(),
    };
  }
  return { ok: true, state: await getFullState() };
}

function pingSignature(state) {
  return state.servers.map(serverPingKey).join("|");
}

function pingValue(value) {
  const ms = Number(value);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : -1;
}

async function pingServers() {
  if (pingInFlight) return pingInFlight;
  pingInFlight = (async () => {
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const state = await getState();
        if (!state.servers.length) return { ok: true, pings: {} };
        const previousPings = state.pings && typeof state.pings === "object" ? state.pings : {};
        const signature = pingSignature(state);
        const epoch = dataEpoch;
        const pings = {};
        const restorePings = async () => {
          if (epoch !== dataEpoch) return;
          try {
            await chrome.storage.local.set({ pings: previousPings });
          } catch {
            // не удалось вернуть прежние значения — попробуем в следующий раз
          }
        };
        const targets = state.servers.map((server) => ({
          key: serverPingKey(server),
          outbound: buildPingOutbound(server),
        }));
        const timeout = PING_CALL_TIMEOUT_MS;
        await chrome.storage.local.set({ pings: {} });
        let writeChain = Promise.resolve();
        let flushQueued = false;
        // Параллельная проверка присылает результаты почти одновременно: объединяем
        // записи в storage, чтобы сотня серверов не растягивала завершение проверки.
        const flushProgress = () => {
          if (flushQueued) return;
          flushQueued = true;
          writeChain = writeChain
            .then(async () => {
              flushQueued = false;
              if (epoch !== dataEpoch) return;
              const current = await getState();
              if (epoch !== dataEpoch || pingSignature(current) !== signature) return;
              const stored = current.pings && typeof current.pings === "object" ? current.pings : {};
              await chrome.storage.local.set({ pings: { ...stored, ...pings } });
            })
            .catch(() => {
              flushQueued = false;
            });
        };
        const onProgress = (msg) => {
          const key = String((msg && msg.key) || "");
          if (!key) return;
          pings[key] = pingValue(msg.ms);
          flushProgress();
        };
        let result;
        try {
          result = await callHost(
            {
              cmd: "ping",
              url: PING_URL,
              targets,
              budgetMs: PING_BUDGET_MS,
              timeoutMs: PING_BUDGET_MS,
              stream: true,
            },
            timeout,
            onProgress,
          );
        } catch (error) {
          await writeChain;
          await restorePings();
          return hostFailure(error, "errPingMeasure");
        }
        await writeChain;
        if (!result || !result.ok) {
          await restorePings();
          return errorResult(
            (result && result.code) || "errPingMeasure",
            (result && result.error) || "Не удалось измерить пинг.",
            result && result.params,
          );
        }
        const current = await getState();
        if (epoch !== dataEpoch || pingSignature(current) !== signature) continue;
        const raw = result.results && typeof result.results === "object" ? result.results : {};
        const finalPings = {};
        state.servers.forEach((server) => {
          const key = serverPingKey(server);
          finalPings[key] = key in pings ? pings[key] : pingValue(raw[key]);
        });
        if (epoch !== dataEpoch) continue;
        await chrome.storage.local.set({ pings: finalPings });
        return { ok: true, pings: finalPings };
      }
      return errorResult("errServersChanged", "Список серверов изменился во время проверки.");
    } catch (error) {
      return hostFailure(error, "errPingMeasure");
    }
  })();
  try {
    return await pingInFlight;
  } finally {
    pingInFlight = null;
  }
}

const VERSION_PATTERN = /^\d+(\.\d+){1,3}$/;

function parseVersion(value) {
  return String(value || "")
    .replace(/^v/i, "")
    .split(/[.\-+]/)
    .slice(0, 4)
    .map((part) => parseInt(part, 10) || 0);
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 4; i += 1) {
    if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) > (right[i] || 0) ? 1 : -1;
  }
  return 0;
}

function updateRepoId() {
  const repo = String(UPDATE_REPO || "").trim();
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : "";
}

async function checkForUpdates() {
  const repo = updateRepoId();
  if (!repo) return errorResult("errNoUpdateUrl", "Сервер обновлений не настроен. См. README2.md.");
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "Cache-Control": "no-cache" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error("GitHub HTTP " + res.status);
    const release = await res.json();
    const latest = String(release.tag_name || release.name || "").replace(/^v/i, "");
    if (!VERSION_PATTERN.test(latest)) throw new Error("bad release tag");
    const current = chrome.runtime.getManifest().version;
    if (compareVersions(latest, current) <= 0) {
      return { ok: true, updateAvailable: false, current, latest: current };
    }
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset =
      assets.find((item) => item && item.name === UPDATE_ASSET_NAME) ||
      assets.find((item) => item && /^sigilhostbrowser.*\.zip$/i.test(String(item.name || "")));
    if (!asset || !asset.browser_download_url) throw new Error("asset " + UPDATE_ASSET_NAME + " not found");
    if (!/^https:\/\//i.test(String(asset.browser_download_url))) throw new Error("bad asset url");
    const digest = String(asset.digest || "");
    const match = /^sha256:([0-9a-f]{64})$/i.exec(digest);
    if (!match) throw new Error("sha256 digest is missing for " + UPDATE_ASSET_NAME);
    return {
      ok: true,
      updateAvailable: true,
      current,
      latest,
      version: latest,
      url: asset.browser_download_url,
      sha256: match[1].toLowerCase(),
      size: Number(asset.size) || 0,
    };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return errorResult("errUpdateCheck", message, { error: message });
  }
}

async function waitForUpdateResult(version, since) {
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    try {
      const status = await callHost({ cmd: "status" }, 6000);
      const info = status && status.ok ? status.update : null;
      if (info && String(info.version || "") === version && Number(info.at) >= since - 2000) {
        return Boolean(info.ok);
      }
    } catch {
      // помощник перезапускается после замены файлов — пробуем снова
    }
  }
  return false;
}

async function installUpdate(message) {
  if (updateInFlight) return updateInFlight;
  updateInFlight = (async () => {
    const url = String((message && message.url) || "").trim();
    const version = String((message && message.version) || "").trim();
    const sha256 = String((message && message.sha256) || "").trim().toLowerCase();
    if (!/^https:\/\//i.test(url)) {
      return errorResult("errNoUpdateUrl", "Сервер обновлений не настроен. См. README2.md.");
    }
    if (!VERSION_PATTERN.test(version)) {
      const msg = "Некорректная версия обновления.";
      return errorResult("errUpdateNone", msg, { error: msg });
    }
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      const msg = "Не удалось проверить контрольную сумму обновления.";
      return errorResult("errUpdateApply", msg, { error: msg });
    }
    if (pingInFlight) {
      try {
        await pingInFlight;
      } catch {
        // ошибка пинга не должна блокировать обновление
      }
    }
    const startedAt = Date.now();
    let res;
    try {
      res = await callHost({ cmd: "update", url, sha256, version }, 330000);
    } catch (error) {
      // Связь с помощником оборвалась: установщик мог успеть остановить Xray.
      try {
        await restore();
      } catch {
        // восстановление подключения после неудачного обновления
      }
      if (error && error.code) {
        return errorResult(error.code, error.message, error.params);
      }
      const msg = error && error.message ? error.message : String(error);
      return errorResult("errUpdateApply", msg, { error: msg });
    }
    if (!res || !res.ok) {
      return errorResult(
        (res && res.code) || "errUpdateApply",
        (res && res.error) || "Не удалось установить обновление.",
        res && res.params,
      );
    }
    // Установщик пишет версию из manifest.json внутри архива, а не из тега релиза.
    const expectedVersion = String(res.version || version);
    const applied = await waitForUpdateResult(expectedVersion, startedAt);
    if (!applied) {
      try {
        await restore();
      } catch {
        // восстановление подключения после неудачного обновления
      }
      const msg = "Установщик обновления не завершился.";
      return errorResult("errUpdateApply", msg, { error: msg });
    }
    try {
      await restore();
    } catch {
      // после перезагрузки расширение восстановит состояние само
    }
    setTimeout(() => {
      try {
        chrome.runtime.reload();
      } catch {
        // перезагрузка недоступна
      }
    }, 500);
    return { ok: true, version, scheduled: true, restarting: true };
  })();
  try {
    return await updateInFlight;
  } finally {
    updateInFlight = null;
  }
}

async function ensureUpdateAlarm() {
  try {
    const state = await getState();
    if (!state.autoUpdate || !updateRepoId()) {
      await chrome.alarms.clear(UPDATE_ALARM);
      return;
    }
    const existing = await chrome.alarms.get(UPDATE_ALARM);
    if (!existing) {
      await chrome.alarms.create(UPDATE_ALARM, {
        delayInMinutes: 1,
        periodInMinutes: UPDATE_INTERVAL_MINUTES,
      });
    }
  } catch (error) {
    console.warn("SigilHost: не удалось настроить проверку обновлений", error);
  }
}

async function autoUpdateTick() {
  const state = await getState();
  if (!state.autoUpdate || !updateRepoId()) return;
  const res = await checkForUpdates();
  if (!res || !res.ok || !res.updateAvailable) return;
  const install = await installUpdate(res);
  if (!install || !install.ok) {
    console.warn("SigilHost: автообновление не установлено:", (install && install.error) || "");
  }
}

async function getFullState() {
  const state = await getState();
  let hostAvailable = true;
  let running = false;
  let hostError = "";
  let hostCode = "";
  let hostParams = null;
  let core = CORE_FALLBACK;
  try {
    const status = await callHost({ cmd: "status" }, 8000);
    if (!status || !status.ok) {
      throw codedError(
        (status && status.code) || "errHostTimeout",
        (status && status.error) || "Локальный помощник не ответил вовремя.",
        status && status.params,
      );
    }
    running = Boolean(status.running);
    if (status.core) core = status.core;
  } catch (error) {
    hostAvailable = false;
    hostError = error.message || "";
    hostCode = error.code || "";
    hostParams = error.params || null;
  }
  // Xray мог упасть или быть остановлен установщиком обновления — не оставляем
  // Chrome с прокси на мёртвый порт и connected: true в хранилище.
  if (hostAvailable && state.connected && !running && busyOps === 0) {
    const healed = await exclusive(async () => {
      const fresh = await getState();
      if (!fresh.connected) return false;
      let stillRunning = true;
      try {
        const current = await callHost({ cmd: "status" }, 8000);
        stillRunning = current && current.ok ? Boolean(current.running) : true;
      } catch {
        stillRunning = true;
      }
      if (stillRunning) return false;
      try {
        await clearProxy();
      } catch (error) {
        console.warn("SigilHost Xray: не удалось снять прокси Chrome:", error);
      }
      try {
        await callHost({ cmd: "stop" }, 8000);
      } catch {
        // процесс уже не запущен
      }
      await chrome.storage.local.set({ connected: false });
      try {
        await updateBadge(false);
      } catch {
        // значок обновится при следующем событии
      }
      return true;
    }).catch(() => false);
    if (healed) state.connected = false;
  }
  return { ...state, hostAvailable, running, hostError, hostCode, hostParams, core };
}

async function restore() {
  const state = await getState();
  await ensureRefreshAlarm();
  await ensureUpdateAlarm();
  let hostOk = true;
  let running = false;
  try {
    const status = await callHost({ cmd: "status" }, 8000);
    if (status && status.ok) running = Boolean(status.running);
    else hostOk = false;
  } catch {
    hostOk = false;
  }

  if (hostOk && state.connected && state.servers.length) {
    try {
      await startConnection(state);
      return;
    } catch (error) {
      console.warn("SigilHost Xray: не удалось восстановить подключение", error);
      // startConnection мог успеть запустить Xray до ошибки setProxy/storage.
      try {
        await callHost({ cmd: "stop" }, 8000);
      } catch {
        // игнорируем
      }
    }
  } else if (hostOk && running) {
    try {
      await callHost({ cmd: "stop" }, 8000);
    } catch {
      // игнорируем
    }
  }
  try {
    await clearProxy();
  } catch (error) {
    console.warn("SigilHost Xray: не удалось снять прокси Chrome:", error);
  }
  await chrome.storage.local.set({ connected: false });
  await updateBadge(false);
}

function runBackground(task, label) {
  return exclusive(task).catch((error) => {
    console.warn(label, error);
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message && message.type) {
        case "getState":
          return await getFullState();
        case "loadSubscription":
          return await loadSubscription(message.url, undefined, message.force === true);
        case "deleteSubscription":
          return await exclusive(deleteSubscription);
        case "selectServer":
          return await exclusive(() => selectServer(message.index));
        case "connect":
          return await exclusive(connect);
        case "disconnect":
          return await exclusive(disconnect);
        case "ping":
          return await pingServers();
        case "checkUpdate":
          return await checkForUpdates();
        case "installUpdate":
          return await exclusive(() => installUpdate(message));
        default:
          return errorResult("errUnknownCommand", "Неизвестная команда.");
      }
    } catch (error) {
      return hostFailure(error, "");
    }
  })().then(sendResponse);
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  runBackground(restore, "SigilHost: не удалось восстановить состояние после установки");
});
chrome.runtime.onStartup.addListener(() => {
  runBackground(restore, "SigilHost: не удалось восстановить состояние при запуске");
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm) return;
  if (alarm.name === REFRESH_ALARM) {
    refreshSubscription().catch((error) => {
      console.warn("SigilHost: не удалось обновить подписку по таймеру", error);
    });
  } else if (alarm.name === UPDATE_ALARM) {
    runBackground(autoUpdateTick, "SigilHost: не удалось проверить обновления по таймеру");
  }
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if ("autoUpdate" in changes) {
    ensureUpdateAlarm().catch((error) => {
      console.warn("SigilHost: не удалось перенастроить проверку обновлений", error);
    });
  }
  if ("language" in changes) {
    getState()
      .then((state) => updateBadge(Boolean(state.connected)))
      .catch(() => {});
  }
});

ensureRefreshAlarm().catch(() => {});
ensureUpdateAlarm().catch(() => {});
