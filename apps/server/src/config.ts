import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DATA_DIR = path.resolve(process.env.OPPIDUM_DATA_DIR || path.join(here, '..', '..', '..', 'data'));
export const DB_PATH = path.join(DATA_DIR, 'oppidum.sqlite');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const PHOTO_CACHE_DIR = path.join(DATA_DIR, 'photo-cache');
export const SECRET_KEY_PATH = path.join(DATA_DIR, 'secret.key');
export const WEB_DIST = process.env.WEB_DIST || path.resolve(here, '..', '..', 'web', 'dist');

export const APP_URL = (process.env.APP_URL || 'http://localhost:6774').replace(/\/+$/, '');
export const PORT = Number(process.env.PORT || 6774);
export const HOST = process.env.HOST || '0.0.0.0';
export const SYNC_INTERVAL_MS = Number(process.env.CALDAV_SYNC_INTERVAL_MS || 60_000);

// Optional weather provider (Open-Meteo needs no API key). Override for a proxy or tests.
export const WEATHER_GEOCODE_URL = process.env.WEATHER_GEOCODE_URL || 'https://geocoding-api.open-meteo.com/v1/search';
export const WEATHER_FORECAST_URL = process.env.WEATHER_FORECAST_URL || 'https://api.open-meteo.com/v1/forecast';
export const VERSION = {
  commit: process.env.OPPIDUM_COMMIT || 'dev',
  branch: process.env.OPPIDUM_BRANCH || 'local',
  builtAt: process.env.OPPIDUM_BUILT_AT || '',
};
export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 20 * 1024 * 1024);

// Demo mode: public showcase instance with two passwordless personas, disabled
// risky features and a supervisor that resets/seeds the data directory.
export const DEMO_MODE = /^(1|true|yes|on)$/i.test(process.env.DEMO_MODE || '');
export const DEMO_RESET_MINUTES = Math.max(1, Number(process.env.DEMO_RESET_MINUTES || 10));
// Optional shared secret used by scripts/demo/demo-loop.sh to seed a fresh demo
// server while demo-mode guards are active. Never exposed to the browser.
export const DEMO_SEED_TOKEN = process.env.DEMO_SEED_TOKEN || '';

for (const dir of [DATA_DIR, UPLOADS_DIR, BACKUPS_DIR, PHOTO_CACHE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}
