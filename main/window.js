const { BrowserWindow, session, dialog, app } = require('electron');
const path = require('path');
const { setupWebviewHandlers } = require('./webview');
const { SERVER_ORIGINS } = require('./server-address');
const logger = require('./utils').setupLogging();

const HTTP_ORIGINS = SERVER_ORIGINS.join(' ');
const WS_ORIGINS = SERVER_ORIGINS.map((o) => o.replace(/^http/, 'ws')).join(' ');

let mainWindow = null;
let overlayWindow = null;

function getMainWindow() {
  return mainWindow;
}

function getOverlayWindow() {
  return overlayWindow;
}

function buildCsp(isDefault) {
  const defaultSrc = isDefault ? `'self'` : `'self' ${HTTP_ORIGINS}`;
  const script = isDefault
    ? `'self' 'unsafe-inline' ${HTTP_ORIGINS}`
    : `'self' 'unsafe-inline' 'unsafe-eval' ${HTTP_ORIGINS} https://cdn.socket.io https://unpkg.com`;
  const worker = isDefault ? `'self' blob:` : `'self' blob: ${HTTP_ORIGINS}`;

  return [
    `default-src ${defaultSrc}`,
    `script-src ${script}`,
    `style-src 'self' 'unsafe-inline' ${HTTP_ORIGINS}`,
    `img-src 'self' ${HTTP_ORIGINS} blob: data:`,
    `connect-src 'self' ${HTTP_ORIGINS} ${WS_ORIGINS}`,
    `media-src 'self' blob: data: ${HTTP_ORIGINS}`,
    `child-src 'self' ${HTTP_ORIGINS} blob:`,
    `frame-src 'self' ${HTTP_ORIGINS} blob:`,
    `worker-src ${worker}`,
    `font-src 'self' ${HTTP_ORIGINS}`,
  ].join('; ') + ';';
}

function createWindow() {
  const nsSession = session.fromPartition('persist:ns');

  nsSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowedPermissions = [
      'media',
      'microphone',
      'camera',
      'clipboard-read',
      'clipboard-sanitized-write',
      'clipboard',
      'fullscreen',
    ];
    callback(allowedPermissions.includes(permission));
  });

  const applyCSP = (details, callback, isDefault) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [buildCsp(isDefault)],
        'X-Frame-Options': 'ALLOW-FROM file:// app://',
      },
    });
  };

  nsSession.webRequest.onHeadersReceived((details, callback) => applyCSP(details, callback, false));
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => applyCSP(details, callback, true));

  mainWindow = new BrowserWindow({
    width: 550,
    height: 650,
    minWidth: 300,
    minHeight: 500,
    title: 'Ночная стража: установщик аддонов',
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
      permissions: ['microphone', 'fullscreen'],
    },
    icon: path.join(__dirname, '../assets/icon.png'),
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('close', (event) => {
    if (app.isQuitting) return;
    event.preventDefault();

    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      title: 'Закрытие',
      message: 'Что сделать с приложением?',
      detail:
        'Свернуть — окно скроется, но оверлей, звуки и уведомления продолжат работать.\n' +
        'Закрыть — полный выход из приложения.',
      buttons: ['Свернуть в оверлей', 'Закрыть приложение', 'Отмена'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });

    if (choice === 0) {
      mainWindow.hide();
    } else if (choice === 1) {
      app.isQuitting = true;
      mainWindow.destroy();
      app.quit();
    }
  });

  mainWindow.on('closed', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.close();
    }
    mainWindow = null;
  });

  mainWindow.webContents.on('did-attach-webview', (event, webContents) => {
    console.log('[WINDOW] did-attach-webview');
    setupWebviewHandlers(webContents);
  });

  mainWindow.webContents.on('did-create-webview', (event, webContents) => {
    console.log('[WINDOW] did-create-webview');
    setupWebviewHandlers(webContents);
  });

  mainWindow.webContents.on('enter-html-full-screen', (event) => {
    console.log('[WINDOW] enter-html-full-screen — разрешаю');
  });

  mainWindow.webContents.on('leave-html-full-screen', () => {
    console.log('[WINDOW] leave-html-full-screen');
  });
}

// Окно оверлея (чат поверх игры).
function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.show();
    return;
  }

  console.log('[OVERLAY_WIN] создание окна оверлея');
  overlayWindow = new BrowserWindow({
    width: 360,
    height: 260,
    x: 100,
    y: 100,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  overlayWindow.loadFile(path.join(__dirname, '../renderer/overlay.html'));

  overlayWindow.webContents.on('did-finish-load', () => {
    console.log('[OVERLAY_WIN] overlay.html загружен');
  });

  overlayWindow.webContents.on('did-fail-load', (event, code, desc) => {
    logger.error(`[OVERLAY_WIN] load failed: ${code} ${desc}`);
  });

  overlayWindow.on('closed', () => {
    console.log('[OVERLAY_WIN] окно закрыто');
    overlayWindow = null;
  });
}

function stopOverlay() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.close();
    overlayWindow = null;
  }
}

module.exports = {
  createWindow,
  getMainWindow,
  getOverlayWindow,
  createOverlayWindow,
  stopOverlay,
};