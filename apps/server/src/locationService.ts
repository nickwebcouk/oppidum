import type { SavedWeatherLocation } from '@oppidum/shared';
import { getSetting, setSetting } from './db.ts';

/** Optional household-wide weather location set by an admin during setup/settings. */
export function getHouseholdWeatherLocation(): SavedWeatherLocation | null {
  const name = getSetting<string>('weather_location_name', '') || '';
  const latitude = getSetting<number | null>('weather_latitude', null);
  const longitude = getSetting<number | null>('weather_longitude', null);
  if (!name.trim() || typeof latitude !== 'number' || !Number.isFinite(latitude) || typeof longitude !== 'number' || !Number.isFinite(longitude)) {
    return null;
  }
  return { name: name.trim(), latitude, longitude };
}

export function setHouseholdWeatherLocation(location: SavedWeatherLocation | null): void {
  if (!location) {
    setSetting('weather_location_name', '');
    setSetting('weather_latitude', null);
    setSetting('weather_longitude', null);
    return;
  }
  setSetting('weather_location_name', location.name);
  setSetting('weather_latitude', location.latitude);
  setSetting('weather_longitude', location.longitude);
}

function memberLocation(member: any): SavedWeatherLocation | null {
  if (!member) return null;
  const name = typeof member.location_name === 'string' ? member.location_name.trim() : '';
  if (!name || typeof member.latitude !== 'number' || typeof member.longitude !== 'number') return null;
  if (!Number.isFinite(member.latitude) || !Number.isFinite(member.longitude)) return null;
  return { name, latitude: member.latitude, longitude: member.longitude };
}

/** Personal location if set (Settings), otherwise the household admin default. */
export function resolveWeatherLocation(member?: any): SavedWeatherLocation | null {
  return memberLocation(member) || getHouseholdWeatherLocation();
}
