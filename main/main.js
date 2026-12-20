const { app, globalShortcut, BrowserWindow, Menu, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs-extra');
const logger = require('./utils').setupLogging();
const { SERVER_ORIGINS, resolveApiBase } = require('./server-address');
const {
  createWindow,
  getMainWindow,
  createOverlayWindow,
  getOverlayWindow,
  stopOverlay,
} = require('./window');
const {
  createTray,
  updateTrayMenu,
  destroyTray,
  closeNotificationWindow,
} = require('./tray');
const { initAddons, stopAddons } = require('./addons');
const { registerIpcHandlers } = require('./ipcHandlers');
const settings = require('./settings');
const soundsManager = require('./soundsManager');

app.isQuitting = false;

// Проверка, относится ли URL к нашим доверенным серверам
function isTrustedServerUrl(rawUrl) {
  try {
    const origin = new URL(rawUrl).origin;
    return SERVER_ORIGINS.includes(origin);
  } catch {
    return false;
  }
}

// Путь к игре спрашиваем при старте, если он не задан или битый.
async function ensureGamePath() {
  if (settings.isGamePathValid()) return true;

  const result = await dialog.showOpenDialog({
    title: 'Выберите файл Wow.exe',
    properties: ['openFile'],
    filters: [
      { name: 'Executable files', extensions: ['exe'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });

  if (result.canceled || result.filePaths.length === 0) return false;

  const selectedPath = path.dirname(result.filePaths[0]);
  if (!fs.existsSync(path.join(selectedPath, 'Wow.exe'))) {
    dialog.showErrorBox('Ошибка', 'Выбранный путь не содержит файл Wow.exe');
    return false;
  }

  settings.setGamePath(selectedPath);
  logger.info(`[APP] Game path set: ${selectedPath}`);
  return true;
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    let win = getMainWindow();
    if (!win || win.isDestroyed()) {
      createWindow();
      win = getMainWindow();
    }
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  // Разрешаем самоподписанный SSL-сертификат для наших локального и внешнего серверов
  app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
    if (isTrustedServerUrl(url)) {
      event.preventDefault();
      callback(true);
    } else {
      callback(false);
    }
  });

  // На случай отладки по http:// — считаем SERVER_ORIGINS secure context для WebRTC
  app.commandLine.appendSwitch(
    'unsafely-treat-insecure-origin-as-secure',
    SERVER_ORIGINS.join(',')
  );

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    console.log('[APP] app.whenReady() started');
    fs.ensureDirSync(path.join(app.getPath('userData'), 'logs'));

    // Пропускаем самоподписанный сертификат и внутри partition="persist:ns" (для webview)
    const nsSession = session.fromPartition('persist:ns');
    nsSession.setCertificateVerifyProc((request, callback) => {
      const hostWithPort = request.hostname.includes(':')
        ? request.hostname
        : `${request.hostname}:38593`;
      const isOurHost = SERVER_ORIGINS.some((origin) => {
        try {
          const u = new URL(origin);
          return u.hostname === request.hostname || u.host === hostWithPort;
        } catch {
          return false;
        }
      });
      // 0 = разрешить сертификат, -3 = использовать стандартную проверку Chromium
      callback(isOurHost ? 0 : -3);
    });

    console.log('[APP] Creating tray...');
    createTray();

    globalShortcut.register('CommandOrControl+Shift+O', () => {
      console.log('[HOTKEY] Ctrl+Shift+O pressed');
      const overlayWindow = getOverlayWindow();
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        if (overlayWindow.isVisible()) {
          overlayWindow.hide();
        } else {
          overlayWindow.show();
          overlayWindow.focus();
          overlayWindow.webContents.send('focus-input');
        }
      } else {
        createOverlayWindow();
        const win = getOverlayWindow();
        if (win && !win.isDestroyed()) {
          win.show();
          win.focus();
          win.webContents.send('focus-input');
        }
      }
    });

    console.log('[APP] Registering IPC handlers...');
    registerIpcHandlers();

    console.log('[APP] Creating main window...');
    createWindow();
    const mainWindow = getMainWindow();

    // Выбор LAN/WAN. webview загрузится сам в setup.js, как только
    // адрес будет известен — ждать здесь нечего.
    resolveApiBase()
      .then((base) => console.log('[APP] Server base:', base))
      .catch((err) => console.error('[APP] resolveApiBase failed:', err.message));

    const hasGamePath = await ensureGamePath();
    if (hasGamePath) {
      console.log('[APP] Game path is set:', settings.getGamePath());
    } else {
      console.warn('[APP] Game path not set — аддоны будут показаны как не установленные');
      logger.warn('[APP] Game path not set after startup dialog');
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      console.log('[APP] Initializing addons...');
      initAddons(mainWindow);
    }

    console.log('[APP] Auto-downloading base sounds...');
    soundsManager.autoDownloadBaseSounds().catch((err) => {
      logger.error(`[SOUNDS] Auto-download failed: ${err.message}`);
    });

    console.log('[APP] Initialization complete');

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    app.isQuitting = true;
  });

  app.on('window-all-closed', (event) => {
    if (process.platform !== 'darwin' && !app.isQuitting) {
      event.preventDefault();
    }
  });

  app.on('will-quit', () => {
    console.log('[APP] Quitting...');
    app.isQuitting = true;
    stopOverlay();
    stopAddons();
    closeNotificationWindow();
    destroyTray();
    globalShortcut.unregisterAll();
  });
}
