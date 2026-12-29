import { CORE_FALLBACK, normalizeSubscriptionUrl, serverPingKey } from "./lib/xray.js";
import {
  LOCALES,
  detectLanguage,
  isRtl,
  localeIntl,
  normalizeLanguage,
  translate,
  translatePlural,
} from "./lib/i18n.js";

const $ = (id) => document.getElementById(id);

const els = {
  settingsBtn: $("settingsBtn"),
  subToggle: $("subToggle"),
  refreshBtn: $("refreshBtn"),
  pingBtn: $("pingBtn"),
  profileName: $("profileName"),
  tileExpire: $("tileExpire"),
  tileTraffic: $("tileTraffic"),
  subCard: $("subCard"),
  subUrl: $("subUrl"),
  subWarn: $("subWarn"),
  loadBtn: $("loadBtn"),
  deleteBtn: $("deleteBtn"),
  notice: $("notice"),
  serverMeta: $("serverMeta"),
  serverList: $("serverList"),
  emptyServers: $("emptyServers"),
  connectBtn: $("connectBtn"),
  connectLabel: $("connectLabel"),
  settingsModal: $("settingsModal"),
  settingsClose: $("settingsClose"),
  settingsVersion: $("settingsVersion"),
  settingsCore: $("settingsCore"),
  settingsLang: $("settingsLang"),
  settingsAutoUpdate: $("settingsAutoUpdate"),
  checkUpdateBtn: $("checkUpdateBtn"),
  installUpdateBtn: $("installUpdateBtn"),
  updateStatus: $("updateStatus"),
};

const DEFAULT_STATE = {
  subscriptionUrl: "",
  servers: [],
  selectedIndex: 0,
  profile: null,
  connected: false,
  announce: "",
  pings: {},
  language: "",
  autoUpdate: true,
  hostAvailable: true,
  running: false,
  hostError: "",
  hostCode: "",
  hostParams: null,
  core: CORE_FALLBACK,
};

let state = { ...DEFAULT_STATE };
let lang = "ru";
let busy = null;
let notice = null;
let subCardOpen = false;
let settingsOpen = false;
let lastListSignature = "";
let lastScrolledIndex = -1;
let pinging = false;
let pingAgain = false;
let fillTimer = 0;
let deleteArmed = false;
let deleteTimer = 0;
let updateState = { state: "idle" };
let lastUpdateInfo = null;
let stateVersion = 0;
let pingsVersion = 0;
let refreshTicket = 0;
let userToggledSubCard = false;
let userEditedSubUrl = false;

function applyRemoteState(next) {
  stateVersion += 1;
  pingsVersion += 1;
  state = { ...DEFAULT_STATE, ...(next || {}) };
}

function isInsecureSubscription(raw) {
  return normalizeSubscriptionUrl(raw).startsWith("http://");
}

function updateSubWarn() {
  const raw = String(els.subUrl.value || "").trim() || state.subscriptionUrl || "";
  const show = subCardOpen && Boolean(raw) && isInsecureSubscription(raw);
  els.subWarn.hidden = !show;
}

function t(key, vars) {
  return translate(lang, key, vars);
}

function tp(key, n) {
  return translatePlural(lang, key, n);
}

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function collapse(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function computeLang(current) {
  let ui = "";
  try {
    ui = chrome.i18n.getUILanguage();
  } catch {
    ui = "";
  }
  return detectLanguage(current && current.language, ui || navigator.language || "");
}

function applyStaticText() {
  document.documentElement.lang = lang;
  document.documentElement.dir = isRtl(lang) ? "rtl" : "ltr";
  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.getAttribute("data-i18n"));
  }
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    el.placeholder = t(el.getAttribute("data-i18n-placeholder"));
  }
  for (const el of document.querySelectorAll("[data-i18n-title]")) {
    el.title = t(el.getAttribute("data-i18n-title"));
  }
  for (const el of document.querySelectorAll("[data-i18n-aria]")) {
    el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria")));
  }
  if (els.settingsLang.options.length) els.settingsLang.value = lang;
}

function syncLanguage() {
  const next = computeLang(state);
  if (next === lang) return;
  lang = next;
  applyStaticText();
}

