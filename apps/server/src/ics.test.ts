import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMetadataBlock,
  buildNewEventIcs,
  composeDescription,
  emptyMeta,
  formatIcsDate,
  parseDescriptionBlock,
  parseVcalendar,
  patchVeventIcs,
} from './ics.ts';

test('parseDescriptionBlock parses the trailing block and strips it from the body', () => {
  const desc = 'Bring packed lunch.\n\n---\nowner: Sam\nvisible: Alex, Jordan\ntags: School, Trip\n---\nnot part of block';
  // The last `---` line starts a block only when everything after it is key: value lines.
  const meta = parseDescriptionBlock(desc);
  assert.equal(meta.has_block, false);
  assert.equal(meta.has_visibility, false);
  assert.equal(meta.body, desc);

  const good = 'Bring packed lunch.\n\n---\nowner: Sam\nvisible: Alex, Jordan\ntags: School, Trip';
  const m = parseDescriptionBlock(good);
  assert.equal(m.has_block, true);
  assert.equal(m.has_visibility, true);
  assert.equal(m.owner_slug, 'sam');
  assert.equal(m.visible_all, false);
  assert.deepEqual(m.visible_slugs, ['alex', 'jordan']);
  assert.deepEqual(m.tags, ['school', 'trip']);
  assert.equal(m.body, 'Bring packed lunch.');
  assert.equal(m.deleted, null);
});

test('visible: all and deleted tombstones are understood', () => {
  const m = parseDescriptionBlock('Notes\n\n---\nowner: alex\nvisible: all\ntags: family\ndeleted: 2026-12-19');
  assert.equal(m.visible_all, true);
  assert.equal(m.deleted, '2026-12-19');
  assert.equal(m.has_visibility, true);
});

test('composeDescription writes canonical block at the end and round-trips', () => {
  const meta = {
    owner_slug: 'John',
    visible_all: false,
    visible_slugs: ['John', 'Jordan'],
    tags: ['School', 'school', 'medical'],
    unknown: { 'x-custom': 'keep me' },
  };
  const text = composeDescription('Line one\nLine two\n\n', meta);
  assert.match(text, /^Line one\nLine two\n\n---\nowner: john\nvisible: john, jordan\ntags: school, medical\nx-custom: keep me$/);
  const back = parseDescriptionBlock(text);
  assert.equal(back.owner_slug, 'john');
  assert.deepEqual(back.visible_slugs, ['john', 'jordan']);
  assert.deepEqual(back.tags, ['school', 'medical']);
  assert.equal(back.unknown['x-custom'], 'keep me');
  assert.equal(back.body, 'Line one\nLine two');
});

test('metadata block without owner/visible is not visible', () => {
  const m = parseDescriptionBlock('Notes\n\n---\ntags: medical');
  assert.equal(m.has_block, true);
  assert.equal(m.has_visibility, false);
  assert.deepEqual(m.tags, ['medical']);
});

test('empty body composes and a bare --- footer with no keys is not a block', () => {
  const text = composeDescription('', { owner_slug: null, visible_all: true, visible_slugs: [], tags: [] });
  assert.equal(text, '---\nvisible: all');
  const m = parseDescriptionBlock('Just notes\n---\n');
  assert.equal(m.has_block, false);
  assert.equal(m.has_visibility, false);
});

test('buildNewEventIcs and parseVcalendar round-trip an all-day event', () => {
  const meta = { owner_slug: 'sam', visible_all: false, visible_slugs: ['alex'], tags: ['school'] };
  const ics = buildNewEventIcs({
    uid: 'oppidum-abc@oppidum',
    title: 'Mufti day; bring £1, please',
    description: composeDescription('Wear own clothes.\n\n---', meta).replace('---\n', ''),
    location: 'School hall',
    start_at: '2026-12-21T00:00:00.000Z',
    end_at: '2026-12-22T00:00:00.000Z',
    all_day: true,
    rrule: null,
    exdates: [],
  });
  // Rebuild with a clean compose (the replace above intentionally exercises odd input).
  const clean = buildNewEventIcs({
    uid: 'oppidum-abc@oppidum',
    title: 'Mufti day; bring £1, please',
    description: composeDescription('Wear own clothes.', meta),
    location: 'School hall',
    start_at: '2026-12-21T00:00:00.000Z',
    end_at: '2026-12-22T00:00:00.000Z',
    all_day: true,
    rrule: null,
    exdates: [],
  });
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261221'));
  const parsed = parseVcalendar(clean, 'Europe/London')[0]!;
  assert.equal(parsed.uid, 'oppidum-abc@oppidum');
  assert.equal(parsed.title, 'Mufti day; bring £1, please');
  assert.equal(parsed.description, 'Wear own clothes.');
  assert.equal(parsed.location, 'School hall');
  assert.equal(parsed.all_day, true);
  assert.equal(parsed.start_at, '2026-12-21T00:00:00.000Z');
  assert.equal(parsed.end_at, '2026-12-22T00:00:00.000Z');
  assert.equal(parsed.meta.owner_slug, 'sam');
  assert.deepEqual(parsed.meta.visible_slugs, ['alex']);
  assert.deepEqual(parsed.meta.tags, ['school']);
});

