// Единый источник адресов сервера. Tailscale выпилен: только LAN и WAN.
// LAN первым — у роутера нет NAT loopback, с машины сервера WAN не откроется.
const axios = require('axios');
const https = require('https');
const logger = require('./utils').setupLogging();

const LAN_HOST = '192.168.0.12';
const WAN_HOST = '90.188.9.152';
const SERVER_PORT = 38593;
const DEFAULT_SERVER_ID = 'srv_68e645d6';
const PROBE_TIMEOUT_MS = 1500;

// Разрешаем самоподписанный сертификат для probe-запросов
const insecureHttpsAgent = new https.Agent({ rejectUnauthorized: false });

// NSQCUE_SERVER=https://1.2.3.4:38593 — принудительный адрес для отладки.
const FORCED = (process.env.NSQCUE_SERVER || '').trim().replace(/\/+$/, '');

const SERVER_ORIGINS = FORCED
  ? [FORCED]
  : [
      `https://127.0.0.1:${SERVER_PORT}`,
      `https://localhost:${SERVER_PORT}`,
      `https://${LAN_HOST}:${SERVER_PORT}`,
      `https://${WAN_HOST}:${SERVER_PORT}`
    ];

let cachedBase = null;
let resolvePromise = null;

// Синхронно: закэшированный адрес либо WAN как универсальный запасной.
function getApiBase() {
  return cachedBase || SERVER_ORIGINS[SERVER_ORIGINS.length - 1];
}

async function probeOrigin(base) {
  const startedAt = Date.now();
  try {
    const res = await axios.get(`${base}/api/health`, {
      timeout: PROBE_TIMEOUT_MS,
      responseType: 'json',
      validateStatus: null,
      httpsAgent: insecureHttpsAgent,
      headers: { Accept: 'application/json' },
      params: { _t: Date.now() },
    });
    const ok = res.status === 200 && res.data && res.data.status === 'ok';
    const ms = Date.now() - startedAt;
    if (ok) {
      console.log(`[SERVER] ${base} доступен (${ms}ms)`);
      logger.info(`[SERVER] ${base} ok (${ms}ms)`);
    } else {
      console.warn(`[SERVER] ${base} ответил ${res.status} (${ms}ms)`);
      logger.warn(`[SERVER] ${base} status=${res.status}`);
    }
    return ok;
  } catch (e) {
    const ms = Date.now() - startedAt;
    console.warn(`[SERVER] ${base} недоступен: ${e.message} (${ms}ms)`);
    logger.warn(`[SERVER] ${base} failed: ${e.message}`);
    return false;
  }
}

// Один раз за запуск: LAN → WAN. Результат кэшируется, повторные вызовы
// получают тот же промис (setup.js и main.js зовут независимо).
function resolveApiBase() {
  if (resolvePromise) return resolvePromise;
  resolvePromise = (async () => {
    for (const base of SERVER_ORIGINS) {
      if (await probeOrigin(base)) {
        cachedBase = base;
        return base;
      }
    }
    cachedBase = SERVER_ORIGINS[SERVER_ORIGINS.length - 1];
    console.error('[SERVER] ни один адрес не ответил, пробую', cachedBase);
    logger.error(`[SERVER] all probes failed, fallback ${cachedBase}`);
    return cachedBase;
  })();
  return resolvePromise;
}

function buildWebviewUrl(base) {
  return `${base || getApiBase()}/?server=${DEFAULT_SERVER_ID}`;
}

module.exports = {
  SERVER_ORIGINS,
  getApiBase,
  resolveApiBase,
  buildWebviewUrl,
};