function errorInfo(res, fallbackKey) {
  if (res && res.code) {
    const text = t(res.code, res.params || {});
    if (text && text !== res.code) {
      return { text, detail: res.error && res.error !== text ? res.error : "" };
    }
  }
  return {
    text: (res && res.error) || (fallbackKey ? t(fallbackKey) : ""),
    detail: "",
  };
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
}

function formatTraffic(info) {
  if (!info) return "—";
  const used = (Number(info.upload) || 0) + (Number(info.download) || 0);
  const total = Number(info.total) || 0;
  if (total > 0) return `${formatBytes(used)} / ${formatBytes(total)}`;
  return `${formatBytes(used)} / ∞`;
}

function expireInfo(info) {
  const ts = Number(info && info.expire) || 0;
  if (ts <= 0) return { tile: "∞", relative: t("lifetime"), expired: false };
  const date = new Date(ts * 1000);
  const tile = date.toLocaleDateString(localeIntl(lang), { day: "2-digit", month: "2-digit", year: "numeric" });
  const now = Date.now();
  if (date.getTime() <= now) return { tile, relative: t("expired"), expired: true };
  const days = Math.max(0, Math.floor((date.getTime() - now) / 86400000));
  if (days >= 365) {
    const years = Math.max(1, Math.floor(days / 365.25));
    return { tile, relative: t("expiresIn", { value: `${years} ${tp("years", years)}` }), expired: false };
  }
  if (days >= 30) {
    const months = Math.floor(days / 30.44);
    return { tile, relative: t("expiresIn", { value: `${months} ${tp("months", months)}` }), expired: false };
  }
  if (days === 0) {
    const hours = Math.max(1, Math.floor((date.getTime() - now) / 3600000));
    return { tile, relative: t("expiresInHours", { value: `${hours} ${tp("hours", hours)}` }), expired: false };
  }
  return { tile, relative: t("expiresIn", { value: `${days} ${tp("days", days)}` }), expired: false };
}

function pingInfo(server) {
  const pings = state.pings && typeof state.pings === "object" ? state.pings : {};
  const key = serverPingKey(server);
  if (!(key in pings)) return { text: "…", quality: "pending", ms: null };
  const ms = Number(pings[key]);
  if (!Number.isFinite(ms) || ms <= 0) return { text: t("pingNoAnswer"), quality: "fail", ms: -1 };
  const rounded = Math.round(ms);
  const quality = rounded <= 300 ? "good" : rounded <= 600 ? "mid" : "bad";
  return { text: t("pingMs", { ms: rounded }), quality, ms: rounded };
}

function serverLabel(server) {
  return collapse(server && server.name) || t("defaultServer");
}

