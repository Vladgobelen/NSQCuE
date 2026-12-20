const { getApiBase } = require('../server-address');

// Свой сервер первым — адрес выбирается probe'ом LAN→WAN.
// Дальше зеркала на случай, если сервер лежит.
function getConfigUrls() {
  const urls = [];
  const base = getApiBase();
  if (base) urls.push(`${base}/addons/addons.json`);
  urls.push(
    'https://gitlab.com/Vladgobelen/NSQCu/-/raw/main/addons.json',
    'https://raw.githubusercontent.com/Vladgobelen/NSQCu/refs/heads/main/addons.json',
    'https://gitlab.com/Vladgobelen/nsqcmap/-/raw/main/addons.json'
  );
  return urls;
}

// ─────────────────────────────────────────────────────────────
//  Реестр автообновляемых аддонов (версия берётся с Git)
// ─────────────────────────────────────────────────────────────
const AUTO_UPDATE_ADDONS = {
  NSQC4: {
    versionUrl: 'https://raw.githubusercontent.com/Vladgobelen/NSQC4/main/VERSION.lua',
    localVersionPath: 'Interface/AddOns/NSQC4/VERSION.lua',
    parser: 'lua-major-minor',
    compare: 'equal',
    checkInterval: 30 * 1000,
  },
  RAY: {
    versionUrl: 'https://raw.githubusercontent.com/Highest-V/RAY/main/RAY_Version.lua',
    localVersionPath: 'Interface/AddOns/RAY/RAY_Version.lua',
    parser: 'ray-string',
    compare: 'equal',
    checkInterval: 30 * 1000,
  },
};

const BACKGROUND_CHECK_INTERVAL = 30 * 1000;
const ALL_ADDONS_CHECK_EVERY_N_TICKS = 20;
const POST_INSTALL_DELAY = 3000;
const NET_TIMEOUT_CONFIG = 10000;
const NET_TIMEOUT_ADDON = 30000;
const NET_TIMEOUT_VERSION = 15000;
const DOWNLOAD_RETRY_DELAY = 10000;

module.exports = {
  getConfigUrls,
  AUTO_UPDATE_ADDONS,
  BACKGROUND_CHECK_INTERVAL,
  ALL_ADDONS_CHECK_EVERY_N_TICKS,
  POST_INSTALL_DELAY,
  NET_TIMEOUT_CONFIG,
  NET_TIMEOUT_ADDON,
  NET_TIMEOUT_VERSION,
  DOWNLOAD_RETRY_DELAY,
};