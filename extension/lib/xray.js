export const SOCKS_PORT = 10808;
export const PING_URL = "https://www.gstatic.com/generate_204";
// Общий лимит на проверку всех серверов подписки, а не на каждый сервер отдельно.
export const PING_BUDGET_MS = 10000;
export const CORE_FALLBACK = "Xray-core";
export const SUPPORTED_PROTOCOLS = ["vless", "vmess", "trojan", "shadowsocks"];

export function normalizeSubscriptionUrl(input) {
  let text = String(input || "").trim();
  if (!text) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const bareHost = /^(?:localhost|\[[0-9a-f:.]+\]|(?:\d{1,3}\.){3}\d{1,3}|[^\s/?#:]+\.[^\s/?#:]+)(?::\d+)?(?:[/?#]|$)/i;
    if (!bareHost.test(text) || /\s/.test(text)) return "";
    text = "https://" + text;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return "";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  if (!url.hostname) return "";
  return url.toString();
}

export function serverPingKey(server) {
  if (!server) return "";
  const protocol = String(server.protocol || "vless").toLowerCase();
  const address = String(server.address || "").toLowerCase();
  const port = Number(server.port) || 0;
  const settings = server.settings || {};
  const secret = settings.id || settings.password || "";
  const method = settings.method || "";
  const identity = `${protocol}|${address}:${port}|${secret}|${method}|${settings.flow || ""}|${settings.alterId || 0}|${settings.security || ""}|${settings.encryption || ""}|${JSON.stringify(server.streamSettings || {})}`;
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i += 1) {
    hash ^= identity.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${address}:${port}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildPingOutbound(server) {
  return {
    tag: "proxy",
    protocol: String(server.protocol || "vless").toLowerCase(),
    settings: { ...(server.settings || {}), multiplex: { enabled: false } },
    streamSettings: server.streamSettings,
  };
}

function isPlaceholder(server) {
  const protocol = String(server.protocol || "vless").toLowerCase();
  const settings = server.settings || {};
  const zeroHost = !server.address || server.address === "0.0.0.0" || server.address === "::";
  const zeroPort = !server.port || Number(server.port) <= 1;
  if (zeroHost || zeroPort) return true;
  if (protocol === "vless" || protocol === "vmess") {
    const id = String(settings.id || "");
    return !id || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(id);
  }
  if (protocol === "trojan") return !settings.password;
  if (protocol === "shadowsocks") return !settings.password || !settings.method;
  return true;
}

function base64ToBytes(input) {
  const clean = String(input).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  const binary = atob(clean + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function decodeBase64Utf8(input) {
  try {
    return new TextDecoder("utf-8").decode(base64ToBytes(input));
  } catch {
    return "";
  }
}

function decodeFragment(hash) {
  if (!hash || hash.length <= 1) return "";
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return hash.slice(1);
  }
}

function buildLinkStream(params, defaultSecurity, address) {
  const get = (key, fallback = "") => params.get(key) || fallback;
  const rawNetwork = get("type", "tcp").toLowerCase();
  const network = rawNetwork === "raw" ? "tcp" : rawNetwork === "splithttp" ? "xhttp" : rawNetwork;
  if (!["tcp", "ws", "grpc", "xhttp", "httpupgrade", "kcp"].includes(network)) return null;
  const securityRaw = get("security", defaultSecurity || "none").toLowerCase() || "none";
  if (!["none", "tls", "reality"].includes(securityRaw)) return null;
  const security = securityRaw;
  const stream = { network, security };
  const host = get("host");
  const path = get("path", "/");
  const mode = get("mode");
  const headerType = get("headerType").toLowerCase();

  if (network === "ws") {
    stream.wsSettings = { path };
    if (host) stream.wsSettings.headers = { Host: host };
  } else if (network === "grpc") {
    stream.grpcSettings = { serviceName: get("serviceName") };
    if (host) stream.grpcSettings.authority = host;
    if (mode === "multi") stream.grpcSettings.multiMode = true;
  } else if (network === "httpupgrade") {
    stream.httpupgradeSettings = { path };
    if (host) stream.httpupgradeSettings.host = host;
  } else if (network === "xhttp") {
    stream.xhttpSettings = { path };
    if (host) stream.xhttpSettings.host = host;
    if (mode) stream.xhttpSettings.mode = mode;
  } else if (network === "kcp") {
    const kcp = {};
    const seed = get("seed") || get("path").replace(/^\//, "");
    if (seed) kcp.seed = seed;
    if (headerType && headerType !== "none") kcp.header = { type: headerType };
    if (Object.keys(kcp).length) stream.kcpSettings = kcp;
  } else if ((network === "tcp" || network === "raw") && headerType === "http") {
    const request = { path: [get("path", "/")] };
    if (host) request.headers = { Host: [host] };
    stream.tcpSettings = { header: { type: "http", request } };
  }

  if (security === "reality") {
    const publicKey = get("pbk");
    if (!publicKey) return null;
    stream.realitySettings = {
      serverName: get("sni", get("host", address)),
      fingerprint: get("fp", "chrome"),
      publicKey,
      shortId: get("sid"),
      spiderX: get("spx", "/"),
    };
  } else if (security === "tls") {
    stream.tlsSettings = {
      serverName: get("sni", get("host", address)),
      fingerprint: get("fp", "chrome"),
    };
    const alpn = get("alpn");
    if (alpn) stream.tlsSettings.alpn = alpn.split(",").map((s) => s.trim()).filter(Boolean);
    const insecure = get("allowInsecure", get("insecure"));
    if (insecure === "1" || insecure.toLowerCase() === "true") stream.tlsSettings.allowInsecure = true;
  }
  return stream;
}

export function parseVlessLink(link) {
  let url;
  try {
    url = new URL(String(link || "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "vless:") return null;
  let id = "";
  try {
    id = decodeURIComponent(url.username || "");
  } catch {
    id = url.username || "";
  }
  if (!id) return null;
  const address = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || 443);
  if (!address || !port) return null;
  const params = url.searchParams;
  const stream = buildLinkStream(params, "none", address);
  if (!stream) return null;

  const settings = { address, port, id, encryption: params.get("encryption") || "none", level: 0 };
  const flow = params.get("flow");
  if (flow) settings.flow = flow;

  const name = decodeFragment(url.hash) || `${address}:${port}`;
  return { name, address, port, protocol: "vless", settings, streamSettings: stream, routing: null };
}

export function parseVmessLink(link) {
  const text = String(link || "").trim();
  const body = text.slice("vmess://".length).split("#")[0];
  const decoded = decodeBase64Utf8(body);
  let data;
  try {
    data = JSON.parse(decoded);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const address = String(data.add || data.address || "").replace(/^\[|\]$/g, "").trim();
  const port = Number(data.port) || 0;
  const id = String(data.id || "").trim();
  if (!address || !port || !id) return null;

  const network = String(data.net || data.network || "tcp").toLowerCase();
  const tlsRaw = String(data.tls || "").toLowerCase();
  const security = tlsRaw === "tls" || tlsRaw === "reality" ? tlsRaw : "none";
  const alterId = Number(data.aid ?? data.alterId ?? 0) || 0;
  const cipher = String(data.scy || data.cipher || "auto").trim() || "auto";

  const params = new URLSearchParams();
  params.set("type", network);
  params.set("security", security);
  if (data.type && data.type !== "none") params.set("headerType", String(data.type));
  if (data.host) params.set("host", String(data.host));
  if (data.path) params.set("path", String(data.path));
  const serviceName = data.serviceName || data.service_name || (network === "grpc" ? data.path : "");
  if (serviceName) params.set("serviceName", String(serviceName));
  if (data.mode) params.set("mode", String(data.mode));
  if (data.sni) params.set("sni", String(data.sni));
  if (data.fp) params.set("fp", String(data.fp));
  if (data.alpn) params.set("alpn", Array.isArray(data.alpn) ? data.alpn.join(",") : String(data.alpn));
  if (data.sid) params.set("sid", String(data.sid));
  if (data.pbk) params.set("pbk", String(data.pbk));
  if (data.spx) params.set("spx", String(data.spx));
  if (data.seed) params.set("seed", String(data.seed));
  if (data.allowInsecure === true || data.allowInsecure === 1 || data.allowInsecure === "1" || data.allowInsecure === "true") {
    params.set("allowInsecure", "1");
  }
  const stream = buildLinkStream(params, security, address);
  if (!stream) return null;

  const name = String(data.ps || data.remark || data.name || "").trim() || `${address}:${port}`;
  return {
    name,
    address,
    port,
    protocol: "vmess",
    settings: { address, port, id, alterId, security: cipher, level: 0 },
    streamSettings: stream,
    routing: null,
  };
}

export function parseTrojanLink(link) {
  let url;
  try {
    url = new URL(String(link || "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "trojan:") return null;
  let password = "";
  try {
    password = decodeURIComponent(url.username || "");
  } catch {
    password = url.username || "";
  }
  if (!password) return null;
  const address = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || 443);
  if (!address || !port) return null;
  const stream = buildLinkStream(url.searchParams, "tls", address);
  if (!stream) return null;
  const name = decodeFragment(url.hash) || `${address}:${port}`;
  return {
    name,
    address,
    port,
    protocol: "trojan",
    settings: { address, port, password, level: 0 },
    streamSettings: stream,
    routing: null,
  };
}

function parseHostPort(text) {
  const match = /^\[([^\]]+)\]:(\d+)$/.exec(text) || /^([^:]+):(\d+)$/.exec(text);
  if (!match) return null;
  const port = Number(match[2]);
  if (!match[1] || !port) return null;
  return { address: match[1], port };
}

export function parseShadowsocksLink(link) {
  const raw = String(link || "").trim();
  if (!/^ss:\/\//i.test(raw)) return null;
  let body = raw.slice("ss://".length);
  let name = "";
  const hashIndex = body.indexOf("#");
  if (hashIndex >= 0) {
    name = decodeFragment(body.slice(hashIndex));
    body = body.slice(0, hashIndex);
  }
  let query = "";
  const queryIndex = body.indexOf("?");
  if (queryIndex >= 0) {
    query = body.slice(queryIndex + 1);
    body = body.slice(0, queryIndex);
  }
  body = body.replace(/\/+$/, "");
  if (!body) return null;

  let method = "";
  let password = "";
  let host = null;
  const atIndex = body.lastIndexOf("@");
  if (atIndex >= 0) {
    const userinfo = body.slice(0, atIndex);
    const hostPart = body.slice(atIndex + 1);
    let decodedUser = "";
    if (userinfo.includes(":")) {
      try {
        decodedUser = decodeURIComponent(userinfo);
      } catch {
        decodedUser = userinfo;
      }
    } else {
      try {
        decodedUser = decodeBase64Utf8(decodeURIComponent(userinfo));
      } catch {
        return null;
      }
    }
    const colon = decodedUser.indexOf(":");
    if (colon <= 0) return null;
    method = decodedUser.slice(0, colon).toLowerCase();
    password = decodedUser.slice(colon + 1);
    host = parseHostPort(hostPart);
  } else {
    const decoded = decodeBase64Utf8(body);
    const decodedAt = decoded.lastIndexOf("@");
    if (decodedAt < 0) return null;
    const userinfo = decoded.slice(0, decodedAt);
    const hostPart = decoded.slice(decodedAt + 1);
    const colon = userinfo.indexOf(":");
    if (colon <= 0) return null;
    method = userinfo.slice(0, colon).toLowerCase();
    password = userinfo.slice(colon + 1);
    host = parseHostPort(hostPart);
  }
  if (!method || !password || !host) return null;
  // Плагины Shadowsocks (plugin=...) Xray не поддерживает — такие ссылки пропускаем.
  if (query && /(^|&)plugin=/i.test(query)) return null;

  return {
    name: name || `${host.address}:${host.port}`,
    address: host.address,
    port: host.port,
    protocol: "shadowsocks",
    settings: { address: host.address, port: host.port, method, password, level: 0 },
    streamSettings: { network: "tcp", security: "none" },
    routing: null,
  };
}

function normalizeStreamSettings(source) {
  const src = source && typeof source === "object" ? source : {};
  const network = String(src.network || "tcp").toLowerCase() || "tcp";
  if (!["tcp", "raw", "ws", "grpc", "xhttp", "httpupgrade", "kcp"].includes(network)) return null;
  const security = String(src.security || "none").toLowerCase() || "none";
  if (!["none", "tls", "reality"].includes(security)) return null;
  const stream = { network, security };

  const transportKeys = {
    tcp: "tcpSettings",
    raw: "rawSettings",
    ws: "wsSettings",
    grpc: "grpcSettings",
    xhttp: "xhttpSettings",
    httpupgrade: "httpupgradeSettings",
    kcp: "kcpSettings",
    hysteria: "hysteriaSettings",
  };
  const key = transportKeys[network];
  if (key && src[key]) {
    const conf = src[key];
    const trivialTcpHeader =
      network === "tcp" &&
      conf.header &&
      conf.header.type === "none" &&
      Object.keys(conf).length === 1;
    if (!trivialTcpHeader) stream[key] = conf;
  }
  if (stream.security === "reality" && src.realitySettings) stream.realitySettings = src.realitySettings;
  if (stream.security === "tls" && src.tlsSettings) stream.tlsSettings = src.tlsSettings;
  if (src.sockopt) stream.sockopt = src.sockopt;
  return stream;
}

function flattenOutboundSettings(protocol, source) {
  if (!source || typeof source !== "object") return null;
  let node = source;
  let user = source;
  if (Array.isArray(source.vnext) && source.vnext.length) {
    node = source.vnext[0] || {};
    user = Array.isArray(node.users) && node.users.length ? node.users[0] || {} : node;
  } else if (Array.isArray(source.servers) && source.servers.length) {
    node = source.servers[0] || {};
    user = node;
  }
  const address = node.address;
  const port = Number(node.port);
  if (!address || !port) return null;
  const level = Number(user.level ?? node.level ?? 0) || 0;
  if (protocol === "vless") {
    const id = user.id;
    if (!id) return null;
    const flat = { address, port, id, encryption: user.encryption || "none", level };
    if (user.flow) flat.flow = user.flow;
    return flat;
  }
  if (protocol === "vmess") {
    const id = user.id;
    if (!id) return null;
    return {
      address,
      port,
      id,
      alterId: Number(user.alterId ?? 0) || 0,
      security: user.security || "auto",
      level,
    };
  }
  if (protocol === "trojan") {
    const password = user.password ?? node.password;
    if (!password) return null;
    const flat = { address, port, password: String(password), level };
    if (user.flow) flat.flow = user.flow;
    return flat;
  }
  if (protocol === "shadowsocks") {
    const method = user.method ?? node.method;
    const password = user.password ?? node.password;
    if (!method || password == null || password === "") return null;
    return { address, port, method: String(method), password: String(password), level };
  }
  return null;
}

function mapRoutingRule(rule, tagMap) {
  if (!rule || typeof rule !== "object") return null;
  const outboundTag = String(rule.outboundTag || "");
  if (!outboundTag || !tagMap[outboundTag]) return null;
  const mapped = { ...rule, outboundTag: tagMap[outboundTag] };
  delete mapped.balancerTag;
  if (mapped.inboundTag != null) {
    const inbound = Array.isArray(mapped.inboundTag) ? mapped.inboundTag : [mapped.inboundTag];
    const usesSocks = inbound.some((tag) => {
      const text = String(tag || "").toLowerCase();
      return text === "socks-in" || text.startsWith("socks") || text.startsWith("mixed");
    });
    if (!usesSocks) return null;
    mapped.inboundTag = ["socks-in"];
  }
  return mapped;
}

function buildRouting(config, selectedOutbound) {
  if (!config.routing || !Array.isArray(config.routing.rules) || !config.routing.rules.length) return null;
  const tagMap = {};
  const selectedTag = String((selectedOutbound && selectedOutbound.tag) || "");
  if (selectedTag) tagMap[selectedTag] = "proxy";
  for (const item of config.outbounds || []) {
    if (!item || typeof item !== "object") continue;
    const tag = String(item.tag || "");
    if (!tag || tag === selectedTag) continue;
    const proto = String(item.protocol || "").toLowerCase();
    if (proto === "freedom") tagMap[tag] = "direct";
    else if (proto === "blackhole") tagMap[tag] = "block";
  }
  // Если тег выбранного outbound не задан, правила с proxy/direct/block всё равно сохраняем.
  if (!tagMap.proxy) tagMap.proxy = "proxy";
  if (!tagMap.direct) tagMap.direct = "direct";
  if (!tagMap.block) tagMap.block = "block";
  const rules = [];
  for (const rule of config.routing.rules) {
    const mapped = mapRoutingRule(rule, tagMap);
    if (mapped) rules.push(mapped);
  }
  if (!rules.length) return null;
  return {
    domainStrategy: config.routing.domainStrategy || "AsIs",
    rules,
  };
}

export function extractFromXrayConfig(config) {
  if (!config || typeof config !== "object" || !Array.isArray(config.outbounds)) return null;
  let chosen = null;
  let chosenOutbound = null;
  let fallback = null;
  for (const item of config.outbounds) {
    if (!item || typeof item !== "object") continue;
    const candidateProtocol = String(item.protocol || "").toLowerCase();
    if (!SUPPORTED_PROTOCOLS.includes(candidateProtocol)) continue;
    const candidate = flattenOutboundSettings(candidateProtocol, item.settings);
    if (!candidate) continue;
    const streamSettings = normalizeStreamSettings(item.streamSettings);
    if (!streamSettings) continue;
    const server = {
      name: "",
      address: candidate.address,
      port: candidate.port,
      protocol: candidateProtocol,
      settings: candidate,
      streamSettings,
      routing: null,
    };
    if (!fallback) fallback = { server, outbound: item };
    if (isPlaceholder(server)) continue;
    chosen = { server, outbound: item };
    chosenOutbound = item;
    break;
  }
  const picked = chosen || fallback;
  if (!picked) return null;
  const { server, outbound } = picked;
  const flat = server.settings;
  const fallbackName = `${flat.address}:${flat.port}`;
  const name = String(config.remarks || config.name || fallbackName).trim() || fallbackName;
  const routing = buildRouting(config, chosenOutbound || outbound);
  return { ...server, name, routing };
}

function collectGeoRefs(routing, geoip, geosite) {
  const rules = routing && Array.isArray(routing.rules) ? routing.rules : [];
  for (const rule of rules) {
    if (!rule || typeof rule !== "object") continue;
    if (Array.isArray(rule.ip)) {
      for (const entry of rule.ip) {
        const text = String(entry || "").trim().replace(/^!/, "");
        if (/^geoip:/i.test(text)) {
          const code = text.slice(6).split("@")[0].trim().toLowerCase();
          if (code) geoip.add(code);
        }
      }
    }
    if (Array.isArray(rule.domain)) {
      for (const entry of rule.domain) {
        const text = String(entry || "").trim().replace(/^!/, "");
        if (/^geosite:/i.test(text)) {
          const code = text.slice(8).split("@")[0].trim().toLowerCase();
          if (code) geosite.add(code);
        }
      }
    }
  }
}

function collectAssets(geodata, assets) {
  const list = geodata && Array.isArray(geodata.assets) ? geodata.assets : [];
  for (const asset of list) {
    if (!asset || typeof asset !== "object") continue;
    const file = String(asset.file || "").trim().toLowerCase();
    const url = String(asset.url || "").trim();
    if (!/^https?:\/\//i.test(url)) continue;
    if (file === "geoip.dat" && !assets.geoip) assets.geoip = url;
    else if (file === "geosite.dat" && !assets.geosite) assets.geosite = url;
  }
}

function parseLinkLine(line) {
  const lower = line.toLowerCase();
  if (lower.startsWith("vless://")) return parseVlessLink(line);
  if (lower.startsWith("vmess://")) return parseVmessLink(line);
  if (lower.startsWith("trojan://")) return parseTrojanLink(line);
  if (lower.startsWith("ss://")) return parseShadowsocksLink(line);
  return null;
}

export function parseSubscriptionBody(body) {
  const text = String(body || "").trim();
  const result = {
    servers: [],
    remarks: [],
    assets: { geoip: "", geosite: "" },
    geoipCodes: [],
    geositeCodes: [],
  };
  if (!text) return result;

  if (text.startsWith("[") || text.startsWith("{")) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return result;
    }
    const list = Array.isArray(data) ? data : [data];
    const geoip = new Set();
    const geosite = new Set();
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      collectAssets(item.geodata, result.assets);
      collectGeoRefs(item.routing, geoip, geosite);
      let server = null;
      try {
        server = extractFromXrayConfig(item);
      } catch {
        server = null;
      }
      if (!server) continue;
      if (isPlaceholder(server)) {
        if (server.name) result.remarks.push(server.name);
        continue;
      }
      result.servers.push(server);
    }
    result.geoipCodes = [...geoip];
    result.geositeCodes = [...geosite];
    return result;
  }

  const lines = text.includes("://") ? text : decodeBase64Utf8(text);
  if (!lines) return result;
  for (const rawLine of lines.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let server = null;
    try {
      server = parseLinkLine(line);
    } catch {
      server = null;
    }
    if (!server) continue;
    if (isPlaceholder(server)) {
      if (server.name) result.remarks.push(server.name);
      continue;
    }
    result.servers.push(server);
  }
  return result;
}

function routingHeaderAssets(value) {
  const assets = { geoip: "", geosite: "" };
  const text = String(value || "").trim();
  if (!/^happ:\/\/routing\//i.test(text)) return assets;
  const encoded = text.slice(text.lastIndexOf("/") + 1);
  let data;
  try {
    data = JSON.parse(decodeBase64Utf8(encoded));
  } catch {
    return assets;
  }
  if (!data || typeof data !== "object") return assets;
  const pick = (...keys) => {
    for (const key of keys) {
      const raw = String(data[key] || "").trim();
      if (/^https?:\/\//i.test(raw)) return raw;
    }
    return "";
  };
  assets.geoip = pick("Geoipurl", "GeoipUrl", "geoipUrl", "GeoipURL");
  assets.geosite = pick("Geositeurl", "GeositeUrl", "geositeUrl", "GeositeURL");
  return assets;
}

export function parseUserinfo(value) {
  const info = { upload: 0, download: 0, total: 0, expire: 0 };
  if (!value) return info;
  for (const part of String(value).split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const num = Number(part.slice(eq + 1).trim());
    if (Number.isFinite(num)) info[key] = num;
  }
  return info;
}

function headerText(value) {
  if (!value) return "";
  const text = String(value).trim();
  const decoded = text.toLowerCase().startsWith("base64:") ? decodeBase64Utf8(text.slice(7)) : text;
  return String(decoded || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function fileNameFromDisposition(value) {
  if (!value) return "";
  let match = /filename\*=UTF-8''([^;]+)/i.exec(value);
  if (match) {
    try {
      return decodeURIComponent(match[1].trim());
    } catch {
      return match[1].trim();
    }
  }
  match = /filename="?([^";]+)"?/i.exec(value);
  return match ? match[1].trim() : "";
}

function fallbackProfileTitle(url) {
  try {
    const host = new URL(String(url || "")).hostname.replace(/^www\./i, "");
    if (host) return host;
  } catch {
    // ссылка может быть пустой или некорректной
  }
  return "Subscription";
}

export function parseSubscriptionResponse(response, url = "") {
  const headers = {};
  for (const [key, value] of Object.entries(response.headers || {})) {
    headers[key.toLowerCase()] = String(value);
  }
  const announce = headerText(headers["announce"]);

  if (headers["x-hwid-max-devices-reached"] === "true") {
    return {
      code: "errDeviceLimit",
      error: announce || "Достигнут лимит устройств в подписке. Удалите лишнее устройство в личном кабинете.",
      announce,
    };
  }
  if (headers["x-hwid-not-supported"] === "true") {
    return { code: "errNoHwid", error: "Сервер не получил идентификатор устройства (HWID).", announce };
  }
  if (response.status && (response.status < 200 || response.status >= 300)) {
    return {
      code: "errHttpStatus",
      params: { status: response.status },
      error: `Сервер подписки ответил HTTP ${response.status}. Проверьте ссылку.`,
      announce,
    };
  }

  const parsed = parseSubscriptionBody(response.body);
  if (!parsed.servers.length) {
    const message = parsed.remarks.join("; ") || announce || "В ответе нет поддерживаемых конфигураций (VLESS, VMess, Trojan, Shadowsocks). Проверьте ссылку подписки.";
    return { error: message, code: "errNoVless", announce, remarks: parsed.remarks };
  }

  const headerAssets = routingHeaderAssets(headers["routing"]);
  const assets = {
    geoip: parsed.assets.geoip || headerAssets.geoip || "",
    geosite: parsed.assets.geosite || headerAssets.geosite || "",
  };

  return {
    servers: parsed.servers,
    announce,
    assets,
    geoipCodes: parsed.geoipCodes || [],
    geositeCodes: parsed.geositeCodes || [],
    profile: {
      title: headerText(headers["profile-title"]) || fallbackProfileTitle(url),
      username: fileNameFromDisposition(headers["content-disposition"]),
      userinfo: parseUserinfo(headers["subscription-userinfo"]),
      supportUrl: headers["support-url"] || "",
      webPageUrl: headers["profile-web-page-url"] || url,
    },
  };
}

export function buildXrayConfig(server, socksPort = SOCKS_PORT) {
  const routing = server.routing && Array.isArray(server.routing.rules) && server.routing.rules.length
    ? server.routing
    : {
        domainStrategy: "AsIs",
        rules: [{ type: "field", ip: ["geoip:private"], outboundTag: "direct" }],
      };

  return {
    log: { loglevel: "warning", error: "xray-error.log" },
    inbounds: [
      {
        tag: "socks-in",
        listen: "127.0.0.1",
        port: socksPort,
        protocol: "socks",
        settings: { auth: "noauth", udp: true },
        sniffing: { enabled: true, destOverride: ["http", "tls", "quic"], routeOnly: false },
      },
    ],
    outbounds: [
      {
        tag: "proxy",
        protocol: String(server.protocol || "vless").toLowerCase(),
        settings: server.settings,
        streamSettings: server.streamSettings,
      },
      { tag: "direct", protocol: "freedom" },
      { tag: "block", protocol: "blackhole" },
    ],
    routing,
  };
}