function normalizeAnnounce(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function resolveNotice() {
  if (notice) return notice;
  if (state.hostAvailable === false) {
    const info = state.hostCode
      ? errorInfo({ code: state.hostCode, params: state.hostParams, error: state.hostError }, "errHostMissing")
      : { text: state.hostError || t("errHostMissing"), detail: "" };
    return { kind: "error", text: info.text || t("errHostMissing"), detail: info.detail };
  }
  if (state.announce && !subCardOpen) {
    const text = normalizeAnnounce(state.announce);
    if (text) return { kind: "info", text };
  }
  return null;
}

function renderServers(servers, selected, hasServers) {
  const signature = `${state.subscriptionUrl}|${servers.map((s) => serverLabel(s)).join("|")}`;

  if (signature !== lastListSignature) {
    lastListSignature = signature;
    lastScrolledIndex = -1;
    els.serverList.textContent = "";
    servers.forEach((server, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "server-item";
      button.setAttribute("role", "option");
      button.dataset.index = String(index);

      const name = document.createElement("span");
      name.className = "server-name";

      const ping = document.createElement("span");
      ping.className = "server-ping";

      button.append(name, ping);
      els.serverList.append(button);
    });
  }

  const locked = busy === "load" || busy === "connect" || busy === "select" || busy === "delete";
  const pendingTitle = t("pingPendingTitle");
  const pingTitle = t("pingTitle");
  for (const button of els.serverList.children) {
    const index = Number(button.dataset.index);
    const server = servers[index];
    const active = index === selected;
    const label = serverLabel(server);
    const ping = pingInfo(server);
    const nameEl = button.querySelector(".server-name");
    const pingEl = button.querySelector(".server-ping");

    if (nameEl) nameEl.textContent = label;
    if (pingEl) {
      pingEl.textContent = ping.text;
      pingEl.dataset.quality = ping.quality;
      pingEl.title = ping.quality === "pending" ? pendingTitle : pingTitle;
    }
    button.title = label;
    button.setAttribute("aria-label", `${label}, ${ping.text}`);
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
    button.disabled = locked;
  }

  if (hasServers && selected !== lastScrolledIndex) {
    lastScrolledIndex = selected;
    const activeEl = els.serverList.children[selected];
    if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
  }
}

function updateStatusView() {
  switch (updateState.state) {
    case "uptodate":
      return { kind: "ok", text: t("upToDate") };
    case "available":
      return { kind: "ok", text: t("updateAvailable", { version: updateState.version }) };
    case "nofeed":
      return { kind: "error", text: t("updateNoFeed") };
    case "error": {
      const localized = updateState.code ? t(updateState.code, updateState.params || {}) : "";
      const text = localized && localized !== updateState.code ? localized : updateState.text || t("errUpdateCheck", { error: "" });
      return { kind: "error", text };
    }
    case "installing":
      return { kind: "", text: t("updateInstalling") };
    case "applying":
      return { kind: "", text: t("updateRestarting") };
    default:
      return null;
  }
}

function renderSettings() {
  els.settingsVersion.textContent = chrome.runtime.getManifest().version;
  els.settingsCore.textContent = state.core || CORE_FALLBACK;
  if (els.settingsLang.options.length) els.settingsLang.value = lang;
  els.settingsAutoUpdate.checked = state.autoUpdate !== false;

  const updateBusy =
    updateState.state === "checking" || updateState.state === "installing" || updateState.state === "applying";
  els.checkUpdateBtn.disabled = updateBusy;
  els.checkUpdateBtn.textContent = updateState.state === "checking" ? t("checkingUpdates") : t("checkUpdates");
  els.installUpdateBtn.hidden = updateState.state !== "available";
  els.installUpdateBtn.disabled = updateBusy;
  els.installUpdateBtn.textContent = updateState.state === "installing" ? t("updating") : t("updateNow");

  const status = updateStatusView();
  if (status) {
    els.updateStatus.hidden = false;
    els.updateStatus.textContent = status.text;
    if (status.kind) els.updateStatus.dataset.kind = status.kind;
    else delete els.updateStatus.dataset.kind;
  } else {
    els.updateStatus.hidden = true;
    els.updateStatus.textContent = "";
    delete els.updateStatus.dataset.kind;
  }
}

function render() {
  syncLanguage();
  const servers = Array.isArray(state.servers) ? state.servers : [];
  const hasServers = servers.length > 0;
  const selected = hasServers ? Math.min(Math.max(0, state.selectedIndex), servers.length - 1) : 0;
  const server = hasServers ? servers[selected] : null;
  const profile = state.profile;
  const info = profile ? profile.userinfo : null;
  const connected = Boolean(state.connected);
  const exp = expireInfo(info);

  els.subToggle.setAttribute("aria-expanded", String(subCardOpen));
  els.settingsBtn.setAttribute("aria-expanded", String(settingsOpen));
  els.settingsModal.hidden = !settingsOpen;
  els.refreshBtn.disabled = !state.subscriptionUrl || busy !== null;
  els.pingBtn.disabled = !hasServers || busy !== null || pinging || state.hostAvailable === false;

  els.profileName.textContent =
    !hasServers && !profile ? t("profileConnecting") : (profile && collapse(profile.title)) || "sigilhost";

  els.tileExpire.textContent = info ? exp.tile : "—";
  els.tileTraffic.textContent = info ? formatTraffic(info) : "—";

  els.subCard.hidden = !subCardOpen;
  els.loadBtn.disabled = busy !== null;
  els.loadBtn.textContent = busy === "load" ? t("loading") : t("load");
  els.deleteBtn.hidden = !state.subscriptionUrl;
  els.deleteBtn.disabled = busy !== null;
  els.deleteBtn.classList.toggle("confirm", deleteArmed);
  els.deleteBtn.textContent = deleteArmed ? t("deleteSubConfirm") : t("deleteSub");

  if (!subCardOpen && els.subUrl.dataset.dirty !== "1") {
    els.subUrl.value = state.subscriptionUrl || "";
  }
  updateSubWarn();

  renderServers(servers, selected, hasServers);

  if (server) {
    els.serverMeta.textContent = t("serverMeta", { index: selected + 1, total: servers.length });
  } else {
    els.serverMeta.textContent = busy === "load" ? t("serverLoading") : t("serverNone");
  }
  els.emptyServers.hidden = hasServers;
  els.emptyServers.textContent = busy === "load" ? t("loadingServers") : t("emptyServers");

  els.connectBtn.classList.toggle("connected", connected);
  els.connectBtn.classList.toggle("busy", busy === "connect");
  let connectLabel = t("connect");
  if (busy === "load") connectLabel = t("loadingSub");
  else if (busy === "delete") connectLabel = t("deletingSub");
  else if (busy === "connect") connectLabel = connected ? t("disconnecting") : t("connecting");
  else if (busy === "select") connectLabel = t("switching");
  else if (connected) connectLabel = t("disconnect");
  els.connectLabel.textContent = connectLabel;
  els.connectBtn.setAttribute("aria-busy", String(busy === "connect"));
  // Отключиться должно быть можно даже без локального помощника: иначе прокси
  // Chrome останется включённым на закрытый порт и снять его из интерфейса нельзя.
  const canToggle = connected || state.hostAvailable !== false;
  els.connectBtn.disabled = busy !== null || !canToggle || (!hasServers && !connected);

  const activeNotice = resolveNotice();
  if (activeNotice) {
    els.notice.hidden = false;
    els.notice.dataset.kind = activeNotice.kind;
    const isError = activeNotice.kind === "error";
    els.notice.setAttribute("role", isError ? "alert" : "status");
    els.notice.setAttribute("aria-live", isError ? "assertive" : "polite");
    els.notice.textContent = activeNotice.text;
    els.notice.title = activeNotice.detail || "";
  } else {
    els.notice.hidden = true;
    els.notice.setAttribute("role", "status");
    els.notice.setAttribute("aria-live", "polite");
    els.notice.textContent = "";
    els.notice.title = "";
    delete els.notice.dataset.kind;
  }

  renderSettings();
  scheduleFill();
}

function applyFill() {
  fillTimer = 0;
  const body = document.body;
  body.classList.remove("fill");
  body.style.minHeight = "";
  const natural = body.getBoundingClientRect().height;
  if (window.innerHeight > natural + 1) {
    body.style.minHeight = `${window.innerHeight}px`;
    body.classList.add("fill");
  }
}

function scheduleFill() {
  clearTimeout(fillTimer);
  fillTimer = setTimeout(applyFill, 100);
}

function pingsMissing() {
  const servers = Array.isArray(state.servers) ? state.servers : [];
  if (!servers.length || state.hostAvailable === false) return false;
  const pings = state.pings && typeof state.pings === "object" ? state.pings : {};
  return servers.some((server) => !(serverPingKey(server) in pings));
}

function ensurePings() {
  if (pinging || busy) return;
  if (pingsMissing()) requestPings();
}

function disarmDelete() {
  if (deleteTimer) {
    clearTimeout(deleteTimer);
    deleteTimer = 0;
  }
  deleteArmed = false;
}

function openSettings() {
  if (settingsOpen) return;
  settingsOpen = true;
  render();
  scheduleFill();
  els.settingsClose.focus();
}

function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  render();
  scheduleFill();
  els.settingsBtn.focus();
}

