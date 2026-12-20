const fs = require('fs-extra');
const path = require('path');
const { app } = require('electron');

let cachedLogger = null;
let cachedSidecarLogger = null;
let cachedArchiveLogger = null;

const ARCHIVE_LOG_LIMIT = 5 * 1024 * 1024;

function getLogFile(filename) {
  try {
    const logsDir = path.join(app.getPath('userData'), 'logs');
    fs.ensureDirSync(logsDir);
    return path.join(logsDir, filename);
  } catch (e) {
    const fallbackDir = path.join(__dirname, '..', 'logs');
    try { fs.ensureDirSync(fallbackDir); } catch {}
    return path.join(fallbackDir, filename);
  }
}

// Принимаем произвольное число аргументов: logger.error('текст:', err.message)
// раньше терял всё, кроме первого — в логах были пустые ошибки.
function format(args) {
  return args
    .map((a) => {
      if (a instanceof Error) return a.stack || a.message;
      if (a === null) return 'null';
      if (a === undefined) return 'undefined';
      if (typeof a === 'object') {
        try { return JSON.stringify(a); } catch { return String(a); }
      }
      return String(a);
    })
    .join(' ');
}

function log(level, args, logFile) {
  const timestamp = new Date().toISOString();
  const logMessage = `[${timestamp}] [${level}] ${format(args)}\n`;
  try {
    fs.appendFileSync(logFile, logMessage);
  } catch (error) {
    console.error('Failed to write to log file:', error.message);
    console.log(logMessage);
  }
}

function setupLogging() {
  if (cachedLogger) return cachedLogger;
  const logFile = getLogFile('main_ui.log');
  cachedLogger = {
    debug: (...a) => log('DEBUG', a, logFile),
    info: (...a) => log('INFO', a, logFile),
    warn: (...a) => log('WARN', a, logFile),
    error: (...a) => log('ERROR', a, logFile),
  };
  return cachedLogger;
}

function setupSidecarLogging() {
  if (cachedSidecarLogger) return cachedSidecarLogger;
  const logFile = getLogFile('sidecar.log');
  cachedSidecarLogger = {
    info: (...a) => log('INFO', a, logFile),
    warn: (...a) => log('WARN', a, logFile),
    error: (...a) => log('ERROR', a, logFile),
  };
  return cachedSidecarLogger;
}

// Отдельный лог распаковки аддонов: userData/logs/archive.log.
// raw() пишет без timestamp/level — для деревьев и таблиц сравнения.
function setupArchiveLogging() {
  if (cachedArchiveLogger) return cachedArchiveLogger;
  const logFile = getLogFile('archive.log');
  try {
    const st = fs.statSync(logFile);
    if (st.size > ARCHIVE_LOG_LIMIT) {
      fs.moveSync(logFile, `${logFile}.1`, { overwrite: true });
    }
  } catch {}
  cachedArchiveLogger = {
    file: logFile,
    debug: (...a) => log('DEBUG', a, logFile),
    info: (...a) => log('INFO', a, logFile),
    warn: (...a) => log('WARN', a, logFile),
    error: (...a) => log('ERROR', a, logFile),
    raw: (text) => {
      try {
        fs.appendFileSync(logFile, String(text));
      } catch (e) {
        console.error('[ARCHIVE-LOG] write failed:', e.message);
      }
    },
  };
  return cachedArchiveLogger;
}

module.exports = { setupLogging, setupSidecarLogging, setupArchiveLogging };