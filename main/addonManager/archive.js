const fs = require('fs-extra');
const path = require('path');
const { pipeline } = require('stream/promises');
const unzipper = require('unzipper');
const logger = require('./logger');
const {
  alog,
  section,
  logTree,
  toPosix,
  isJunk,
  readDirSafe,
  walkTree,
  findTocDirs,
  hasSelfToc,
} = require('./archiveLog');

const ZIP_PREVIEW_BYTES = 64;
const MAX_DESCENT = 8;

// ─────────────────────────────────────────────────────────────
//  Проверка сигнатуры: часто по ссылке приходит HTML, а не zip
// ─────────────────────────────────────────────────────────────
async function logZipSignature(zipPath) {
  const buf = Buffer.alloc(ZIP_PREVIEW_BYTES);
  let head;
  const fd = await fs.open(zipPath, 'r');
  try {
    const { bytesRead } = await fs.read(fd, buf, 0, ZIP_PREVIEW_BYTES, 0);
    head = buf.slice(0, bytesRead);
  } finally {
    await fs.close(fd);
  }
  alog.info(`сигнатура: ${head.slice(0, 4).toString('hex')}`);
  if (head.slice(0, 2).toString('latin1') !== 'PK') {
    alog.error(`это НЕ ZIP. Начало файла: ${head.toString('utf8').replace(/\s+/g, ' ')}`);
    throw new Error('Скачанный файл не является ZIP-архивом');
  }
}

// ─────────────────────────────────────────────────────────────
//  Распаковка: центральный каталог → пофайловое извлечение.
//  unzipper.Extract() глотал ошибки записей — здесь каждый файл
//  проверяется по размеру, любая потеря = ошибка установки.
// ─────────────────────────────────────────────────────────────
async function extractZip(zipPath, destDir) {
  section('1. АРХИВ: что лежит внутри (центральный каталог zip)');
  const stat = await fs.stat(zipPath);
  alog.info(`zip = ${zipPath}`);
  alog.info(`размер файла = ${stat.size} байт`);
  await logZipSignature(zipPath);

  const directory = await unzipper.Open.file(zipPath);
  const plan = [];

  for (const entry of directory.files) {
    const rawPath = String(entry.path || '');
    const posix = toPosix(rawPath).replace(/\/+$/, '');
    if (!posix) continue;
    const isDir = entry.type === 'Directory' || /\/$/.test(rawPath);
    const parts = posix
      .split('/')
      .filter((p) => p && p !== '.' && p !== '..' && !/^[a-z]:$/i.test(p));
    const rel = parts.join('/');
    if (!rel) continue;
    if (rel !== posix) alog.warn(`путь нормализован: "${posix}" → "${rel}"`);
    plan.push({
      entry,
      rel,
      isDir,
      size: Number(entry.uncompressedSize) || 0,
      packed: Number(entry.compressedSize) || 0,
      junk: isJunk(rel),
    });
  }

  const lines = [];
  for (const item of plan) {
    if (item.isDir) {
      lines.push(`  ${item.rel}/`);
      continue;
    }
    const ratio = item.size > 0 ? Math.round((item.packed / item.size) * 100) : 0;
    const mark = item.junk ? ' [МУСОР — пропуск]' : '';
    lines.push(
      `  ${item.rel}  ${item.size}B → ${item.packed}B ` +
      `(${ratio}%, m${item.entry.compressionMethod})${mark}`
    );
  }
  const archiveFiles = plan
    .filter((i) => !i.isDir && !i.junk)
    .map((i) => ({ rel: i.rel, dir: false, size: i.size }));
  alog.raw(
    `  записей: ${directory.files.length}, файлов: ${archiveFiles.length}, ` +
    `папок: ${plan.filter((i) => i.isDir).length}\n`
  );
  alog.raw(`${lines.join('\n')}\n`);

  await fs.ensureDir(destDir);
  const skipped = [];
  const failed = [];
  let written = 0;

  for (const item of plan) {
    const abs = path.join(destDir, ...item.rel.split('/'));
    if (item.isDir) {
      await fs.ensureDir(abs);
      continue;
    }
    if (item.junk) {
      skipped.push(item.rel);
      continue;
    }
    await fs.ensureDir(path.dirname(abs));
    try {
      await pipeline(item.entry.stream(), fs.createWriteStream(abs));
      const st = await fs.stat(abs);
      written++;
      if (item.size > 0 && st.size !== item.size) {
        alog.error(`размер не совпал: ${item.rel}: в архиве ${item.size}B, на диске ${st.size}B`);
        failed.push({ rel: item.rel, error: `size ${st.size} != ${item.size}` });
      }
    } catch (e) {
      failed.push({ rel: item.rel, error: e.message });
      alog.error(`не распакован: ${item.rel}: ${e.message}`);
    }
  }

  section('РАСПАКОВКА ZIP: результат');
  alog.raw(`  извлечено файлов: ${written}/${archiveFiles.length}\n`);
  alog.raw(`  пропущено мусора: ${skipped.length} ${JSON.stringify(skipped)}\n`);
  alog.raw(`  ошибок: ${failed.length}\n`);
  for (const f of failed) alog.raw(`    ${f.rel}: ${f.error}\n`);

  if (failed.length > 0) {
    throw new Error(`ZIP распакован с ошибками: ${failed.length} файл(ов), см. archive.log`);
  }

  return { archiveFiles, written, skipped, failed };
}