async function checkUpdates() {
  if (updateState.state === "checking" || updateState.state === "installing" || updateState.state === "applying") return;
  updateState = { state: "checking" };
  renderSettings();
  let res;
  try {
    res = await send({ type: "checkUpdate" });
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    res = { ok: false, code: "errUpdateCheck", params: { error: message }, error: message };
  }
  if (!res || !res.ok) {
    if (res && res.code === "errNoUpdateUrl") {
      updateState = { state: "nofeed" };
    } else {
      const info = errorInfo(res, "errUpdateCheck");
      updateState = { state: "error", code: res && res.code, params: res && res.params, text: info.text };
    }
  } else if (res.updateAvailable) {
    lastUpdateInfo = { version: res.version, url: res.url, sha256: res.sha256 || "" };
    updateState = { state: "available", version: res.version };
  } else {
    lastUpdateInfo = null;
    updateState = { state: "uptodate" };
  }
  renderSettings();
  scheduleFill();
}

async function installUpdate() {
  if (!lastUpdateInfo || updateState.state === "installing" || updateState.state === "applying") return;
  updateState = { state: "installing" };
  renderSettings();
  let res;
  try {
    res = await send({ type: "installUpdate", ...lastUpdateInfo });
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    res = { ok: false, code: "errUpdateApply", params: { error: message }, error: message };
  }
  if (!res || !res.ok) {
    const info = errorInfo(res, "errUpdateApply");
    updateState = { state: "error", code: res && res.code, params: res && res.params, text: info.text };
    renderSettings();
    scheduleFill();
    return;
  }
  updateState = { state: "applying" };
  renderSettings();
}

