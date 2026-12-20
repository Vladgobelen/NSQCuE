const fs = require('fs-extra');
const path = require('path');
const { AUTO_UPDATE_ADDONS } = require('./constants');
const { candidateFileNames } = require('./paths');
const logger = require('./logger');

const DEBUG = process.env.NSQC_DEBUG_INSTALL === '1';
const dlog = (...a) => { if (DEBUG) logger.info('[CHECK_INSTALLED]', ...a); };

function checkInstalled(name, targetPath, gamePath, addonOrLink) {
  if (!gamePath) return false;

  const fullTarget = path.join(gamePath, targetPath);
  if (!fs.existsSync(fullTarget)) {
    dlog(`${name}: target не существует (${fullTarget}) → false`);
    return false;
  }

  const lowerName = name.toLowerCase();

  try {
    const items = fs.readdirSync(fullTarget, { withFileTypes: true });
    const namesLower = items.map((it) => it.name.toLowerCase());

    if (namesLower.includes(lowerName)) {
      dlog(`${name}: найден по имени → true`);
      return true;
    }

    if (AUTO_UPDATE_ADDONS[name]) {
      const dir = path.join(fullTarget, name);
      if (fs.existsSync(dir)) {
        dlog(`${name}: auto-update папка найдена → true`);
        return true;
      }
    }

    if (lowerName.endsWith('.mpq')) {
      if (namesLower.includes(`${lowerName}.mpq`)) {
        dlog(`${name}: mpq найден → true`);
        return true;
      }

      const allCandidates = new Set();
      if (addonOrLink && Array.isArray(addonOrLink.links)) {
        for (const l of addonOrLink.links) {
          for (const c of candidateFileNames(l)) allCandidates.add(c);
        }
      } else if (typeof addonOrLink === 'string' && addonOrLink) {
        for (const c of candidateFileNames(addonOrLink)) allCandidates.add(c);
      }
      for (const cand of allCandidates) {
        if (namesLower.includes(cand)) {
          dlog(`${name}: mpq candidate найден (${cand}) → true`);
          return true;
        }
      }
    }

    dlog(`${name}: не найден → false`);
    return false;
  } catch (e) {
    dlog(`${name}: исключение ${e.message} → false`);
    return false;
  }
}

module.exports = { checkInstalled };