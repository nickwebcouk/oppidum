import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDaylight } from '@oppidum/shared';
import { classifyWeather, fetchSolarTimes, fetchWeather, geocodePlace } from './weather.ts';

test('weather callouts stay generic and friendly', () => {
  assert.deepEqual(classifyWeather(0, true, 14, 14), { kind: 'sunny', emoji: '☀️', label: 'Sunny' });
  assert.deepEqual(classifyWeather(0, false, 8, 8), { kind: 'clear', emoji: '🌙', label: 'Clear' });
  assert.equal(classifyWeather(2, true, 15, 15).label, 'Partly cloudy');
  assert.equal(classifyWeather(3, true, 2, 0).label, 'Cold and cloudy');
  assert.equal(classifyWeather(0, true, 27, 28).label, 'Warm and sunny');
  assert.equal(classifyWeather(45, true, 5, 5).label, 'Foggy');
  assert.equal(classifyWeather(51, true, 9, 8).label, 'Drizzly');
  assert.equal(classifyWeather(63, true, 9, 8).label, 'Rainy');
  assert.equal(classifyWeather(73, true, -1, -4).label, 'Snowy');
  assert.equal(classifyWeather(95, true, 18, 18).label, 'Thunderstorms');
  assert.equal(classifyWeather(80, true, 12, 11).label, 'Rainy');
});

test('geocodePlace parses the first Open-Meteo hit and geocodePlace returns null on empty results', async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: any) => {
      const u = new URL(String(input));
      assert.equal(u.searchParams.get('name'), 'Bristol');
      assert.equal(u.searchParams.get('count'), '1');
      return new Response(
        JSON.stringify({
          results: [{ name: 'Bristol', admin1: 'England', country: 'United Kingdom', latitude: 51.45451, longitude: -2.58791 }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const hit = await geocodePlace('Bristol');
    assert.deepEqual(hit, { name: 'Bristol, England, United Kingdom', latitude: 51.4545, longitude: -2.5879 });

    globalThis.fetch = (async () => new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    assert.equal(await geocodePlace('Nowhere at all'), null);
  } finally {
    globalThis.fetch = orig;
  }
});

test('fetchWeather turns Open-Meteo current conditions into a WeatherInfo', async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: any) => {
      const u = new URL(String(input));
      assert.equal(u.searchParams.get('latitude'), '51.4545');
      assert.equal(u.searchParams.get('longitude'), '-2.5879');
      assert.match(u.searchParams.get('current') || '', /weather_code/);
      return new Response(
        JSON.stringify({ current: { temperature_2m: 11.2, apparent_temperature: 9.4, weather_code: 61, is_day: 1 } }),
        { status: 200 },
      );
    }) as typeof fetch;
    const w = await fetchWeather(51.4545, -2.5879, 'Bristol, England, United Kingdom');
    assert.deepEqual(w, {
      location: 'Bristol, England, United Kingdom',
      temperature_c: 11,
      feels_like_c: 9,
      is_day: true,
      kind: 'rainy',
      emoji: '🌧️',
      label: 'Rainy',
    });
  } finally {
    globalThis.fetch = orig;
  }
});


test('fetchSolarTimes parses Open-Meteo sunrise/sunset UTC times', async () => {
  const orig = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: any) => {
      const u = new URL(String(input));
      assert.equal(u.searchParams.get('latitude'), '12.345');
      assert.equal(u.searchParams.get('longitude'), '67.89');
      assert.equal(u.searchParams.get('daily'), 'sunrise,sunset');
      assert.equal(u.searchParams.get('timezone'), 'UTC');
      assert.equal(u.searchParams.get('past_days'), '1');
      assert.equal(u.searchParams.get('forecast_days'), '2');
      return new Response(
        JSON.stringify({
          daily: {
            time: ['2026-12-19', '2026-12-20', '2026-12-21'],
            sunrise: ['2026-12-19T07:59', '2026-12-20T08:00', '2026-12-21T08:01'],
            sunset: ['2026-12-19T15:55', '2026-12-20T15:55', '2026-12-21T15:56'],
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const days = await fetchSolarTimes(12.345, 67.89);
    assert.ok(days);
    assert.deepEqual(days, [
      { date: '2026-12-19', sunrise_at: '2026-12-19T07:59:00.000Z', sunset_at: '2026-12-19T15:55:00.000Z' },
      { date: '2026-12-20', sunrise_at: '2026-12-20T08:00:00.000Z', sunset_at: '2026-12-20T15:55:00.000Z' },
      { date: '2026-12-21', sunrise_at: '2026-12-21T08:01:00.000Z', sunset_at: '2026-12-21T15:56:00.000Z' },
    ]);
  } finally {
    globalThis.fetch = orig;
  }
});

test('computeDaylight applies pre-sunset and post-sunrise offsets', () => {
  const days = [
    { date: '2026-12-19', sunrise_at: '2026-12-19T08:00:00.000Z', sunset_at: '2026-12-19T16:00:00.000Z' },
    { date: '2026-12-20', sunrise_at: '2026-12-20T08:00:00.000Z', sunset_at: '2026-12-20T16:00:00.000Z' },
    { date: '2026-12-21', sunrise_at: '2026-12-21T08:00:00.000Z', sunset_at: '2026-12-21T16:00:00.000Z' },
  ];
  const offsets = { dark_before_sunset_minutes: 30, light_after_sunrise_minutes: 15 };
  // 15:00 UTC: day still, next change dark at 15:30.
  const before = computeDaylight(days, Date.parse('2026-12-20T15:00:00.000Z'), offsets)!;
  assert.equal(before.dark, false);
  assert.equal(before.next_change_at, '2026-12-20T15:30:00.000Z');
  // 15:45 UTC: dark already (30 mins before sunset).
  const afterDark = computeDaylight(days, Date.parse('2026-12-20T15:45:00.000Z'), offsets)!;
  assert.equal(afterDark.dark, true);
  assert.equal(afterDark.next_change_at, '2026-12-21T08:15:00.000Z');
  // 08:10 UTC: still dark, goes light 15 mins after sunrise.
  const beforeLight = computeDaylight(days, Date.parse('2026-12-20T08:10:00.000Z'), offsets)!;
  assert.equal(beforeLight.dark, true);
  assert.equal(beforeLight.next_change_at, '2026-12-20T08:15:00.000Z');
  // 08:20 UTC: light again.
  const afterLight = computeDaylight(days, Date.parse('2026-12-20T08:20:00.000Z'), offsets)!;
  assert.equal(afterLight.dark, false);
  assert.equal(afterLight.next_change_at, '2026-12-20T15:30:00.000Z');
});
