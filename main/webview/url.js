const { SERVER_ORIGINS } = require('../server-address');

const ALLOWED_ORIGINS = new Set(SERVER_ORIGINS);
const OVERLAY_URL = SERVER_ORIGINS[0];

function isExternalUrl(url) {
  if (!url) return false;
  if (
    url.startsWith('about:') ||
    url.startsWith('file://') ||
    url.startsWith('blob:') ||
    url.startsWith('data:') ||
    url.startsWith('chrome-error:')
  ) {
    return false;
  }

  try {
    const urlObj = new URL(url);
    if (ALLOWED_ORIGINS.has(urlObj.origin)) return false;
    return urlObj.protocol === 'http:' || urlObj.protocol === 'https:';
  } catch {
    return false;
  }
}

module.exports = { OVERLAY_URL, isExternalUrl };