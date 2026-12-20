const fs = require('fs-extra');
const path = require('path');
const os = require('os');
const logger = require('./logger');
const state = require('./state');
const { emitProgress } = require('./events');
const { decodeFileName, getLinks } = require('./paths');
const { downloadWithFallback } = require('./downloader');
const { extractZip, handleArchiveStructure } = require('./archive');
const { AUTO_UPDATE_ADDONS } = require('./constants');
const {
  alog,
  stamp,
  section,
  toPosix,
  walkTree,
  logTree,
  filesOnly,
  compareFileLists,
} = require('./archiveLog');

// Что должно оказаться в игре: файлы распаковки, пропущенные через moves.
function expectedInstalledFiles(extractedFiles, moves, tempDir, targetDir) {
  const out = [];
  for (const move of moves) {
    const fromRel = toPosix(path.relative(tempDir, move.from));
    const toRel = toPosix(path.relative(targetDir, move.to));
    if (toRel.startsWith('..')) {
      alog.warn(`приёмник вне targetDir, сравнение пропущено: ${move.to}`);
      continue;
    }
    if (!fromRel || fromRel === '.') {
      for (const f of extractedFiles) {
        out.push({ rel: toRel ? `${toRel}/${f.rel}` : f.rel, size: f.size });
      }
      continue;
    }
    for (const f of extractedFiles) {
      if (f.rel === fromRel) {
        out.push({ rel: toRel, size: f.size });
      } else if (f.rel.startsWith(`${fromRel}/`)) {
        out.push({ rel: `${toRel}/${f.rel.slice(fromRel.length + 1)}`, size: f.size });
      }
    }
  }
  return out;
}

// Что реально лежит в игре — только в затронутых приёмниках,
// чужие аддоны в Interface/AddOns не трогаем.
async function collectInstalledFiles(moves, targetDir) {
  const dests = Array.from(new Set(moves.map((m) => path.resolve(m.to))));
  const roots = dests.filter(
    (d) => !dests.some((other) => other !== d && d.startsWith(other + path.sep))
  );
  const out = [];
  for (const root of roots) {
    const rel = toPosix(path.relative(targetDir, root));
    let st = null;
    try { st = await fs.stat(root); } catch {}
    if (st && st.isFile()) {
      out.push({ rel, dir: false, size: st.size });
      continue;
    }
    const tree = await walkTree(root);
    for (const e of tree) {
      out.push({
        rel: rel && rel !== '.' ? `${rel}/${e.rel}` : e.rel,
        dir: e.dir,
        size: e.size,
      });
    }
  }
  return out;
}

// Классическая поломка: NSQC4/NSQC4/... или NSQC4/AddOns/...
function checkNesting(addonName, installedTree) {
  const lower = addonName.toLowerCase();
  const bad = installedTree.filter((e) => {
    const r = e.rel.toLowerCase();
    return (
      r.startsWith(`${lower}/${lower}/`) ||
      r.startsWith(`${lower}/interface/`) ||
      r.startsWith(`${lower}/addons/`)
    );
  });
  section('ПРОВЕРКА ДВОЙНОЙ ВЛОЖЕННОСТИ');
  if (bad.length) {
    alog.error(`двойная вложенность, примеры: ${bad.slice(0, 5).map((e) => e.rel).join(', ')}`);
  } else {
    alog.raw('  чисто\n');
  }
  return bad.length === 0;
}

// Автообновляемые аддоны читают версию из файла в игре — проверяем путь.
async function checkVersionFile(addonName, gamePath) {
  const meta = AUTO_UPDATE_ADDONS[addonName];
  if (!meta) return true;
  const file = path.join(gamePath, meta.localVersionPath);
  const exists = await fs.pathExists(file);
  section('ПРОВЕРКА ФАЙЛА ВЕРСИИ (автообновление)');
  alog.raw(`  ожидается: ${file}\n`);
  alog.raw(`  статус: ${exists ? 'НАЙДЕН' : 'НЕ НАЙДЕН — автообновление работать не будет'}\n`);
  if (!exists) alog.error(`VERSION не найден: ${file}`);
  return exists;
}