// ─────────────────────────────────────────────────────────────
//  Поиск корня содержимого: спускаемся только через контейнеры
//  (Interface, AddOns, обёртка репозитория NSQC4-main).
//  В папку с .toc или с именем аддона НЕ спускаем.
// ─────────────────────────────────────────────────────────────
async function resolveSourceDir(tempDir, addonName) {
  let cur = tempDir;
  const lowerAddon = addonName.toLowerCase();

  for (let depth = 0; depth < MAX_DESCENT; depth++) {
    const items = (await readDirSafe(cur)).filter((e) => !isJunk(e.name));
    if (items.length !== 1 || !items[0].isDirectory()) break;

    const child = items[0];
    const lower = child.name.toLowerCase();
    const childAbs = path.join(cur, child.name);

    if (lower === lowerAddon) {
      alog.info(`спуск остановлен: папка совпадает с именем аддона (${child.name})`);
      break;
    }

    const isContainer = lower === 'interface' || lower === 'addons';
    const childItems = await readDirSafe(childAbs);
    const hasToc = childItems.some((e) => !e.isDirectory() && /\.toc$/i.test(e.name));

    if (hasToc && !isContainer) {
      alog.info(`спуск остановлен: ${child.name} содержит .toc`);
      break;
    }

    alog.info(`спуск в контейнер: ${child.name}${isContainer ? ' (interface/addons)' : ''}`);
    cur = childAbs;
  }

  return cur;
}

async function moveInto(src, dst, moves) {
  if (path.resolve(src) === path.resolve(dst)) {
    alog.warn(`move пропущен: источник и приёмник совпадают: ${src}`);
    return;
  }
  if (await fs.pathExists(dst)) {
    alog.info(`приёмник существует — удаляю: ${dst}`);
    await fs.remove(dst);
  }
  await fs.ensureDir(path.dirname(dst));
  await fs.move(src, dst, { overwrite: true });
  moves.push({ from: src, to: dst });
  alog.info(`MOVE ${src} → ${dst}`);
  logger.info(`[ARCHIVE] move ${src} → ${dst}`);
}

async function wrapContents(sourceDir, destDir, inner, moves) {
  if (await fs.pathExists(destDir)) await fs.remove(destDir);
  await fs.ensureDir(destDir);
  for (const item of inner) {
    await moveInto(
      path.join(sourceDir, item.name),
      path.join(destDir, item.name),
      moves
    );
  }
}