async function requestPings(manual = false) {
  if (pinging) {
    if (manual) pingAgain = true;
    return;
  }
  const servers = Array.isArray(state.servers) ? state.servers : [];
  if (!servers.length || state.hostAvailable === false) return;

  const previousPings = state.pings;
  const signature = servers.map(serverPingKey).join("|");
  pinging = true;
  if (manual) {
    notice = null;
    pingsVersion += 1;
    state = { ...state, pings: {} };
  }
  render();

  let res = null;
  try {
    res = await send({ type: "ping" });
  } catch (error) {
    res = { ok: false, error: error && error.message ? error.message : String(error) };
  }
  pinging = false;

  const current = Array.isArray(state.servers) ? state.servers : [];
  const same = current.map(serverPingKey).join("|") === signature;
  if (same) {
    if (res && res.ok && res.pings) {
      pingsVersion += 1;
      state = { ...state, pings: res.pings };
    } else if (!busy) {
      if (manual) {
        pingsVersion += 1;
        state = { ...state, pings: previousPings || {} };
      }
      notice = { kind: "error", ...errorInfo(res, "errPingFailed") };
    }
  }
  if (!busy) render();

  if (pingAgain) {
    pingAgain = false;
    requestPings();
  } else if (!same) {
    // Список серверов изменился во время проверки — запускаем пинг для нового списка,
    // даже если предыдущая попытка завершилась ошибкой.
    requestPings();
  }
}

async function loadSubscription(rawUrl, force = false) {
  if (busy) return;
  const raw = String(rawUrl || "").trim();
  const url = normalizeSubscriptionUrl(raw);
  if (!url) {
    notice = { kind: "error", text: raw ? t("errHttpsOnly") : t("noticeEnterUrl") };
    render();
    els.subUrl.focus();
    return;
  }

  disarmDelete();
  busy = "load";
  notice = null;
  render();

  let res;
  try {
    res = await send({ type: "loadSubscription", url, force: Boolean(force) });
  } catch (error) {
    res = { ok: false, error: error && error.message ? error.message : String(error) };
  }
  busy = null;

  if (!res || !res.ok) {
    if (res && res.announce) {
      stateVersion += 1;
      state = { ...state, announce: res.announce };
    }
    notice = { kind: "error", ...errorInfo(res, "errLoadFailed") };
    render();
    return;
  }

  applyRemoteState({ ...(res.state || {}), pings: {} });
  els.subUrl.value = state.subscriptionUrl || url;
  els.subUrl.dataset.dirty = "0";
  subCardOpen = false;
  if (res.reconnectError) {
    let reconnectText = res.reconnectError;
    if (res.reconnectCode) {
      const localized = t(res.reconnectCode, res.reconnectParams || {});
      if (localized && localized !== res.reconnectCode) reconnectText = localized;
    }
    notice = {
      kind: "error",
      text: t("errReconnect", { error: reconnectText }),
    };
  }
  render();
  requestPings();
}

