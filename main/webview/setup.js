const { shell } = require('electron');
const logger = require('../utils').setupLogging();
const { setWebviewWebContents } = require('./state');
const { isExternalUrl } = require('./url');
const { handleConsoleMessage } = require('./console-handler');
const { handleIpcMessage } = require('./ipc-handler');
const { injectIntoWebview } = require('./inject');
const { logSoundsDir } = require('./sounds');
const { resolveApiBase, buildWebviewUrl } = require('../server-address');

// Защита от повторной регистрации обработчиков:
// did-attach-webview и did-create-webview могут сработать оба.
const registered = new WeakSet();

// DevTools веб-клиента: NSQCUE_DEVTOOLS=1 npm start
const DEVTOOLS = process.env.NSQCUE_DEVTOOLS === '1';

// Раньше загрузку запускал сайдкар после SOCKS_PORT. Теперь адрес
// выбирается probe'ом LAN→WAN, а грузим напрямую через webContents.
function loadWebClient(webContents) {
  const current = webContents.getURL();
  if (current && current !== 'about:blank') {
    console.log('[WEBVIEW] уже загружен:', current);
    return;
  }

  resolveApiBase()
    .then((base) => {
      if (webContents.isDestroyed()) return;
      const url = buildWebviewUrl(base);
      console.log('[WEBVIEW] загружаю', url);
      logger.info(`[WEBVIEW] loading ${url}`);
      return webContents.loadURL(url);
    })
    .catch((err) => {
      console.error('[WEBVIEW] loadURL failed:', err.message);
      logger.error(`[WEBVIEW] loadURL failed: ${err.message}`);
    });
}

function setupWebviewHandlers(webContents) {
  if (registered.has(webContents)) {
    console.log('[WEBVIEW] обработчики уже зарегистрированы — пропуск');
    return;
  }
  registered.add(webContents);

  console.log('[WEBVIEW] setupWebviewHandlers: webview подключён');
  logger.info('[WEBVIEW] handlers attached');

  setWebviewWebContents(webContents);
  logSoundsDir();

  if (DEVTOOLS) {
    console.log('[WEBVIEW] открываю DevTools веб-клиента');
    webContents.openDevTools({ mode: 'detach' });
  }

  webContents.on('enter-html-full-screen', () => {
    console.log('[WEBVIEW] enter-html-full-screen — полноэкранный режим разрешён');
  });

  webContents.on('leave-html-full-screen', () => {
    console.log('[WEBVIEW] leave-html-full-screen — выход из полноэкранного режима');
  });

  webContents.on('will-navigate', (e, url) => {
    if (isExternalUrl(url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  webContents.on('did-fail-load', (e, code, desc, url) => {
    // -3 = ERR_ABORTED (переход прерван новой навигацией) — не ошибка.
    if (code === -3) return;
    console.error(`[WEBVIEW] did-fail-load: ${code} ${desc} ${url || ''}`);
    logger.error(`[WEBVIEW] Failed: ${code} - ${desc} - ${url || ''}`);
  });

  webContents.on('console-message', (event, level, message, line, sourceId) => {
    handleConsoleMessage(message, level, sourceId);
  });

  webContents.on('ipc-message', (event, channel, ...args) => {
    handleIpcMessage(channel, args);
  });

  webContents.on('did-finish-load', () => {
    console.log('[WEBVIEW] did-finish-load → инъекция');
    logger.info('[WEBVIEW] did-finish-load, injecting');
    injectIntoWebview(webContents);
  });

  loadWebClient(webContents);
}

module.exports = { setupWebviewHandlers };