// ─────────────────────────────────────────────────────────────
//  Раскладка распакованного по папке игры.
//  Возвращает { sourceDir, destDir, layout, moves, skipped } —
//  moves нужны установщику для сравнения "ожидалось/получилось".
// ─────────────────────────────────────────────────────────────
async function handleArchiveStructure(tempDir, targetDir, addonName, wrapInFolder) {
  section('РАСКЛАДКА: решение куда класть');
  alog.info(`tempDir   = ${tempDir}`);
  alog.info(`targetDir = ${targetDir}`);
  alog.info(`addonName = ${addonName}, wrapInFolder = ${wrapInFolder}`);

  const tree = await walkTree(tempDir);
  const sourceDir = await resolveSourceDir(tempDir, addonName);
  const relSource = toPosix(path.relative(tempDir, sourceDir));
  alog.info(`sourceDir = ${sourceDir} (внутри temp: ${relSource || '.'})`);

  const subTree = relSource
    ? tree
      .filter((e) => e.rel.startsWith(`${relSource}/`))
      .map((e) => ({ ...e, rel: e.rel.slice(relSource.length + 1) }))
    : tree;
  logTree(`СОДЕРЖИМОЕ КОРНЯ РАСКЛАДКИ (${relSource || '.'})`, subTree);

  const inner = (await readDirSafe(sourceDir)).filter((e) => !isJunk(e.name));
  alog.info(
    `записи верхнего уровня: ${JSON.stringify(
      inner.map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`)
    )}`
  );

  await fs.ensureDir(targetDir);
  const moves = [];
  const skipped = [];

  if (!wrapInFolder) {
    alog.info('режим: плоско (wrap_in_folder = false)');
    for (const item of inner) {
      await moveInto(
        path.join(sourceDir, item.name),
        path.join(targetDir, item.name),
        moves
      );
    }
    return { sourceDir, destDir: targetDir, layout: 'flat', moves, skipped };
  }

  alog.info('режим: с папкой аддона (wrap_in_folder = true)');
  const destDir = path.join(targetDir, addonName);
  const tocDirs = findTocDirs(subTree);
  alog.info(`папки с .toc: ${JSON.stringify(tocDirs)}`);

  if (tocDirs.length > 0) {
    for (const dirRel of tocDirs) {
      if (dirRel === '') {
        alog.info('.toc лежит прямо в корне → оборачиваем содержимое в папку аддона');
        await wrapContents(sourceDir, destDir, inner, moves);
        continue;
      }
      const base = dirRel.split('/').pop();
      const src = path.join(sourceDir, ...dirRel.split('/'));
      let dst;
      if (hasSelfToc(subTree, dirRel)) {
        dst = path.join(targetDir, base);
        alog.info(`папка аддона "${dirRel}" (есть ${base}.toc) → ${dst}`);
      } else if (tocDirs.length === 1) {
        dst = destDir;
        alog.warn(`папка "${dirRel}" с чужим .toc → переименовываю в ${addonName}`);
      } else {
        dst = path.join(targetDir, base);
        alog.warn(`папка "${dirRel}" без одноимённого .toc → кладу как есть: ${dst}`);
      }
      await moveInto(src, dst, moves);
    }
    for (const item of inner) {
      const covered = tocDirs.some(
        (d) => d === '' || d === item.name || d.startsWith(`${item.name}/`)
      );
      if (!covered) skipped.push({ rel: item.name, dir: item.isDirectory() });
    }
  } else {
    const named = inner.find(
      (e) => e.isDirectory() && e.name.toLowerCase() === addonName.toLowerCase()
    );
    if (named) {
      alog.info(`.toc не найдены, но есть папка ${named.name} → переношу её`);
      await moveInto(path.join(sourceDir, named.name), destDir, moves);
      for (const item of inner) {
        if (item !== named) skipped.push({ rel: item.name, dir: item.isDirectory() });
      }
    } else {
      alog.info('.toc не найдены, папки аддона нет → оборачиваем всё содержимое');
      await wrapContents(sourceDir, destDir, inner, moves);
    }
  }

  if (skipped.length) {
    alog.warn(
      `НЕ РАЗЛОЖЕНО (осталось в архиве): ${JSON.stringify(skipped.map((s) => s.rel))}`
    );
  }
  return { sourceDir, destDir, layout: 'wrapped', moves, skipped };
}

module.exports = { extractZip, handleArchiveStructure };