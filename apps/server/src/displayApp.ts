import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { notFound } from './errors.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const DISPLAY_APP_DIR = path.resolve(here, '..', 'display');

export const CORE_DISPLAY_ID = 'bigscreen';
export const CORE_DISPLAY_NAME = 'Big Screen';
export const CORE_DISPLAY_VERSION = '2.4.2';
export const DISPLAY_APP_ENTRY = '/display/app/index.html';

export const DISPLAY_ASSET_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function safeRelative(relPath: string): string {
  let decoded = relPath;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    throw notFound('File not found.');
  }
  decoded = decoded.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!decoded || decoded.startsWith('/') || /[\u0000-\u001f]/.test(decoded)) throw notFound('File not found.');
  const parts = decoded.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) throw notFound('File not found.');
  return parts.join('/');
}

export interface DisplayAsset {
  filePath: string;
  contentType: string;
  cacheControl: string;
}

export function resolveDisplayAsset(relPath: string): DisplayAsset {
  const safe = safeRelative(relPath);
  const base = DISPLAY_APP_DIR;
  const filePath = path.resolve(base, safe);
  if (!filePath.startsWith(base + path.sep)) throw notFound('File not found.');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw notFound('File not found.');
  }
  if (!stat.isFile()) throw notFound('File not found.');
  const ext = path.extname(filePath).toLowerCase();
  return {
    filePath,
    contentType: MIME_BY_EXT[ext] || 'application/octet-stream',
    cacheControl: 'no-cache',
  };
}