test('timezone wall time and timed events parse to UTC', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:test-1@example.com',
    'DTSTART;TZID=Europe/London:20260701T100000',
    'DTEND;TZID=Europe/London:20260701T110000',
    'DESCRIPTION:Swim\\n\\n---\\nowner: alex\\nvisible: alex\\n\\ntags: sport',
    'SUMMARY:Swim club',
    'RRULE:FREQ=WEEKLY;BYDAY=WE',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const p = parseVcalendar(ics, 'UTC')[0]!;
  assert.equal(p.start_at, '2026-07-01T09:00:00.000Z'); // BST = UTC+1
  assert.equal(p.end_at, '2026-07-01T10:00:00.000Z');
  assert.equal(p.all_day, false);
  assert.equal(p.rrule, 'FREQ=WEEKLY;BYDAY=WE');
  // "Swim" is the body; the trailing key:value block (blank lines allowed) is parsed.
  assert.equal(p.meta.has_visibility, true);
  assert.equal(p.meta.owner_slug, 'alex');
  assert.deepEqual(p.meta.visible_slugs, ['alex']);
  assert.deepEqual(p.meta.tags, ['sport']);
  assert.equal(p.meta.body, 'Swim');
});

test('patchVeventIcs updates known fields, preserves unknown properties and VALARM', () => {
  const original = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'BEGIN:VEVENT',
    'UID:ext-1@example.com',
    'DTSTAMP:20261201T000000Z',
    'ATTENDEE;CN=Someone:mailto:someone@example.com',
    'X-CUSTOM-FLAG:keep-me',
    'DTSTART:20261224T100000Z',
    'DTEND:20261224T110000Z',
    'SUMMARY:Old title',
    'DESCRIPTION:Old notes',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT15M',
    'DESCRIPTION:Alarm text stays',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const patched = patchVeventIcs(original, {
    uid: 'ext-1@example.com',
    title: 'New title',
    description: composeDescription('New notes', { owner_slug: 'alex', visible_all: true }),
    location: 'Kitchen',
    start_at: '2026-12-24T11:00:00.000Z',
    end_at: '2026-12-24T12:30:00.000Z',
    all_day: false,
    rrule: null,
    exdates: [],
    sequence: 2,
  });
  assert.ok(patched.includes('X-CUSTOM-FLAG:keep-me'));
  assert.ok(patched.includes('ATTENDEE;CN=Someone:mailto:someone@example.com'));
  assert.ok(patched.includes('DESCRIPTION:Alarm text stays'));
  assert.ok(!patched.includes('Old notes'));
  assert.ok(patched.includes('SUMMARY:New title'));
  assert.ok(patched.includes('DTSTART:20261224T110000Z'));
  assert.ok(patched.includes('DTEND:20261224T123000Z'));
  assert.ok(patched.includes('LOCATION:Kitchen'));
  assert.ok(patched.includes('SEQUENCE:2'));
  const parsed = parseVcalendar(patched, 'UTC')[0]!;
  assert.equal(parsed.title, 'New title');
  assert.equal(parsed.description, 'New notes');
  assert.equal(parsed.meta.owner_slug, 'alex');
  assert.equal(parsed.meta.visible_all, true);
  assert.equal(parsed.start_at, '2026-12-24T11:00:00.000Z');
});