async function deleteSubscription() {
  if (busy || !state.subscriptionUrl) return;
  busy = "delete";
  notice = null;
  disarmDelete();
  render();

  let res;
  try {
    res = await send({ type: "deleteSubscription" });
  } catch (error) {
    res = { ok: false, error: error && error.message ? error.message : String(error) };
  }
  busy = null;

  if (!res || !res.ok) {
    notice = { kind: "error", ...errorInfo(res, "errDeleteFailed") };
    render();
    return;
  }

  applyRemoteState({ ...(res.state || {}), pings: {} });
  els.subUrl.value = "";
  els.subUrl.dataset.dirty = "0";
  subCardOpen = true;
  render();
  els.subUrl.focus();
}

async function selectServer(index) {
  if (busy || index === state.selectedIndex) return;
  busy = "select";
  notice = null;
  render();

  let res;
  try {
    res = await send({ type: "selectServer", index });
  } catch (error) {
    res = { ok: false, error: error && error.message ? error.message : String(error) };
  }
  busy = null;

  if (res && res.state) applyRemoteState(res.state);
  if (!res || !res.ok) {
    notice = { kind: "error", ...errorInfo(res, "errSelectFailed") };
  }
  render();
}

async function toggleConnection() {
  if (busy) return;
  const wantConnect = !state.connected;
  busy = "connect";
  notice = null;
  render();

  let res;
  try {
    res = await send({ type: wantConnect ? "connect" : "disconnect" });
  } catch (error) {
    res = { ok: false, error: error && error.message ? error.message : String(error) };
  }
  busy = null;

  if (res && res.state) applyRemoteState(res.state);
  if (!res || !res.ok) {
    notice = { kind: "error", ...errorInfo(res, wantConnect ? "errConnectFailed" : "errDisconnectFailed") };
  }
  render();
}

async function refreshState() {
  const ticket = ++refreshTicket;
  const version = stateVersion;
  const pingsVer = pingsVersion;
  let fresh = null;
  let failed = null;
  let failedCode = "";
  let failedParams = null;
  try {
    const res = await send({ type: "getState" });
    if (res && typeof res === "object" && !res.error) {
      fresh = res;
    } else if (res && typeof res === "object") {
      failed = new Error(res.error || "");
      failedCode = res.code || "";
      failedParams = res.params || null;
    }
  } catch (error) {
    failed = error;
  }
  // Пока ждали ответ, состояние могло измениться действием пользователя
  // или более свежим refreshState — устаревший снимок применять нельзя.
  if (ticket !== refreshTicket || version !== stateVersion) return;
  if (fresh) {
    const nextState = { ...DEFAULT_STATE, ...fresh };
    // Пинг мог обновиться, пока ждали снимок: не откатываем его к старому значению.
    if (pingsVer !== pingsVersion) nextState.pings = state.pings;
    state = nextState;
  } else if (failed) {
    state = {
      ...state,
      hostAvailable: false,
      hostError: failed && failed.message ? failed.message : String(failed),
      hostCode: failedCode,
      hostParams: failedParams,
    };
  }
  syncLanguage();
  if (!busy) render();
}

function buildLanguageOptions() {
  els.settingsLang.textContent = "";
  for (const locale of LOCALES) {
    const option = document.createElement("option");
    option.value = locale.code;
    option.textContent = locale.label;
    els.settingsLang.append(option);
  }
}

