import type { SolarDay, WeatherInfo } from '@oppidum/shared';
import { WEATHER_FORECAST_URL, WEATHER_GEOCODE_URL } from './config.ts';

export interface WeatherClassification {
  kind: string;
  emoji: string;
  label: string;
}

/** Turn a WMO weather code + simple temperature context into a generic, friendly line. */
export function classifyWeather(code: number, isDay: boolean, tempC: number, feelsLikeC: number): WeatherClassification {
  let kind: string;
  let emoji: string;
  let label: string;
  if (code === 0) {
    kind = isDay ? 'sunny' : 'clear';
    emoji = isDay ? '☀️' : '🌙';
    label = isDay ? 'Sunny' : 'Clear';
  } else if (code === 1 || code === 2) {
    kind = 'partly-cloudy';
    emoji = isDay ? '⛅' : '☁️';
    label = 'Partly cloudy';
  } else if (code === 3) {
    kind = 'cloudy';
    emoji = '☁️';
    label = 'Cloudy';
  } else if (code === 45 || code === 48) {
    kind = 'foggy';
    emoji = '🌫️';
    label = 'Foggy';
  } else if ([51, 53, 55, 56, 57].includes(code)) {
    kind = 'drizzly';
    emoji = '🌦️';
    label = 'Drizzly';
  } else if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    kind = 'rainy';
    emoji = '🌧️';
    label = 'Rainy';
  } else if ([71, 73, 75, 77, 85, 86].includes(code)) {
    kind = 'snowy';
    emoji = '🌨️';
    label = 'Snowy';
  } else if ([95, 96, 99].includes(code)) {
    kind = 'stormy';
    emoji = '⛈️';
    label = 'Thunderstorms';
  } else {
    kind = 'cloudy';
    emoji = '☁️';
    label = 'Cloudy';
  }

  // Keep it generic: only add a temperature word on non-precipitating kinds, judged by
  // what it feels like outside rather than the raw thermometer.
  if (['sunny', 'clear', 'partly-cloudy', 'cloudy'].includes(kind)) {
    if (feelsLikeC <= 3) label = `Cold and ${label.toLowerCase()}`;
    else if (feelsLikeC >= 25) label = `Warm and ${label.toLowerCase()}`;
  }
  return { kind, emoji, label };
}

export interface GeocodeResult {
  name: string;
  latitude: number;
  longitude: number;
}

export async function geocodePlace(query: string): Promise<GeocodeResult | null> {
  const url = new URL(WEATHER_GEOCODE_URL);
  url.searchParams.set('name', query);
  url.searchParams.set('count', '1');
  url.searchParams.set('language', 'en');
  url.searchParams.set('format', 'json');
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`Geocoding service returned HTTP ${res.status}`);
  const data: any = await res.json();
  const hit = Array.isArray(data?.results) ? data.results[0] : null;
  if (!hit || typeof hit.latitude !== 'number' || typeof hit.longitude !== 'number') return null;
  const parts = [hit.name, hit.admin1, hit.country].filter((v) => typeof v === 'string' && v.trim());
  const name = [...new Set(parts)].join(', ').slice(0, 160) || query;
  return {
    name,
    latitude: Math.round(hit.latitude * 10_000) / 10_000,
    longitude: Math.round(hit.longitude * 10_000) / 10_000,
  };
}

// Small in-memory cache so repeated Today loads don't hammer the weather service.
const cache = new Map<string, { expires: number; value: WeatherInfo | null }>();
const CACHE_MS = 15 * 60_000;
const ERROR_CACHE_MS = 2 * 60_000;

/**
 * Fetch a very small current-weather summary for a coordinate. Returns null when the
 * provider is unreachable so the UI can quietly hide the callout.
 */