test('formatIcsDate and emptyMeta basics', () => {
  assert.equal(formatIcsDate('2026-12-21T00:00:00.000Z', true), '20261221');
  assert.equal(formatIcsDate('2026-12-21T09:30:00.000Z', false), '20261221T093000Z');
  const meta = emptyMeta('hello');
  assert.equal(meta.has_block, false);
  assert.equal(buildMetadataBlock({ visible_slugs: ['a'] }), '---\nvisible: a');
});

test('Oppidum footer banner with prose, keys and deep link round-trips', () => {
  const meta = {
    owner_slug: 'alex',
    visible_all: false,
    visible_slugs: ['jordan'],
    tags: ['school'],
    site_url: 'https://oppidum.example.com',
    open_url: 'https://oppidum.example.com/calendar?event=01abc',
  };
  const text = composeDescription('Bring the letter', meta);
  assert.ok(text.startsWith('Bring the letter\n\n---\n🏛️ Added by Oppidum at https://oppidum.example.com\n'));
  assert.ok(text.includes("Please don't edit or remove these lines — change owner, visibility or tags in Oppidum."));
  assert.ok(text.endsWith('Open in Oppidum: https://oppidum.example.com/calendar?event=01abc'));
  const back = parseDescriptionBlock(text);
  assert.equal(back.has_block, true);
  assert.equal(back.body, 'Bring the letter');
  assert.equal(back.owner_slug, 'alex');
  assert.deepEqual(back.visible_slugs, ['jordan']);
  assert.deepEqual(back.tags, ['school']);
  assert.equal(back.deleted, null);
  assert.deepEqual(back.unknown, {});
});

test('footer block works through ICS folding/escaping and keeps tombstone semantics', () => {
  const meta = {
    owner_slug: 'sam',
    visible_all: true,
    tags: ['medical', 'school'],
    deleted: '2026-12-19',
    site_url: 'https://oppidum.example.com',
  };
  const ics = buildNewEventIcs({
    uid: 'x@y',
    title: 'Tombstone test',
    description: composeDescription('Original notes', meta),
    location: '',
    start_at: '2026-12-22T10:00:00.000Z',
    end_at: '2026-12-22T11:00:00.000Z',
    all_day: false,
    rrule: null,
    exdates: [],
  });
  const parsed = parseVcalendar(ics, 'UTC')[0]!;
  assert.equal(parsed.description, 'Original notes');
  assert.equal(parsed.meta.has_block, true);
  assert.equal(parsed.meta.deleted, '2026-12-19');
  assert.equal(parsed.meta.visible_all, true);
  assert.equal(parsed.meta.owner_slug, 'sam');
  assert.deepEqual(parsed.meta.tags, ['medical', 'school']);
  assert.equal(parsed.meta.has_visibility, true);
});

test('footer block preserves unknown keys and does not treat arbitrary notes after --- as a block', () => {
  const withUnknown = composeDescription('Notes', {
    owner_slug: 'alex',
    visible_slugs: ['alex'],
    unknown: { 'x-custom': 'keep' },
    site_url: 'https://example.test',
    open_url: 'https://example.test/calendar?event=1',
  });
  const p = parseDescriptionBlock(withUnknown);
  assert.equal(p.owner_slug, 'alex');
  assert.equal(p.unknown['x-custom'], 'keep');
  assert.equal(p.has_visibility, true);

  const prose = parseDescriptionBlock('Notes\n\n---\nJust some text with no keys at all.');
  assert.equal(prose.has_block, false);
  assert.equal(prose.has_visibility, false);
  assert.equal(prose.body, 'Notes\n\n---\nJust some text with no keys at all.');
});

test('ICS serialization strips CR/LF from UID and RRULE (line injection)', async () => {
  const Ics = await import('./ics.ts');
  const raw = Ics.buildNewEventIcs({
    uid: 'evil\r\nATTENDEE:mailto:attacker@example.com',
    title: 'Hello',
    description: '',
    location: '',
    start_at: '2026-12-21T10:00:00.000Z',
    end_at: '2026-12-21T11:00:00.000Z',
    all_day: false,
    rrule: 'FREQ=DAILY\r\nORGANIZER:mailto:x@example.com',
    exdates: [],
  });
  assert.ok(!/^ATTENDEE:/m.test(raw), 'UID must not inject an ATTENDEE line');
  assert.ok(!/^ORGANIZER:/m.test(raw), 'RRULE must not inject an ORGANIZER line');
  assert.match(raw, /UID:evilATTENDEE:mailto:attacker@example\.com\r\n/);
});
