import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-board-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { createEntity, qGet, qRun } = await import('./db.ts');
const { rebaseStoredFontScaleText } = await import('./displayService.ts');
const { defaultBoardConfig, normalizeBoardConfig, rotateBoardWidgets, BOARD_THEME_PRESETS, BOARD_WIDGET_DEFS, computeDaylight, findBoardWidgetPlacement } = await import('@oppidum/shared');

const app = Fastify({ logger: false, trustProxy: '127.0.0.1' });
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code, ...(err.extra || {}) });
  if (err instanceof ZodError) return reply.code(422).send({ error: 'Some fields need attention.', code: 'VALIDATION_FAILED' });
  return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' });
});
await app.register(cookie);
await registerRoutes(app);
registerSecurityHeaders(app);
await app.ready();

test.after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let cookies: Record<string, string> = {};
function absorb(res: any) {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of arr) {
    const kv = String(c).split(';')[0]!;
    const i = kv.indexOf('=');
    if (i > 0) cookies[kv.slice(0, i)] = kv.slice(i + 1);
  }
}
async function admin(method: string, url: string, payload?: any) {
  const res = await app.inject({
    method: method as any,
    url,
    payload,
    headers: {
      cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      ...(method !== 'GET' ? { 'x-csrf-token': cookies.oppidum_csrf || '' } : {}),
    },
  });
  absorb(res);
  return res;
}
async function displayGet(token: string, url: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

let sharedDisplayId = '';
let sharedDisplayToken = '';

test('board config: defaults, validation, save, snapshot, preview, copy/paste normalization and weather', async () => {
  const portraitDefault = defaultBoardConfig('portrait');
  assert.equal(portraitDefault.widgets.length, 4);
  assert.deepEqual(normalizeBoardConfig(portraitDefault, 'portrait').widgets, portraitDefault.widgets);
  const landscapeDefault = defaultBoardConfig('landscape');
  assert.equal('orientation' in normalizeBoardConfig(landscapeDefault, 'landscape'), false);
  assert.equal(normalizeBoardConfig(landscapeDefault, 'landscape').fontScale, 1);
  assert.equal(normalizeBoardConfig(landscapeDefault, 'landscape').scrollText, true);
  assert.equal(normalizeBoardConfig({ ...landscapeDefault, scrollText: false }, 'landscape').scrollText, false);
  assert.equal(normalizeBoardConfig({ ...landscapeDefault, fontScale: 9 }, 'landscape').fontScale, 1.4);
  assert.equal(normalizeBoardConfig({ ...landscapeDefault, fontScale: 0.5 }, 'landscape').fontScale, 0.6);
  assert.equal(normalizeBoardConfig({ ...landscapeDefault, fontScale: 1.26 }, 'landscape').fontScale, 1.25);
  const rebase = (fontScale: number) => JSON.parse(rebaseStoredFontScaleText(JSON.stringify({ ...landscapeDefault, fontScale })) || '{}').fontScale;
  assert.equal(rebase(1.5), 1);
  assert.equal(rebase(1.1), 0.75);
  assert.equal(rebase(2), 1.35);
  assert.equal(rebaseStoredFontScaleText(JSON.stringify({ ...landscapeDefault, fontScale: undefined })), null);
  const rotatedPortrait = rotateBoardWidgets(landscapeDefault.widgets, 'landscape', 'portrait');
  assert.deepEqual(rotatedPortrait, portraitDefault.widgets);
  const rotatedBack = rotateBoardWidgets(rotatedPortrait, 'portrait', 'landscape');
  assert.deepEqual(
    rotatedBack.map(({ id, type, x, y, w, h }) => ({ id, type, x, y, w, h })),
    landscapeDefault.widgets.map(({ id, type, x, y, w, h }) => ({ id, type, x, y, w, h })),
  );

  // A full landscape board whose short Up next widget would violate its 3×2 minimum
  // after a simple rotation is auto-arranged/shrunk into the portrait grid.
  const fullLandscape = {
    version: 1 as const,
    theme: { preset: 'sunny' },
    widgets: [
      { id: 'fit-tasks', type: 'tasks' as const, x: 8, y: 5, w: 4, h: 3, config: {} },
      { id: 'fit-clock', type: 'clock' as const, x: 8, y: 0, w: 4, h: 2, config: {} },
      { id: 'fit-list', type: 'list' as const, x: 8, y: 2, w: 4, h: 3, config: {} },
      { id: 'fit-month', type: 'month' as const, x: 0, y: 0, w: 8, h: 6, config: {} },
      { id: 'fit-weather', type: 'weather' as const, x: 0, y: 6, w: 4, h: 2, config: {} },
      { id: 'fit-agenda', type: 'agenda' as const, x: 4, y: 6, w: 4, h: 2, config: {} },
    ],
  };
  const fittedPortrait = normalizeBoardConfig(
    { ...fullLandscape, widgets: rotateBoardWidgets(fullLandscape.widgets, 'landscape', 'portrait') },
    'portrait',
  );
  assert.equal(fittedPortrait.widgets.length, 6);
  assert.ok(fittedPortrait.widgets.every((w) => w.x >= 0 && w.y >= 0 && w.x + w.w <= 8 && w.y + w.h <= 12));
  const fittedBack = normalizeBoardConfig(
    { ...fullLandscape, widgets: rotateBoardWidgets(fittedPortrait.widgets, 'portrait', 'landscape') },
    'landscape',
  );
  assert.equal(fittedBack.widgets.length, 6);

  // An impossible full board reports a clear auto-fit error instead of a misleading min-size error.
  const impossible = Array.from({ length: 16 }, (_, i) => ({
    id: `fit-impossible-${i}`,
    type: 'agenda' as const,
    x: (i % 4) * 3,
    y: Math.floor(i / 4) * 2,
    w: 3,
    h: 2,
    config: {},
  }));
  assert.throws(() => rotateBoardWidgets(impossible, 'landscape', 'portrait'), /Could not rearrange the widgets/);
  assert.throws(
    () => normalizeBoardConfig({ ...portraitDefault, widgets: [{ id: 'oob', type: 'clock', x: 8, y: 0, w: 2, h: 1, config: {} }] }, 'portrait'),
    /does not fit on the 8×12 board/,
  );

  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { householdName: 'Board Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
  });
  assert.equal(setup.statusCode, 200, setup.body);
  absorb(setup);

  // Pair a household display.
  const start = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  assert.equal(start.statusCode, 200, start.body);
  const approve = await admin('POST', `/api/admin/display-pairings/${start.json().pairing_id}/approve`, { name: 'Kitchen TV', view_member_id: null });
  assert.equal(approve.statusCode, 200, approve.body);
  const displayId = approve.json().display.id as string;
  const poll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token } });
  assert.equal(poll.statusCode, 200, poll.body);
  const displayToken = poll.json().token as string;
  sharedDisplayId = displayId;
  sharedDisplayToken = displayToken;

  // Default board and display list metadata.
  const list = await admin('GET', '/api/admin/displays');
  assert.equal(list.statusCode, 200, list.body);
  const displayRow = list.json().displays.find((d: any) => d.id === displayId);
  assert.equal(displayRow.board_customized, false);

  const defRes = await admin('GET', `/api/admin/displays/${displayId}/board`);
  assert.equal(defRes.statusCode, 200, defRes.body);
  assert.equal(defRes.json().board_customized, false);
  assert.equal(defRes.json().board.theme.preset, 'sunny');
  assert.equal(defRes.json().board.widgets.length, 4);
  assert.deepEqual(defaultBoardConfig().widgets.map((w) => w.type), ['agenda', 'tasks', 'clock', 'list']);

  // Shared helper is usable client-side/serve-side for copy/paste validation.
  const roundTrip = normalizeBoardConfig(defRes.json().board);
  assert.equal(roundTrip.version, 1);
  assert.equal(roundTrip.widgets.length, 4);

  const night = BOARD_THEME_PRESETS.find((p) => p.id === 'night')!;
  const customBoard = {
    version: 1,
    name: 'Shared family layout',
    theme: {
      preset: 'custom',
      colors: { bg: '#101010', panel: '#1A1A1A', ink: '#FFFFFF', muted: '#999999', accent: '#00FFAA', line: '#333333' },
    },
    widgets: [
      { id: 'month-main', type: 'month', x: 0, y: 0, w: 5, h: 6, config: { calendarIds: ['cal-1'], startMonday: false, showTitles: false } },
      { id: 'weather-main', type: 'weather', x: 0, y: 6, w: 5, h: 2, config: {} },
      { id: 'tasks-main', type: 'tasks', x: 5, y: 0, w: 3, h: 8, config: { mode: 'today', maxItems: 99, assigneeIds: ['m-1', 'm-1'] } },
      { id: 'clock-main', type: 'clock', x: 8, y: 0, w: 4, h: 2, config: { showDate: true, showSeconds: true, format24: false } },
      { id: 'list-main', type: 'list', x: 8, y: 2, w: 4, h: 6, config: { listIds: ['list-1'], maxLists: 5, maxItemsPerList: 99 } },
    ],
  };
  const saved = await admin('PUT', `/api/admin/displays/${displayId}/board`, { board: customBoard });
  assert.equal(saved.statusCode, 200, saved.body);
  const savedBoard = saved.json().board;
  assert.equal(savedBoard.theme.preset, 'custom');
  assert.equal(savedBoard.theme.colors.accent, '#00FFAA');
  assert.equal(savedBoard.widgets.find((w: any) => w.id === 'tasks-main').config.maxItems, 30);
  assert.deepEqual(savedBoard.widgets.find((w: any) => w.id === 'tasks-main').config.assigneeIds, ['m-1']);
  assert.equal(savedBoard.widgets.find((w: any) => w.id === 'list-main').config.maxItemsPerList, 20);
  assert.equal(savedBoard.widgets.find((w: any) => w.id === 'month-main').config.startMonday, false);

  const getSaved = await admin('GET', `/api/admin/displays/${displayId}/board`);
  assert.equal(getSaved.json().board_customized, true);
  assert.equal(getSaved.json().board.name, 'Shared family layout');
  assert.equal(getSaved.json().board.widgets.length, 5);

  // Preview candidate does not overwrite the saved board.
  const previewBoard = { ...savedBoard, theme: { preset: 'night', colors: { ...night.colors } } };
  const preview = await admin('POST', `/api/admin/displays/${displayId}/preview`, { board: previewBoard });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.deepEqual(preview.json().snapshot.board.theme.colors, night.colors);
  assert.equal(preview.json().snapshot.board.theme.preset, 'night');
  assert.equal(preview.json().snapshot.weather, null);
  assert.equal((await admin('GET', `/api/admin/displays/${displayId}/board`)).json().board.theme.preset, 'custom');

  // Live display snapshot includes the saved config.
  const snap = await displayGet(displayToken, '/api/display/snapshot');
  assert.equal(snap.statusCode, 200, snap.body);
  assert.equal(snap.json().board.name, 'Shared family layout');
  assert.equal(snap.json().board.theme.colors.accent, '#00FFAA');
  assert.equal(snap.json().board.widgets.length, 5);

  // Invalid layouts are rejected with BOARD_INVALID / bad request.
  const overlap = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
    board: {
      version: 1,
      theme: { preset: 'sunny' },
      widgets: [
        { id: 'a', type: 'clock', x: 0, y: 0, w: 4, h: 2, config: {} },
        { id: 'b', type: 'clock', x: 3, y: 1, w: 4, h: 2, config: {} },
      ],
    },
  });
  assert.equal(overlap.statusCode, 400, overlap.body);
  assert.equal(overlap.json().code, 'BOARD_INVALID');
  const outOfBounds = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
    board: { version: 1, theme: { preset: 'sunny' }, widgets: [{ id: 'm', type: 'month', x: 10, y: 0, w: 5, h: 5, config: {} }] },
  });
  assert.equal(outOfBounds.statusCode, 400, outOfBounds.body);
  const tiny = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
    board: { version: 1, theme: { preset: 'sunny' }, widgets: [{ id: 'c', type: 'clock', x: 0, y: 0, w: 1, h: 1, config: {} }] },
  });
  assert.equal(tiny.statusCode, 400, tiny.body);
  const unknown = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
    board: { version: 1, theme: { preset: 'sunny' }, widgets: [{ id: 'x', type: 'video', x: 0, y: 0, w: 4, h: 4, config: {} }] },
  });
  assert.equal(unknown.statusCode, 400, unknown.body);
  assert.equal((await admin('PUT', `/api/admin/displays/${displayId}/board`, { board: null })).statusCode, 400);

  // Placement helper falls back from recommended size to a smaller fitting size, never overlaps.
  const monthDef = BOARD_WIDGET_DEFS.find((d) => d.type === 'month')!;
  const partlyFull = [{ id: 'block', type: 'tasks' as const, x: 0, y: 0, w: 8, h: 8, config: {} }];
  const fallback = findBoardWidgetPlacement(partlyFull, monthDef);
  assert.deepEqual(fallback, { x: 8, y: 0, w: 4, h: 6, resized: true });
  const fullBoard = [{ id: 'all', type: 'tasks' as const, x: 0, y: 0, w: 12, h: 8, config: {} }];
  assert.equal(findBoardWidgetPlacement(fullBoard, monthDef), null);
  const snugBoard = [
    { id: 'left', type: 'tasks' as const, x: 0, y: 0, w: 4, h: 8, config: {} },
    { id: 'top', type: 'tasks' as const, x: 4, y: 0, w: 8, h: 4, config: {} },
  ];
  const minFit = findBoardWidgetPlacement(snugBoard, monthDef);
  assert.deepEqual(minFit, { x: 4, y: 4, w: 5, h: 4, resized: true });

  // Member-view display with a location gets weather + solar/daylight in its snapshot (provider mocked).
  const bob = createEntity('member', {
    id: 'board-bob-0000000000000000001',
    name: 'Bob',
    slug: 'bob',
    kind: 'adult',
    role: 'member',
    active: true,
    color: '#234A78',
    emoji: '🙂',
    colour_theme: 'sunny',
    location_name: 'Bristol',
    latitude: 51.4545,
    longitude: -2.5879,
  });
  const startBob = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
  const approveBob = await admin('POST', `/api/admin/display-pairings/${startBob.json().pairing_id}/approve`, { name: 'Bob board', view_member_id: bob.id });
  assert.equal(approveBob.statusCode, 200, approveBob.body);
  const pollBob = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: startBob.json().pairing_id, poll_token: startBob.json().poll_token } });
  const bobToken = pollBob.json().token as string;
  const originalFetch = globalThis.fetch;
  const seenUrls: string[] = [];
  const now = new Date();
  const solarDates = [-1, 0, 1].map((offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().slice(0, 10));
  const solarDays = solarDates.map((date) => ({ date, sunrise_at: `${date}T06:00:00.000Z`, sunset_at: `${date}T18:00:00.000Z` }));
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : String(input.url || input);
    seenUrls.push(url);
    if (url.startsWith('https://api.open-meteo.com/v1/forecast')) {
      const u = new URL(url);
      if (u.searchParams.get('daily') === 'sunrise,sunset') {
        assert.equal(u.searchParams.get('past_days'), '1');
        assert.equal(u.searchParams.get('forecast_days'), '2');
        return new Response(
          JSON.stringify({ daily: { time: solarDates, sunrise: solarDates.map((d) => `${d}T06:00`), sunset: solarDates.map((d) => `${d}T18:00`) } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ current: { temperature_2m: 12.4, apparent_temperature: 10.2, is_day: 1, weather_code: 1 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: 'unmocked' }), { status: 500 });
  }) as typeof fetch;
  try {
    const bobSnap = await displayGet(bobToken, '/api/display/snapshot');
    assert.equal(bobSnap.statusCode, 200, bobSnap.body);
    const weather = bobSnap.json().weather;
    assert.ok(weather, 'weather should be included for a view member with a location');
    assert.equal(weather.location, 'Bristol');
    assert.equal(weather.temperature_c, 12);
    assert.equal(weather.kind, 'partly-cloudy');
    assert.equal(weather.emoji, '⛅');
    assert.ok(seenUrls.some((u) => u.includes('latitude=51.4545') && u.includes('longitude=-2.5879')));
    assert.equal(bobSnap.json().board.theme.preset, 'sunny', 'second display starts with the default board');
    assert.equal(bobSnap.json().solar.name, 'Bristol');
    assert.equal(bobSnap.json().solar.days.length, 3);
    const expectedDaylight = computeDaylight(solarDays, Date.now(), { dark_before_sunset_minutes: 30, light_after_sunrise_minutes: 0 });
    assert.ok(expectedDaylight);
    assert.equal(bobSnap.json().daylight.dark, expectedDaylight!.dark);
    assert.equal(bobSnap.json().daylight.dark_before_sunset_minutes, 30);
    assert.equal(bobSnap.json().daylight.light_after_sunrise_minutes, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  void qGet;
  void qRun;
});

test('board library, names, header option, rotation and household weather location', async () => {
  const sunny = BOARD_THEME_PRESETS.find((p) => p.id === 'sunny')!;
  const nightPreset = BOARD_THEME_PRESETS.find((p) => p.id === 'night')!;
  const dayConfig = normalizeBoardConfig({
    ...defaultBoardConfig(),
    name: 'Kitchen day',
    showHeader: false,
    theme: { preset: 'sunny', colors: { ...sunny.colors } },
  });
  const nightConfig = normalizeBoardConfig({
    ...defaultBoardConfig(),
    name: 'Kitchen night',
    showHeader: true,
    theme: {
      preset: 'coast',
      colors: { ...BOARD_THEME_PRESETS.find((p) => p.id === 'coast')!.colors },
      night: {
        enabled: true,
        preset: 'night',
        colors: { ...nightPreset.colors },
        dark_before_sunset_minutes: 45,
        light_after_sunrise_minutes: 10,
      },
    } as any,
  });
  dayConfig.theme.night.enabled = false;
  assert.equal(dayConfig.showHeader, false);
  assert.equal(nightConfig.theme.night.enabled, true);
  assert.equal(nightConfig.theme.night.dark_before_sunset_minutes, 45);
  assert.equal(nightConfig.theme.night.light_after_sunrise_minutes, 10);

  const saved = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    boards: [
      { id: 'board-day', name: 'Kitchen day', config: dayConfig },
      { id: 'board-night', name: 'Kitchen night', config: nightConfig },
    ],
    rotation: { enabled: true, interval_seconds: 120, board_ids: ['board-night', 'board-day'] },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const savedBody = saved.json();
  assert.equal(savedBody.boards.length, 2);
  assert.deepEqual(savedBody.boards.map((b: any) => b.name), ['Kitchen day', 'Kitchen night']);
  assert.equal(savedBody.boards[0].config.name, 'Kitchen day');
  assert.equal(savedBody.boards[0].config.showHeader, false);
  assert.equal(savedBody.boards[1].config.theme.night.enabled, true);
  assert.equal(savedBody.boards[1].config.theme.night.dark_before_sunset_minutes, 45);
  assert.equal(savedBody.boards[1].config.theme.night.light_after_sunrise_minutes, 10);
  assert.deepEqual(savedBody.rotation, { enabled: true, interval_seconds: 120, board_ids: ['board-night', 'board-day'] });
  assert.equal(savedBody.board.name, 'Kitchen day');

  const lib = await admin('GET', `/api/admin/displays/${sharedDisplayId}/board`);
  assert.equal(lib.statusCode, 200, lib.body);
  assert.equal(lib.json().boards.length, 2);
  assert.equal(lib.json().boards[1].id, 'board-night');
  assert.equal(lib.json().rotation.interval_seconds, 120);
  assert.equal(lib.json().board.showHeader, false);

  const displays = await admin('GET', '/api/admin/displays');
  const row = displays.json().displays.find((d: any) => d.id === sharedDisplayId);
  assert.equal(row.board_name, 'Kitchen day');
  assert.equal(row.board_customized, true);

  const snap = await displayGet(sharedDisplayToken, '/api/display/snapshot');
  assert.equal(snap.statusCode, 200, snap.body);
  assert.equal(snap.json().rotation.enabled, true);
  assert.equal(snap.json().rotation.interval_seconds, 120);
  assert.equal(snap.json().rotation.boards.length, 2);
  assert.deepEqual(snap.json().rotation.boards.map((b: any) => b.name), ['Kitchen night', 'Kitchen day']);
  const expectedIndex = Math.floor(Date.now() / 120_000) % 2;
  assert.equal(snap.json().board.name, expectedIndex === 0 ? 'Kitchen night' : 'Kitchen day');

  // Preview override disables rotation and shows just the draft board.
  const preview = await admin('POST', `/api/admin/displays/${sharedDisplayId}/preview`, { board: dayConfig });
  assert.equal(preview.statusCode, 200, preview.body);
  assert.equal(preview.json().snapshot.rotation.enabled, false);
  assert.equal(preview.json().snapshot.board.name, 'Kitchen day');
  assert.equal(preview.json().snapshot.board.showHeader, false);

  // Portrait orientation validates against its 8×12 grid and is a display-level setting.
  const portraitConfig = normalizeBoardConfig({ ...defaultBoardConfig('portrait'), name: 'Portrait board' }, 'portrait');
  const previewPortrait = await admin('POST', `/api/admin/displays/${sharedDisplayId}/preview`, { board: portraitConfig, orientation: 'portrait' });
  assert.equal(previewPortrait.statusCode, 200, previewPortrait.body);
  assert.equal(previewPortrait.json().snapshot.display.orientation, 'portrait');
  assert.equal(previewPortrait.json().snapshot.board.name, 'Portrait board');
  assert.equal('orientation' in previewPortrait.json().snapshot.board, false);

  // Rotation disabled: snapshot shows primary board, no rotation loop.
  const disableRot = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    boards: [
      { id: 'board-day', name: 'Kitchen day', config: dayConfig },
      { id: 'board-night', name: 'Kitchen night', config: nightConfig },
    ],
    rotation: { enabled: false, interval_seconds: 60, board_ids: ['board-day', 'board-night'] },
  });
  assert.equal(disableRot.statusCode, 200, disableRot.body);
  const snap2 = await displayGet(sharedDisplayToken, '/api/display/snapshot');
  assert.equal(snap2.json().rotation.enabled, false);
  assert.equal(snap2.json().board.name, 'Kitchen day');

  // Validation errors.
  assert.equal((await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, { boards: [] })).statusCode, 400);
  const tooMany = Array.from({ length: 13 }, (_, i) => ({ id: `b${i}`, name: `Board ${i}`, config: defaultBoardConfig() }));
  assert.equal((await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, { boards: tooMany })).statusCode, 400);
  const badInterval = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    boards: [{ id: 'board-day', name: 'Kitchen day', config: dayConfig }],
    rotation: { enabled: true, interval_seconds: 5, board_ids: ['board-day'] },
  });
  assert.equal(badInterval.statusCode, 400, badInterval.body);
  const unknownRot = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    boards: [{ id: 'board-day', name: 'Kitchen day', config: dayConfig }],
    rotation: { enabled: true, interval_seconds: 60, board_ids: ['nope'] },
  });
  assert.equal(unknownRot.statusCode, 400, unknownRot.body);
  const dupIds = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    boards: [
      { id: 'same', name: 'One', config: dayConfig },
      { id: 'same', name: 'Two', config: dayConfig },
    ],
  });
  assert.equal(dupIds.statusCode, 400, dupIds.body);
  const badConfig = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    boards: [{ id: 'board-day', name: 'Broken', config: { version: 1, theme: { preset: 'sunny' }, widgets: [{ id: 'x', type: 'clock', x: 0, y: 0, w: 1, h: 1, config: {} }] } }],
  });
  assert.equal(badConfig.statusCode, 400, badConfig.body);

  // Household weather location: admin sets city (geocoded), members inherit unless they override.
  const originalFetch = globalThis.fetch;
  const geocodeUrls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : String(input.url || input);
    if (url.startsWith('https://geocoding-api.open-meteo.com/v1/search')) {
      geocodeUrls.push(url);
      return new Response(
        JSON.stringify({ results: [{ name: 'Bath', admin1: 'England', country: 'United Kingdom', latitude: 51.381, longitude: -2.359 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: 'unmocked' }), { status: 500 });
  }) as typeof fetch;
  try {
    const settings = await admin('PATCH', '/api/admin/settings', { weather_location: 'Bath' });
    assert.equal(settings.statusCode, 200, settings.body);
    assert.equal(settings.json().weather_location.name, 'Bath, England, United Kingdom');
    assert.ok(geocodeUrls.length >= 1);
    const overview = await admin('GET', '/api/admin/overview');
    assert.equal(overview.json().household.weather_location.name, 'Bath, England, United Kingdom');
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'admin@example.com', password: 'adminpassword123' } });
    const adminToken = login.json().token as string;
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { 'x-device-token': adminToken } });
    assert.equal(me.json().household_weather_location, 'Bath, England, United Kingdom');
    // /api/weather falls back to the household location when the member has no personal location.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : String(input.url || input);
      assert.match(url, /latitude=51.381/);
      assert.match(url, /longitude=-2.359/);
      return new Response(JSON.stringify({ current: { temperature_2m: 9.2, apparent_temperature: 8, is_day: 1, weather_code: 3 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const wx = await app.inject({ method: 'GET', url: '/api/weather', headers: { 'x-device-token': adminToken } });
    assert.equal(wx.statusCode, 200, wx.body);
    assert.equal(wx.json().weather.location, 'Bath, England, United Kingdom');
    assert.equal(wx.json().weather.kind, 'cloudy');
  } finally {
    globalThis.fetch = originalFetch;
  }
  const clear = await admin('PATCH', '/api/admin/settings', { weather_location: '' });
  assert.equal(clear.statusCode, 200, clear.body);
  const clearedOverview = await admin('GET', '/api/admin/overview');
  assert.equal(clearedOverview.json().household.weather_location, null);

  // Display-level portrait orientation applies to every board and is persisted on the display.
  const portraitBoard = normalizeBoardConfig(defaultBoardConfig('portrait'), 'portrait');
  const savedPortrait = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    orientation: 'portrait',
    boards: [{ id: 'portrait-main', name: 'Portrait kitchen', config: portraitBoard }],
    rotation: { enabled: false, interval_seconds: 60, board_ids: ['portrait-main'] },
  });
  assert.equal(savedPortrait.statusCode, 200, savedPortrait.body);
  assert.equal(savedPortrait.json().orientation, 'portrait');
  const libPortrait = await admin('GET', `/api/admin/displays/${sharedDisplayId}/board`);
  assert.equal(libPortrait.statusCode, 200, libPortrait.body);
  assert.equal(libPortrait.json().orientation, 'portrait');
  assert.equal(libPortrait.json().boards[0].name, 'Portrait kitchen');
  const snapPortrait = await displayGet(sharedDisplayToken, '/api/display/snapshot');
  assert.equal(snapPortrait.statusCode, 200, snapPortrait.body);
  assert.equal(snapPortrait.json().display.orientation, 'portrait');
  assert.equal(snapPortrait.json().board.name, 'Portrait kitchen');
  const badOrientation = await admin('PUT', `/api/admin/displays/${sharedDisplayId}/boards`, {
    orientation: 'sideways',
    boards: [{ id: 'portrait-main', name: 'Portrait kitchen', config: portraitBoard }],
  });
  assert.equal(badOrientation.statusCode, 400, badOrientation.body);
  assert.equal(badOrientation.json().code, 'BOARD_INVALID');
});