async function installAddon(addon) {
  console.log('--------------------------------------------------');
  console.log(`[INSTALL] START ${addon.name}`);
  console.log('--------------------------------------------------');
  emitProgress(addon.name, 0.15);

  const gamePath = state.getGamePath();
  const targetDir = path.join(gamePath, addon.target_path);
  const links = getLinks(addon);

  stamp(`INSTALL ${addon.name}`);
  alog.info(`gamePath        = ${gamePath}`);
  alog.info(`target_path     = ${addon.target_path}`);
  alog.info(`targetDir       = ${targetDir}`);
  alog.info(`is_zip          = ${addon.is_zip}`);
  alog.info(`wrap_in_folder  = ${addon.wrap_in_folder}`);
  alog.info(`links           = ${JSON.stringify(links)}`);

  await fs.ensureDir(targetDir);
  if (links.length === 0) {
    alog.error('нет ни одной ссылки');
    throw new Error(`У аддона ${addon.name} нет ни одной ссылки`);
  }

  const isMpq = links[0].toLowerCase().endsWith('.mpq');
  const stampName = Date.now();
  const tempDir = path.join(os.tmpdir(), `extract_${addon.name}_${stampName}`);
  const tempFile = path.join(
    os.tmpdir(),
    `download_${addon.name}_${stampName}${isMpq ? '.mpq' : '.zip'}`
  );
  alog.info(`isMpq    = ${isMpq}`);
  alog.info(`tempFile = ${tempFile}`);
  alog.info(`tempDir  = ${tempDir}`);

  try {
    const { usedUrl } = await downloadWithFallback(
      links,
      tempFile,
      (frac) => {
        const base = 0.15;
        const span = isMpq ? 0.6 : 0.5;
        emitProgress(addon.name, base + span * frac);
      },
      addon.name
    );
    const dlStat = await fs.stat(tempFile);
    alog.info(`usedUrl = ${usedUrl}`);
    alog.info(`скачано = ${dlStat.size} байт`);
    logger.info(`[INSTALL] ${addon.name}: скачано с ${usedUrl}`);

    if (isMpq) {
      section('MPQ: перенос файла');
      let rawName;
      try {
        rawName = path.basename(new URL(usedUrl).pathname);
      } catch {
        rawName = path.basename(usedUrl);
      }
      const decodedName = decodeFileName(rawName);
      const mpqPath = path.join(targetDir, decodedName);
      alog.info(`rawName     = ${rawName}`);
      alog.info(`decodedName = ${decodedName}`);
      alog.info(`mpqPath     = ${mpqPath}`);

      const altPath = path.join(targetDir, rawName);
      if (altPath !== mpqPath && (await fs.pathExists(altPath))) {
        await fs.remove(altPath);
        alog.info(`удалён altPath = ${altPath}`);
      }
      await fs.move(tempFile, mpqPath, { overwrite: true });
      const st = await fs.stat(mpqPath);
      alog.raw(`  итог: ${mpqPath} (${st.size}B), скачано ${dlStat.size}B\n`);
      if (st.size !== dlStat.size) {
        alog.error('размер MPQ после переноса не совпал с размером скачанного файла');
      }
      logger.info(`[INSTALL] ${addon.name}: MPQ перемещён в ${mpqPath}`);
    } else {
      await fs.ensureDir(tempDir);
      const { archiveFiles } = await extractZip(tempFile, tempDir);

      const extractedTree = await walkTree(tempDir);
      logTree('2. ЧТО РАСПАКОВАЛОСЬ НА ДИСКЕ (tempDir)', extractedTree);
      const extractedFiles = filesOnly(extractedTree);
      const cmpExtract = compareFileLists('архив → распаковано', archiveFiles, extractedFiles);

      const layout = await handleArchiveStructure(
        tempDir,
        targetDir,
        addon.name,
        addon.wrap_in_folder !== false
      );

      const installedTree = await collectInstalledFiles(layout.moves, targetDir);
      logTree(`3. ЧТО ПОЛУЧИЛОСЬ В ИГРЕ (${targetDir})`, installedTree);
      const installedFiles = filesOnly(installedTree);

      const expected = expectedInstalledFiles(extractedFiles, layout.moves, tempDir, targetDir);
      const cmpInstall = compareFileLists('распаковано → установлено', expected, installedFiles);

      const nestingOk = checkNesting(addon.name, installedTree);
      const versionOk = await checkVersionFile(addon.name, gamePath);
      const lostDirs = layout.skipped.filter((s) => s.dir);

      section('ИТОГ');
      alog.raw(
        `  в архиве: ${archiveFiles.length} файлов, ` +
        `распаковано: ${extractedFiles.length}, ` +
        `установлено: ${installedFiles.length}\n`
      );
      alog.raw(`  переносов: ${layout.moves.length}, не разложено: ${layout.skipped.length}\n`);
      const ok =
        cmpExtract.ok && cmpInstall.ok && nestingOk && versionOk && lostDirs.length === 0;
      alog.raw(`  РЕЗУЛЬТАТ: ${ok ? 'OK' : 'ЕСТЬ ПРОБЛЕМЫ (смотри секции выше)'}\n`);
      if (!ok) {
        logger.warn(`[INSTALL] ${addon.name}: проблемы раскладки, детали в archive.log`);
      }
      console.log(`[INSTALL] archive diagnostics → ${alog.file}`);
    }

    emitProgress(addon.name, 1.0);
    logger.info(`[INSTALL] ${addon.name}: завершено`);
  } catch (error) {
    alog.error(`INSTALL FAIL ${addon.name}: ${error && error.stack ? error.stack : error}`);
    console.error('[INSTALL] ОШИБКА:', error && error.stack ? error.stack : error);
    logger.error(
      `[INSTALL] ${addon.name}:`,
      error.message || error.code || String(error)
    );
    throw new Error(
      `Failed to install ${addon.name}: ${error.message || error.code || 'Unknown error'}`
    );
  } finally {
    alog.info(`cleanup: ${tempDir}, ${tempFile}`);
    await Promise.allSettled([
      fs.remove(tempDir).catch(() => {}),
      fs.remove(tempFile).catch(() => {}),
    ]);
  }
}

module.exports = { installAddon };