function bindEvents() {
  els.settingsBtn.addEventListener("click", () => {
    if (settingsOpen) closeSettings();
    else openSettings();
  });

  els.settingsClose.addEventListener("click", closeSettings);

  els.settingsModal.addEventListener("click", (event) => {
    if (event.target === els.settingsModal) closeSettings();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && settingsOpen) {
      event.preventDefault();
      closeSettings();
      return;
    }
    if (event.key === "Tab" && settingsOpen) {
      const focusable = [...els.settingsModal.querySelectorAll("button, select, input, [href], [tabindex]")]
        .filter((el) => !el.hidden && !el.disabled && el.getAttribute("tabindex") !== "-1" && el.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !els.settingsModal.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !els.settingsModal.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  els.settingsLang.addEventListener("change", async () => {
    const code = normalizeLanguage(els.settingsLang.value);
    if (!code) return;
    stateVersion += 1;
    state = { ...state, language: code };
    lang = code;
    applyStaticText();
    render();
    try {
      await chrome.storage.local.set({ language: code });
    } catch {
      // настройка применится в текущем окне и без сохранения
    }
  });

  els.settingsAutoUpdate.addEventListener("change", () => {
    const value = Boolean(els.settingsAutoUpdate.checked);
    stateVersion += 1;
    state = { ...state, autoUpdate: value };
    chrome.storage.local.set({ autoUpdate: value }).catch(() => {});
  });

  els.checkUpdateBtn.addEventListener("click", checkUpdates);
  els.installUpdateBtn.addEventListener("click", installUpdate);

  els.subToggle.addEventListener("click", () => {
    userToggledSubCard = true;
    subCardOpen = !subCardOpen;
    if (!subCardOpen) disarmDelete();
    render();
    if (subCardOpen) {
      const activeEl = els.serverList.children[state.selectedIndex];
      if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
      els.subUrl.focus();
    }
  });

  els.refreshBtn.addEventListener("click", () => {
    if (state.subscriptionUrl) loadSubscription(state.subscriptionUrl, true);
  });

  els.pingBtn.addEventListener("click", () => requestPings(true));

  els.loadBtn.addEventListener("click", () => loadSubscription(els.subUrl.value));

  els.deleteBtn.addEventListener("click", () => {
    if (!state.subscriptionUrl || busy) return;
    if (!deleteArmed) {
      deleteArmed = true;
      clearTimeout(deleteTimer);
      deleteTimer = setTimeout(() => {
        deleteTimer = 0;
        deleteArmed = false;
        if (!busy) render();
      }, 3000);
      render();
      return;
    }
    deleteSubscription();
  });

  els.subUrl.addEventListener("input", () => {
    userEditedSubUrl = true;
    els.subUrl.dataset.dirty = "1";
    updateSubWarn();
  });

  els.subUrl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      loadSubscription(els.subUrl.value);
    }
  });

  els.serverList.addEventListener("click", (event) => {
    const button = event.target.closest(".server-item");
    if (!button) return;
    selectServer(Number(button.dataset.index));
  });

  els.connectBtn.addEventListener("click", toggleConnection);

  window.addEventListener("resize", scheduleFill);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if ("pings" in changes) {
      const next = changes.pings.newValue;
      const nextObj = next && typeof next === "object" ? next : {};
      // Пустой снимок — начало проверки пинга; после локального отката он не должен
      // затирать восстановленные значения. Пока идёт проверка, прогресс принимаем.
      if (pinging || Object.keys(nextObj).length > 0 || Object.keys(state.pings || {}).length === 0) {
        pingsVersion += 1;
        state = { ...state, pings: nextObj };
        if (!busy) render();
      }
    }
    if (busy) return;
    const keys = [
      "connected",
      "servers",
      "selectedIndex",
      "profile",
      "subscriptionUrl",
      "announce",
      "language",
      "autoUpdate",
    ];
    if (!keys.some((key) => key in changes)) return;
    refreshState()
      .then(() => {
        ensurePings();
      })
      .catch(() => {});
  });
}

async function init() {
  buildLanguageOptions();
  bindEvents();
  await refreshState();
  lang = computeLang(state);
  applyStaticText();
  // Пока шёл первый запрос состояния, пользователь мог успеть открыть карточку
  // подписки или начать вводить ссылку — не затираем его действия.
  if (!userToggledSubCard) subCardOpen = !(state.servers && state.servers.length);
  if (state.subscriptionUrl && !userEditedSubUrl && els.subUrl.dataset.dirty !== "1") {
    els.subUrl.value = state.subscriptionUrl;
    els.subUrl.dataset.dirty = "0";
  }
  render();
  // При каждом открытии окна расширения автоматически проверяем пинг всех серверов.
  requestPings();
}

init().catch((error) => {
  console.error("SigilHost popup:", error);
});