export async function fetchWeather(latitude: number, longitude: number, locationName: string): Promise<WeatherInfo | null> {
  const key = `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  const cached = cache.get(key);
  const now = Date.now();
  if (cached && cached.expires > now) {
    return cached.value ? { ...cached.value, location: locationName } : null;
  }
  try {
    const url = new URL(WEATHER_FORECAST_URL);
    url.searchParams.set('latitude', String(latitude));
    url.searchParams.set('longitude', String(longitude));
    url.searchParams.set('current', 'temperature_2m,apparent_temperature,is_day,weather_code');
    url.searchParams.set('temperature_unit', 'celsius');
    url.searchParams.set('timezone', 'auto');
    url.searchParams.set('forecast_days', '1');
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`Weather service returned HTTP ${res.status}`);
    const data: any = await res.json();
    const cur = data?.current;
    if (!cur || typeof cur.temperature_2m !== 'number' || typeof cur.weather_code !== 'number') {
      throw new Error('Weather response was missing current conditions');
    }
    const temp = Number(cur.temperature_2m);
    const feels = Number.isFinite(Number(cur.apparent_temperature)) ? Number(cur.apparent_temperature) : temp;
    const isDay = cur.is_day !== 0 && cur.is_day !== false;
    const verdict = classifyWeather(Math.round(cur.weather_code), isDay, temp, feels);
    const value: WeatherInfo = {
      location: locationName,
      temperature_c: Math.round(temp),
      feels_like_c: Math.round(feels),
      is_day: isDay,
      kind: verdict.kind,
      emoji: verdict.emoji,
      label: verdict.label,
    };
    cache.set(key, { expires: now + CACHE_MS, value });
    return value;
  } catch (err) {
    console.warn('[weather] fetch failed:', err instanceof Error ? err.message : err);
    cache.set(key, { expires: now + ERROR_CACHE_MS, value: null });
    return null;
  }
}


// ---------------------------------------------------------------------------
// Sunrise / sunset (for display automatic day/night mode)
// ---------------------------------------------------------------------------

const solarCache = new Map<string, { expires: number; value: SolarDay[] | null }>();
const SOLAR_CACHE_MS = 6 * 60 * 60_000;
const SOLAR_ERROR_CACHE_MS = 5 * 60_000;

function parseOpenMeteoTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  // Open-Meteo with timezone=UTC returns local UTC wall times without a Z.
  const iso = /(?:Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Fetch sunrise/sunset for yesterday, today and tomorrow (UTC) for a coordinate.
 * Returns null quietly when the provider is unavailable so displays just keep day colours.
 */
export async function fetchSolarTimes(latitude: number, longitude: number): Promise<SolarDay[] | null> {
  const key = `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  const cached = solarCache.get(key);
  const now = Date.now();
  if (cached && cached.expires > now) return cached.value ? cached.value.map((d) => ({ ...d })) : null;
  try {
    const url = new URL(WEATHER_FORECAST_URL);
    url.searchParams.set('latitude', String(latitude));
    url.searchParams.set('longitude', String(longitude));
    url.searchParams.set('daily', 'sunrise,sunset');
    url.searchParams.set('timezone', 'UTC');
    url.searchParams.set('past_days', '1');
    url.searchParams.set('forecast_days', '2');
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`Solar service returned HTTP ${res.status}`);
    const data: any = await res.json();
    const daily = data?.daily || {};
    const dates: unknown[] = Array.isArray(daily.time) ? daily.time : [];
    const sunrises: unknown[] = Array.isArray(daily.sunrise) ? daily.sunrise : [];
    const sunsets: unknown[] = Array.isArray(daily.sunset) ? daily.sunset : [];
    const days: SolarDay[] = [];
    for (let i = 0; i < dates.length; i++) {
      const rawDate = dates[i];
      const date = typeof rawDate === 'string' ? rawDate : '';
      const sunrise_at = parseOpenMeteoTime(sunrises[i]);
      const sunset_at = parseOpenMeteoTime(sunsets[i]);
      if (date && sunrise_at && sunset_at) days.push({ date, sunrise_at, sunset_at });
    }
    if (!days.length) throw new Error('Solar response was missing sunrise/sunset');
    solarCache.set(key, { expires: now + SOLAR_CACHE_MS, value: days });
    return days.map((d) => ({ ...d }));
  } catch (err) {
    console.warn('[solar] fetch failed:', err instanceof Error ? err.message : err);
    solarCache.set(key, { expires: now + SOLAR_ERROR_CACHE_MS, value: null });
    return null;
  }
}
