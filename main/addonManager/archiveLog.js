// Диагностика распаковки аддонов. Пишет в отдельный logs/archive.log:
// что лежит в архиве, что распаковалось, куда разложено и сравнение.
const fs = require('fs-extra');
const path = require('path');
const { setupArchiveLogging } = require('../utils');

const alog = setupArchiveLogging();

const MAX_DEPTH = 16;
const MAX_ENTRIES = 20000;
const MAX_DIFF_LINES = 200;
const JUNK_RE = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/i;

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

function isJunk(name) {
  return JUNK_RE.test(toPosix(name));
}

function stamp(title) {
  alog.raw(`\n════════ ${new Date().toISOString()} | ${title} ════════\n`);
}

function section(title) {
  alog.raw(`\n──── ${title} ────\n`);
}

async function readDirSafe(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    alog.warn(`readdir(${dir}): ${e.message}`);
    return [];
  }
}

// Плоский список дерева: { rel: 'NSQC4/VERSION.lua', dir: false, size: 123 }
async function walkTree(root) {
  const out = [];
  if (!(await fs.pathExists(root))) {
    alog.warn(`walkTree: путь не существует: ${root}`);
    return out;
  }

  async function step(absDir, rel, depth) {
    const items = await readDirSafe(absDir);
    items.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const item of items) {
      if (out.length >= MAX_ENTRIES) {
        alog.warn(`walkTree: лимит ${MAX_ENTRIES} записей, дерево обрезано (${root})`);
        return;
      }
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      const childAbs = path.join(absDir, item.name);
      if (item.isDirectory()) {
        out.push({ rel: childRel, dir: true, size: 0 });
        if (depth < MAX_DEPTH) {
          await step(childAbs, childRel, depth + 1);
        } else {
          alog.warn(`walkTree: лимит глубины ${MAX_DEPTH} на ${childRel}`);
        }
      } else {
        let size = -1;
        try {
          size = (await fs.stat(childAbs)).size;
        } catch (e) {
          alog.warn(`stat(${childAbs}): ${e.message}`);
        }
        out.push({ rel: childRel, dir: false, size });
      }
    }
  }

  await step(root, '', 0);
  return out;
}

function filesOnly(entries) {
  return entries.filter((e) => !e.dir);
}

function totals(entries) {
  const files = filesOnly(entries);
  return {
    files: files.length,
    dirs: entries.length - files.length,
    bytes: files.reduce((sum, e) => sum + (e.size > 0 ? e.size : 0), 0),
  };
}

function renderTree(entries) {
  if (!entries.length) return '  (пусто)\n';
  const lines = [];
  for (const e of entries) {
    const parts = e.rel.split('/');
    const depth = parts.length - 1;
    const base = parts[parts.length - 1];
    const tail = e.dir ? '/' : `  ${e.size}B`;
    lines.push(`  ${'  '.repeat(depth)}${base}${tail}`);
  }
  return `${lines.join('\n')}\n`;
}

function logTree(title, entries) {
  section(title);
  const t = totals(entries);
  alog.raw(`  файлов: ${t.files}, папок: ${t.dirs}, байт: ${t.bytes}\n`);
  alog.raw(renderTree(entries));
}

function dumpList(label, list) {
  alog.raw(`  ${label}: ${list.length}\n`);
  for (const line of list.slice(0, MAX_DIFF_LINES)) {
    alog.raw(`    ${line}\n`);
  }
  if (list.length > MAX_DIFF_LINES) {
    alog.raw(`    ... ещё ${list.length - MAX_DIFF_LINES}\n`);
  }
}

// expected/actual: массивы { rel, size }. Сравниваем пути и размеры.
function compareFileLists(title, expected, actual) {
  section(`СРАВНЕНИЕ: ${title}`);
  const exp = new Map();
  const act = new Map();
  for (const e of expected) exp.set(toPosix(e.rel), e.size);
  for (const a of actual) act.set(toPosix(a.rel), a.size);

  const missing = [];
  const extra = [];
  const broken = [];

  for (const [rel, size] of exp) {
    if (!act.has(rel)) {
      missing.push(rel);
      continue;
    }
    const got = act.get(rel);
    if (size > 0 && got >= 0 && got !== size) {
      broken.push(`${rel}: ожидалось ${size}B, есть ${got}B`);
    }
  }
  for (const rel of act.keys()) {
    if (!exp.has(rel)) extra.push(rel);
  }

  missing.sort();
  extra.sort();
  broken.sort();

  alog.raw(`  ожидалось: ${exp.size} файлов, получено: ${act.size} файлов\n`);
  dumpList('ПОТЕРЯНО (есть в источнике, нет в приёмнике)', missing);
  dumpList('ЛИШНЕЕ (есть в приёмнике, нет в источнике)', extra);
  dumpList('РАЗМЕР НЕ СОВПАЛ', broken);

  const ok = missing.length === 0 && broken.length === 0;
  alog.raw(`  verdict: ${ok ? 'OK' : 'ПРОБЛЕМА'}\n`);
  return { ok, missing, extra, broken };
}

// Верхние папки, содержащие .toc прямо внутри (маркер аддона WoW).
function findTocDirs(entries) {
  const set = new Set();
  for (const e of entries) {
    if (e.dir || !/\.toc$/i.test(e.rel)) continue;
    const idx = e.rel.lastIndexOf('/');
    set.add(idx === -1 ? '' : e.rel.slice(0, idx));
  }
  if (set.has('')) return [''];
  const all = Array.from(set).sort();
  return all.filter((d) => !all.some((other) => other !== d && d.startsWith(`${other}/`)));
}

// Есть ли в папке .toc с её собственным именем (NSQC4/NSQC4.toc).
function hasSelfToc(entries, dirRel) {
  const base = dirRel.split('/').pop().toLowerCase();
  const want = `${dirRel}/${base}.toc`.toLowerCase();
  return entries.some((e) => !e.dir && e.rel.toLowerCase() === want);
}

module.exports = {
  alog,
  stamp,
  section,
  toPosix,
  isJunk,
  readDirSafe,
  walkTree,
  filesOnly,
  totals,
  renderTree,
  logTree,
  compareFileLists,
  findTocDirs,
  hasSelfToc,
};