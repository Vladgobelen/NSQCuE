const GITLAB_NSQCU = ['https:/', 'gitlab.com', 'Vladgobelen', 'NSQCu', '-', 'raw', 'main', 'addons.json'].join('/');
const GITLAB_NSQCMAP = ['https:/', 'gitlab.com', 'Vladgobelen', 'nsqcmap', '-', 'raw', 'main', 'addons.json'].join('/');

const NSQC4_VERSION_URL = ['https:/', 'raw.' + 'githubusercontent.com', 'Vladgobelen', 'NSQC4', 'main', 'VERSION.lua'].join('/');
const RAY_VERSION_URL = ['https:/', 'raw.' + 'githubusercontent.com', 'Highest-V', 'RAY', 'main', 'RAY_Version.lua'].join('/');

// Источники конфига аддонов (перебираются сверху вниз).
function getConfigUrls() {
  return [
    GITLAB_NSQCU,
    GITLAB_NSQCMAP,
  ];
}

// ─────────────────────────────────────────────────────────────
//  Реестр автообновляемых аддонов (версия берётся с Git)
// ─────────────────────────────────────────────────────────────
const AUTO_UPDATE_ADDONS = {
  NSQC4: {
    versionUrl: NSQC4_VERSION_URL,
    localVersionPath: 'Interface/AddOns/NSQC4/VERSION.lua',
    parser: 'lua-major-minor',
    compare: 'equal',
    checkInterval: 30 * 1000,
  },
  RAY: {
    versionUrl: RAY_VERSION_URL,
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
