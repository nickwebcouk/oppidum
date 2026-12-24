(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    token: null,
    apiBase: '',
    snapshot: null,
    board: null,
    timer: null,
    clockTimer: null,
    loading: false,
    lastOk: null,
    preview: false,
    clockNodes: [],
    weatherNodes: [],
    photoWidgets: {},
    photoPositions: {},
    photoOrders: {},
    scrollAnims: [],
    rotation: null,
    rotationIndex: -1,
    currentDark: false,
  };
  const FALLBACK_COLORS = { bg: '#FFF4DC', panel: '#FFFCF5', ink: '#1C2742', muted: '#5E6678', accent: '#FFC83D', line: '#E7D9BE' };
  const WIDGET_ICONS = { clock: '🕒', agenda: '📅', month: '🗓️', tasks: '✅', list: '🛒', weather: '🌤️', photos: '🖼️', rss: '📰' };
  const WIDGET_NAMES = { clock: 'Clock', agenda: 'Up next', month: 'Month calendar', tasks: 'Tasks', list: 'Lists', weather: 'Weather', photos: 'Photos', rss: 'RSS feed' };
  const WEEKDAY_SHORT_MON = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const WEEKDAY_SHORT_SUN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function postToParent(msg) {
    try { if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*'); } catch {}
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'class') node.className = v;
        else if (k === 'style') node.style.cssText = v;
        else if (k === 'text') node.textContent = v;
        else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const child of children || []) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function clampInt(v, min, max, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  }
  function normalizeFontScale(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1;
    const stepped = Math.round(n / 0.05) * 0.05;
    return Math.min(1.4, Math.max(0.6, Math.round(stepped * 100) / 100));
  }
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return { r: 28, g: 39, b: 66 };
    return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16) };
  }
  function rgba(hex, a) { const c = hexToRgb(hex); return `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`; }

  function computeDarkForBoard(board, snapshot, nowMs) {
    const days = snapshot && snapshot.solar && Array.isArray(snapshot.solar.days) ? snapshot.solar.days : null;
    if (days && days.length) {
      const nightCfg = (board && board.theme && board.theme.night) || {};
      const darkBefore = Math.max(0, Math.min(180, Number(nightCfg.dark_before_sunset_minutes ?? 30))) * 60000;
      const lightAfter = Math.max(0, Math.min(180, Number(nightCfg.light_after_sunrise_minutes ?? 0))) * 60000;
      const events = [];
      for (const day of days) {
        const up = Date.parse(day.sunrise_at);
        const down = Date.parse(day.sunset_at);
        if (Number.isFinite(up)) events.push({ at: up + lightAfter, dark: false });
        if (Number.isFinite(down)) events.push({ at: down - darkBefore, dark: true });
      }
      events.sort((a, b) => a.at - b.at);
      let last = null;
      for (const ev of events) {
        if (ev.at <= nowMs) last = ev;
        else break;
      }
      if (last) return last.dark;
    }
    if (snapshot && snapshot.daylight && typeof snapshot.daylight.dark === 'boolean') return snapshot.daylight.dark;
    return false;
  }

  function resolveBoardColors(board, snapshot) {
    const night = board && board.theme && board.theme.night;
    if (night && night.enabled && night.colors && computeDarkForBoard(board, snapshot, Date.now())) {
      return night.colors;
    }
    return (board && board.theme && board.theme.colors) || FALLBACK_COLORS;
  }

  function applyTheme(board) {
    const night = board && board.theme && board.theme.night;
    const isNight = !!(night && night.enabled && computeDarkForBoard(board, state.snapshot, Date.now()));
    state.currentDark = isNight;
    const c = Object.assign({}, FALLBACK_COLORS, resolveBoardColors(board, state.snapshot));
    const root = document.documentElement.style;
    root.setProperty('--bs-bg', c.bg);
    root.setProperty('--bs-panel', c.panel);
    root.setProperty('--bs-ink', c.ink);
    root.setProperty('--bs-muted', c.muted);
    root.setProperty('--bs-accent', c.accent);
    root.setProperty('--bs-line', c.line);
    root.setProperty('--bs-chip-bg', rgba(c.ink, 0.07));
    root.setProperty('--bs-chip-line', rgba(c.ink, 0.18));
    root.setProperty('--bs-soft', rgba(c.ink, 0.035));
    root.setProperty('--bs-accent-soft', rgba(c.accent, 0.28));
    root.setProperty('--bs-shadow', `0 18px 42px ${rgba(c.ink, 0.08)}`);
    // Keep contrast reasonable for danger chips on dark themes.
    const dark = hexToRgb(c.bg).r + hexToRgb(c.bg).g + hexToRgb(c.bg).b < 240;
    root.setProperty('--bs-danger-bg', dark ? rgba('#E5523A', 0.28) : '#FFE0DA');
    root.setProperty('--bs-danger-ink', dark ? '#FFD7D0' : '#8E2E1F');
    root.setProperty('--bs-today-bg', rgba(c.accent, 0.3));
    root.setProperty('--bs-font-scale', String(normalizeFontScale(board && board.fontScale)));
  }

  function refreshDaylight() {
    const board = state.board;
    if (!board) return;
    const night = board.theme && board.theme.night;
    const shouldDark = !!(night && night.enabled && computeDarkForBoard(board, state.snapshot, Date.now()));
    if (shouldDark !== state.currentDark) applyTheme(board);
  }

  function applyHeader(board) {
    const app = $('app');
    const head = document.querySelector('.bs-head');
    const show = !board || board.showHeader !== false;
    if (head) head.style.display = show ? '' : 'none';
    if (app) app.classList.toggle('no-header', !show);
  }

  function tz() { return (state.snapshot && state.snapshot.household && state.snapshot.household.timezone) || undefined; }

  function localParts(iso, timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone }).formatToParts(new Date(iso));
      const get = (t) => parts.find((p) => p.type === t)?.value || '';
      const h = Number(get('hour'));
      return { y: Number(get('year')), m: Number(get('month')), d: Number(get('day')), hh: h === 24 ? 0 : h, mm: Number(get('minute')), ss: Number(get('second')) };
    } catch {
      const d = new Date(iso);
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds() };
    }
  }
  function dateKeyFromParts(p) { return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; }
  function localDateKey(iso, timeZone) { return dateKeyFromParts(localParts(iso, timeZone)); }
  function todayKey() { return localDateKey(new Date().toISOString(), tz()); }
  function eventDateKey(occ) {
    if (occ.all_day) return String(occ.start_at || '').slice(0, 10);
    return localDateKey(occ.start_at, tz());
  }
  function fmtTime(iso, opts) {
    try { return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, ...(opts || {}), timeZone: tz() }).format(new Date(iso)); }
    catch { return ''; }
  }
  function dayLabelForKey(key) {
    const today = todayKey();
    if (key === today) return 'Today';
    const tomorrow = localDateKey(new Date(Date.now() + 86_400_000).toISOString(), tz());
    if (key === tomorrow) return 'Tomorrow';
    try {
      const [y, m, d] = key.split('-').map(Number);
      return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
    } catch { return key; }
  }
  function fmtDayMonth(iso) {
    try { return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz() }).format(new Date(iso)); }
    catch { return ''; }
  }

  function makeWidgetShell(widget) {
    const section = el('section', {
      class: `bs-widget bs-widget-${widget.type}`,
      'aria-label': WIDGET_NAMES[widget.type] || widget.type,
      style: `grid-column:${widget.x + 1} / span ${widget.w};grid-row:${widget.y + 1} / span ${widget.h};`,
      'data-widget-type': widget.type,
    });
    return section;
  }
  function addWidgetHead(section, title, meta) {
    const head = el('div', { class: 'bs-widget-head' }, [
      el('h2', { class: 'bs-autoscroll' }, [el('span', { class: 'bs-scroll-inner', text: title })]),
      meta ? el('span', { class: 'bs-pill', text: meta }) : null,
    ]);
    section.appendChild(head);
  }

  // ------------------------------ Clock -----------------------------------
  function renderClockWidget(section, widget, showHead) {
    const cfg = Object.assign({ showDate: true, showSeconds: false, format24: true }, widget.config || {});
    if (showHead) addWidgetHead(section, WIDGET_ICONS.clock + ' Clock', '');
    const timeEl = el('div', { class: 'bs-clock-time', text: '--:--' });
    const dateEl = el('div', { class: 'bs-clock-date', text: '' });
    const wrap = el('div', { class: 'bs-clock' }, [timeEl, cfg.showDate ? dateEl : null]);
    section.appendChild(wrap);
    state.clockNodes.push({ wrap, timeEl, dateEl, cfg });
  }
  function updateClocks() {
    const zone = tz();
    for (const node of state.clockNodes) {
      try {
        const opts = { hour: '2-digit', minute: '2-digit', hour12: !node.cfg.format24, timeZone: zone };
        if (node.cfg.showSeconds) opts.second = '2-digit';
        node.timeEl.textContent = new Intl.DateTimeFormat('en-GB', opts).format(new Date());
        if (node.cfg.showDate) {
          node.dateEl.textContent = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: zone }).format(new Date());
        }
      } catch { /* keep old text */ }
    }
  }

  // ------------------------------ Agenda ----------------------------------
  function renderAgendaWidget(section, widget, data) {
    const cfg = Object.assign({ days: 7, maxItems: 10, calendarIds: [], showLocation: true }, widget.config || {});
    const days = clampInt(cfg.days, 1, 31, 7);
    const maxItems = clampInt(cfg.maxItems, 1, 30, 10);
    const calFilter = new Set(Array.isArray(cfg.calendarIds) ? cfg.calendarIds : []);
    const now = Date.now();
    const cutoff = now + days * 86_400_000;
    const occs = (data.occurrences || [])
      .filter((o) => (calFilter.size === 0 || calFilter.has(o.calendar_id)) && new Date(o.end_at).getTime() > now && new Date(o.start_at).getTime() <= cutoff)
      .sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime())
      .slice(0, maxItems);
    addWidgetHead(section, WIDGET_ICONS.agenda + ' Up next', occs.length ? String(occs.length) : '');
    const body = el('div', { class: 'bs-widget-body bs-agenda' });
    if (!occs.length) {
      body.appendChild(el('div', { class: 'bs-empty', text: 'Nothing coming up — enjoy the calm.' }));
    } else {
      let lastDay = '';
      for (const occ of occs) {
        const key = eventDateKey(occ);
        if (key !== lastDay) {
          lastDay = key;
          body.appendChild(el('div', { class: 'bs-day-label', text: dayLabelForKey(key) }));
        }
        const sameDay = key === todayKey();
        const timeLabel = occ.all_day ? 'All day' : sameDay ? fmtTime(occ.start_at) : fmtTime(occ.start_at);
        const row = el('div', { class: 'bs-event' }, [
          el('div', { class: 'bs-event-bar', style: `background:${occ.calendar_color || '#0E8F8B'}` }),
          el('div', { class: 'bs-event-time', text: timeLabel }),
          el('div', { class: 'bs-event-body' }, [
            el('div', { class: 'bs-event-title bs-autoscroll', 'data-autoscroll': 'multi' }, [el('span', { class: 'bs-scroll-inner', text: occ.title || '(untitled)' })]),
            cfg.showLocation && occ.location ? el('div', { class: 'bs-event-meta bs-autoscroll' }, [el('span', { class: 'bs-scroll-inner', text: occ.location })]) : null,
          ]),
        ]);
        body.appendChild(row);
      }
    }
    section.appendChild(body);
  }

  // ------------------------------ Month -----------------------------------
  function renderMonthWidget(section, widget, data) {
    const cfg = Object.assign({ calendarIds: [], startMonday: true, showTitles: true }, widget.config || {});
    const calFilter = new Set(Array.isArray(cfg.calendarIds) ? cfg.calendarIds : []);
    const zone = tz();
    const nowParts = localParts(new Date().toISOString(), zone);
    const year = nowParts.y, month = nowParts.m;
    const today = todayKey();
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const offset = cfg.startMonday ? (firstDow + 6) % 7 : firstDow;
    const rows = Math.max(4, Math.ceil((offset + daysInMonth) / 7));
    const weekdays = cfg.startMonday ? WEEKDAY_SHORT_MON : WEEKDAY_SHORT_SUN;
    const monthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
    addWidgetHead(section, WIDGET_ICONS.month + ' Month calendar', '');
    const byDay = new Map();
    for (const occ of data.occurrences || []) {
      if (calFilter.size && !calFilter.has(occ.calendar_id)) continue;
      const key = eventDateKey(occ);
      if (!key.startsWith(`${year}-${String(month).padStart(2, '0')}`)) continue;
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(occ);
    }
    const wrap = el('div', { class: 'bs-month' }, [el('div', { class: 'bs-month-title', text: monthLabel })]);
    const weekHead = el('div', { class: 'bs-month-weekdays' }, weekdays.map((d) => el('span', { text: d })));
    wrap.appendChild(weekHead);
    const grid = el('div', { class: 'bs-month-grid', style: `grid-template-rows:repeat(${rows},minmax(0,1fr));` });
    for (let i = 0; i < offset; i++) grid.appendChild(el('div', { class: 'bs-month-cell blank' }));
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const cell = el('div', { class: 'bs-month-cell' + (key === today ? ' today' : '') });
      cell.appendChild(el('div', { class: 'bs-month-day', text: String(day) }));
      const evs = (byDay.get(key) || []).sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());
      if (cfg.showTitles) {
        const maxShow = rows <= 5 ? 3 : 2;
        for (const occ of evs.slice(0, maxShow)) {
          const row = el('div', { class: 'bs-month-ev' }, [
            el('span', { class: 'dot', style: `background:${occ.calendar_color || '#0E8F8B'}` }),
            el('span', { class: 'bs-month-ev-text bs-autoscroll' }, [
              el('span', { class: 'bs-scroll-inner', text: (occ.all_day ? '' : fmtTime(occ.start_at) + ' ') + (occ.title || '(untitled)') }),
            ]),
          ]);
          cell.appendChild(row);
        }
        if (evs.length > maxShow) cell.appendChild(el('div', { class: 'bs-month-more', text: '+' + (evs.length - maxShow) + ' more' }));
      } else if (evs.length) {
        const dots = el('div', { class: 'bs-month-dotrow' });
        for (const occ of evs.slice(0, 6)) dots.appendChild(el('span', { class: 'dot', style: `background:${occ.calendar_color || '#0E8F8B'}` }));
        cell.appendChild(dots);
      }
      grid.appendChild(cell);
    }
    const trailing = rows * 7 - offset - daysInMonth;
    for (let i = 0; i < trailing; i++) grid.appendChild(el('div', { class: 'bs-month-cell blank' }));
    wrap.appendChild(grid);
    section.appendChild(wrap);
  }

  // ------------------------------ Tasks -----------------------------------
  function renderTasksWidget(section, widget, data) {
    const cfg = Object.assign({ mode: 'open', maxItems: 8, assigneeIds: [], showMeta: true }, widget.config || {});
    const statuses = new Map((data.statuses || []).map((s) => [s.id, s]));
    const categories = new Map((data.categories || []).map((c) => [c.id, c]));
    const members = new Map((data.members || []).map((m) => [m.id, m]));
    const mode = ['open', 'today', 'overdue', 'all'].includes(cfg.mode) ? cfg.mode : 'open';
    const maxItems = clampInt(cfg.maxItems, 1, 30, 8);
    const assigneeFilter = new Set(Array.isArray(cfg.assigneeIds) ? cfg.assigneeIds : []);
    const priorities = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
    const today = todayKey();
    const tasks = (data.tasks || []).filter((t) => {
      const statusDone = statuses.get(t.status_id)?.category === 'done';
      const complete = !!t.completed_at || statusDone;
      if (mode !== 'all' && complete) return false;
      if (assigneeFilter.size && !(t.assignees || []).some((id) => assigneeFilter.has(id))) return false;
      if (mode === 'today' || mode === 'overdue') {
        if (!t.due_at) return false;
        const key = t.all_day ? String(t.due_at).slice(0, 10) : localDateKey(t.due_at, tz());
        if (mode === 'overdue' && !(key < today)) return false;
        if (mode === 'today' && !(key <= today)) return false;
      }
      return true;
    });
    tasks.sort((a, b) => {
      const ad = a.due_at ? new Date(a.due_at).getTime() : Number.MAX_SAFE_INTEGER;
      const bd = b.due_at ? new Date(b.due_at).getTime() : Number.MAX_SAFE_INTEGER;
      if (ad !== bd) return ad - bd;
      const pr = (priorities[a.priority] ?? 4) - (priorities[b.priority] ?? 4);
      if (pr !== 0) return pr;
      return (a.sort_order || 0) - (b.sort_order || 0);
    });
    const shown = tasks.slice(0, maxItems);
    addWidgetHead(section, WIDGET_ICONS.tasks + ' Tasks', tasks.length ? String(tasks.length) : '');
    const body = el('div', { class: 'bs-widget-body bs-tasks-list' });
    if (!shown.length) {
      body.appendChild(el('div', { class: 'bs-empty', text: mode === 'overdue' ? 'Nothing overdue — nice.' : 'All clear — no open tasks.' }));
    } else {
      for (const task of shown) {
        const status = statuses.get(task.status_id);
        const cat = task.category_id ? categories.get(task.category_id) : null;
        const statusDone = status?.category === 'done';
        const complete = !!task.completed_at || statusDone;
        const meta = [];
        if (cfg.showMeta) {
          if (status) meta.push(el('span', { class: 'bs-chip' }, [el('span', { class: 'dot', style: `background:${status.color || '#5A6684'}` }), status.name]));
          if (cat) meta.push(el('span', { class: 'bs-chip', text: (cat.icon ? cat.icon + ' ' : '') + cat.name }));
          if (task.due_at) {
            const key = task.all_day ? String(task.due_at).slice(0, 10) : localDateKey(task.due_at, tz());
            let label = fmtDayMonth(task.due_at);
            let cls = '';
            if (!complete && key < today) { label = task.all_day ? key : 'Overdue · ' + fmtTime(task.due_at); cls = 'overdue'; }
            else if (key === today) { label = task.all_day ? 'Today' : 'Today · ' + fmtTime(task.due_at); cls = 'today'; }
            else if (key === localDateKey(new Date(Date.now() + 86_400_000).toISOString(), tz())) label = task.all_day ? 'Tomorrow' : 'Tomorrow · ' + fmtTime(task.due_at);
            meta.push(el('span', { class: 'bs-chip ' + cls, text: label }));
          }
          const people = (task.assignees || []).map((id) => members.get(id)).filter(Boolean).slice(0, 3);
          if (people.length) meta.push(el('span', { class: 'bs-chip', text: people.map((m) => m.emoji || '🙂').join(' ') }));
        }
        const row = el('div', { class: 'bs-task' + (complete ? ' done' : '') }, [
          el('div', { class: 'bs-check', 'aria-hidden': 'true' }),
          el('div', { class: 'bs-task-main' }, [
            el('div', { class: 'bs-task-title bs-autoscroll', 'data-autoscroll': 'multi' }, [el('span', { class: 'bs-scroll-inner', text: task.title || '(untitled)' })]),
            cfg.showMeta && meta.length ? el('div', { class: 'bs-task-meta' }, meta) : null,
          ]),
        ]);
        body.appendChild(row);
      }
    }
    section.appendChild(body);
  }

  // ------------------------------ Lists -----------------------------------
  function renderListWidget(section, widget, data) {
    const cfg = Object.assign({ listIds: [], maxLists: 3, maxItemsPerList: 6 }, widget.config || {});
    const explicit = new Set(Array.isArray(cfg.listIds) ? cfg.listIds : []);
    const maxLists = clampInt(cfg.maxLists, 1, 8, 3);
    const maxItems = clampInt(cfg.maxItemsPerList, 1, 20, 6);
    const itemsByList = new Map();
    for (const item of data.list_items || []) {
      if (item.checked) continue;
      if (!itemsByList.has(item.list_id)) itemsByList.set(item.list_id, []);
      itemsByList.get(item.list_id).push(item);
    }
    let lists = (data.lists || []).filter((l) => (explicit.size === 0 ? (itemsByList.get(l.id) || []).length > 0 : explicit.has(l.id)));
    lists = lists.slice(0, maxLists);
    const total = lists.reduce((n, l) => n + (itemsByList.get(l.id) || []).length, 0);
    addWidgetHead(section, WIDGET_ICONS.list + ' Lists', total ? String(total) : '');
    const wrap = el('div', { class: 'bs-widget-body bs-lists-wrap' });
    if (!lists.length) {
      wrap.appendChild(el('div', { class: 'bs-empty', text: 'No unchecked list items.' }));
    } else {
      for (const list of lists) {
        const items = itemsByList.get(list.id) || [];
        const block = el('div', { class: 'bs-list-block' });
        block.appendChild(el('div', { class: 'bs-list-head' }, [
          el('div', { class: 'bs-list-name' }, [
            el('span', { class: 'bs-list-icon', style: `background:${rgba(list.color || '#0E8F8B', 0.16)}`, text: list.icon || '📝' }),
            el('span', { class: 'bs-list-name-text bs-autoscroll' }, [el('span', { class: 'bs-scroll-inner', text: list.name || 'List' })]),
          ]),
          el('span', { class: 'bs-list-count', text: items.length ? items.length + ' left' : 'All done' }),
        ]));
        for (const item of items.slice(0, maxItems)) {
          block.appendChild(el('div', { class: 'bs-item bs-autoscroll' }, [el('span', { class: 'bs-scroll-inner', text: (item.qty ? item.qty + ' · ' : '') + (item.text || '') })]));
        }
        if (items.length > maxItems) block.appendChild(el('div', { class: 'bs-item bs-autoscroll' }, [el('span', { class: 'bs-scroll-inner', text: '+ ' + (items.length - maxItems) + ' more' })]));
        wrap.appendChild(block);
      }
    }
    section.appendChild(wrap);
  }

  // ------------------------------ Weather ---------------------------------
  function renderWeatherWidget(section, widget, data) {
    addWidgetHead(section, WIDGET_ICONS.weather + ' Weather', '');
    const wrap = el('div', { class: 'bs-widget-body bs-weather' });
    const w = data.weather;
    if (!w) {
      const hint = data.display && data.display.view_member_id
        ? 'Set a location in Settings for this display’s view member to show weather.'
        : 'Pair this display with a member view to show weather.';
      wrap.appendChild(el('div', { class: 'bs-empty', style: 'text-align:center;', text: hint }));
    } else {
      wrap.appendChild(el('div', { class: 'bs-weather-emoji', text: w.emoji || '☀️' }));
      wrap.appendChild(el('div', { class: 'bs-weather-temp', text: `${Math.round(Number(w.temperature_c) || 0)}°` }));
      wrap.appendChild(el('div', { class: 'bs-weather-label', text: w.label || '' }));
      wrap.appendChild(el('div', { class: 'bs-weather-loc', text: w.location || '' }));
    }
    section.appendChild(wrap);
    if (w) state.weatherNodes.push(wrap);
  }

  function fitClockWidgets() {
    for (const node of state.clockNodes || []) {
      const wrap = node.wrap;
      if (!wrap) continue;
      const children = [node.timeEl, node.dateEl].filter((child) => child && child.offsetParent !== null);
      const availableHeight = wrap.clientHeight;
      const availableWidth = wrap.clientWidth;
      if (!children.length || availableHeight <= 0 || availableWidth <= 0) continue;
      const setScale = (scale) => wrap.style.setProperty('--clock-fit', String(Math.round(scale * 100) / 100));
      const fits = () => {
        let total = 0;
        for (const child of children) {
          const cs = getComputedStyle(child);
          const rect = child.getBoundingClientRect();
          if (rect.width > availableWidth + 0.5 || child.scrollWidth > availableWidth + 0.5) return false;
          total += rect.height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
        }
        return total <= availableHeight + 0.5;
      };
      setScale(1);
      if (fits()) continue;
      let lo = 0.35;
      let hi = 1;
      let best = lo;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        setScale(mid);
        if (fits()) {
          best = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      setScale(best);
    }
  }

  function fitWeatherWidgets() {
    for (const wrap of state.weatherNodes || []) {
      const children = Array.from(wrap.children);
      const availableHeight = wrap.clientHeight;
      if (!children.length || availableHeight <= 0) continue;
      const setScale = (scale) => wrap.style.setProperty('--weather-fit', String(Math.round(scale * 100) / 100));
      const fits = () => {
        const style = getComputedStyle(wrap);
        const gap = parseFloat(style.rowGap || style.gap || '0') || 0;
        let total = gap * Math.max(0, children.length - 1);
        for (const child of children) {
          const cs = getComputedStyle(child);
          total += child.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
        }
        return total <= availableHeight + 0.5;
      };
      setScale(1);
      if (fits()) continue;
      let lo = 0.25;
      let hi = 1;
      let best = lo;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        setScale(mid);
        if (fits()) {
          best = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      setScale(best);
    }
  }

  // ------------------------------ Photos ----------------------------------
  function renderPhotosWidget(section, widget, data) {
    const cfg = Object.assign({ sourceId: '', albumId: '', interval: 15, fit: 'cover', shuffle: true }, widget.config || {});
    section.classList.add('bs-widget-photos');
    const album = cfg.sourceId && cfg.albumId ? (data.photo_albums || []).find((a) => a && a.source_id === cfg.sourceId && a.album_id === cfg.albumId) : null;
    const allPhotos = album && Array.isArray(album.photos) ? album.photos.filter((p) => p && p.id && p.url) : [];
    // Reuse the live photo widget across snapshots/rotation ticks so the
    // slideshow isn't rebuilt and the current image isn't reloaded every 30s.
    const cacheKey = JSON.stringify({
      sourceId: cfg.sourceId,
      albumId: cfg.albumId,
      interval: cfg.interval,
      fit: cfg.fit,
      shuffle: cfg.shuffle,
      error: album && album.error,
      photos: allPhotos.map((p) => p.id + '|' + p.url),
    });
    const existing = state.photoWidgets[widget.id];
    if (existing && existing.key === cacheKey) {
      section.appendChild(existing.wrap);
      return;
    }
    if (existing) {
      clearInterval(existing.timer);
      delete state.photoWidgets[widget.id];
    }
    const wrap = el('div', { class: 'bs-photos bs-photos-' + (cfg.fit === 'contain' ? 'contain' : 'cover') });
    const entry = { key: cacheKey, wrap, timer: null };
    state.photoWidgets[widget.id] = entry;
    if (!cfg.sourceId || !cfg.albumId) {
      wrap.appendChild(el('div', { class: 'bs-empty bs-photos-empty', text: 'Choose a photo album in Oppidum → Admin → Displays → Edit board.' }));
      section.appendChild(wrap);
      return;
    }
    if (!album) {
      wrap.appendChild(el('div', { class: 'bs-empty bs-photos-empty', text: 'Loading album…' }));
      section.appendChild(wrap);
      return;
    }
    const albumKey = cfg.sourceId + ':' + cfg.albumId;
    if ((album.error && !allPhotos.length) || !allPhotos.length) {
      wrap.appendChild(el('div', { class: 'bs-empty bs-photos-empty', text: album.error || 'No photos in this album yet.' }));
      section.appendChild(wrap);
      return;
    }
    let photos = allPhotos.slice();
    if (cfg.shuffle) {
      const orderKey = albumKey + '|' + widget.id;
      const ids = allPhotos.map((p) => p.id);
      let order = state.photoOrders[orderKey];
      const valid = Array.isArray(order) && order.length === ids.length && order.every((id) => ids.includes(id));
      if (!valid) {
        order = ids.slice();
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
        }
        state.photoOrders[orderKey] = order;
      }
      const byId = new Map(allPhotos.map((p) => [p.id, p]));
      photos = order.map((id) => byId.get(id)).filter(Boolean);
    }
    const base = state.apiBase || '';
    const layers = [el('img', { class: 'bs-photo', alt: '', draggable: 'false' }), el('img', { class: 'bs-photo', alt: '', draggable: 'false' })];
    wrap.appendChild(el('div', { class: 'bs-photo-layers' }, layers));
    let idx = Math.floor(Number(state.photoPositions[widget.id]) || 0);
    if (idx < 0 || idx >= photos.length) idx = 0;
    state.photoPositions[widget.id] = idx;
    let active = 0;
    function show(layerIdx, photo) {
      const layer = layers[layerIdx];
      layer.src = base + photo.url;
      layer.title = photo.title || album.name || '';
      layer.classList.add('active');
    }
    show(0, photos[idx]);
    if (photos.length > 1) {
      const intervalMs = Math.max(5, clampInt(cfg.interval, 5, 3600, 15)) * 1000;
      entry.timer = setInterval(() => {
        idx = (idx + 1) % photos.length;
        state.photoPositions[widget.id] = idx;
        const next = 1 - active;
        show(next, photos[idx]);
        layers[active].classList.remove('active');
        active = next;
      }, intervalMs);
    }
    section.appendChild(wrap);
  }

  function renderRssWidget(section, widget, data) {
    const cfg = Object.assign({ url: '', title: '', maxItems: 8, showSummary: true, showDate: true, refreshMinutes: 15 }, widget.config || {});
    const url = typeof cfg.url === 'string' ? cfg.url.trim() : '';
    const feed = url ? (data.rss_feeds || []).find((f) => f && f.url === url) : null;
    const heading = String(cfg.title || (feed && feed.title) || 'RSS feed').trim() || 'RSS feed';
    addWidgetHead(section, WIDGET_ICONS.rss + ' ' + heading, feed && Array.isArray(feed.items) && feed.items.length ? String(feed.items.length) : '');
    const body = el('div', { class: 'bs-widget-body bs-rss' });
    if (!url) {
      body.appendChild(el('div', { class: 'bs-empty', text: 'Add a feed URL in Oppidum → Admin → Displays → Edit board.' }));
      section.appendChild(body);
      return;
    }
    if (!feed) {
      body.appendChild(el('div', { class: 'bs-empty', text: 'Loading feed…' }));
      section.appendChild(body);
      return;
    }
    const maxItems = clampInt(cfg.maxItems, 1, 20, 8);
    const items = Array.isArray(feed.items) ? feed.items.slice(0, maxItems) : [];
    if (!items.length) {
      body.appendChild(el('div', { class: 'bs-empty', text: feed.error || 'No items in this feed yet.' }));
      section.appendChild(body);
      return;
    }
    for (const item of items) {
      const children = [];
      if (cfg.showDate && item.published_at) {
        const key = localDateKey(item.published_at, tz());
        const label = key === todayKey() ? 'Today · ' + fmtTime(item.published_at) : fmtDayMonth(item.published_at);
        if (label) children.push(el('div', { class: 'bs-rss-meta', text: label }));
      }
      children.push(el('div', { class: 'bs-rss-title bs-autoscroll', 'data-autoscroll': 'multi' }, [el('span', { class: 'bs-scroll-inner', text: item.title || '(untitled)' })]));
      if (cfg.showSummary && item.summary) children.push(el('div', { class: 'bs-rss-summary bs-autoscroll', 'data-autoscroll': 'multi' }, [el('span', { class: 'bs-scroll-inner', text: item.summary })]));
      body.appendChild(el('div', { class: 'bs-rss-item' }, children));
    }
    section.appendChild(body);
  }

  // ------------------------------ Auto-scroll -----------------------------
  function setupAutoScroll() {
    if (Array.isArray(state.scrollAnims)) {
      for (const anim of state.scrollAnims) {
        try { anim.cancel(); } catch { /* ignore */ }
      }
    }
    state.scrollAnims = [];
    const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const disabled = !state.board || state.board.scrollText === false || reduceMotion;
    const grid = $('board-grid');
    if (grid) grid.classList.toggle('no-autoscroll', disabled);
    const nodes = Array.from(document.querySelectorAll('.bs-autoscroll'));
    if (disabled) {
      for (const container of nodes) {
        container.classList.remove('is-scrolling', 'bs-scroll-mode');
        container.style.removeProperty('--scroll-distance');
      }
      return;
    }
    const pending = [];
    let maxDistance = 0;
    for (const container of nodes) {
      const inner = container.querySelector(':scope > .bs-scroll-inner');
      if (!inner) continue;
      container.classList.remove('is-scrolling', 'bs-scroll-mode');
      container.style.removeProperty('--scroll-distance');
      const multi = container.getAttribute('data-autoscroll') === 'multi';
      if (multi) {
        const clipped = inner.getBoundingClientRect().height > container.clientHeight + 1;
        if (!clipped) continue;
        container.classList.add('bs-scroll-mode');
      }
      const distance = Math.ceil(inner.getBoundingClientRect().width - container.clientWidth);
      if (distance < 2) continue;
      container.classList.add('is-scrolling');
      container.style.setProperty('--scroll-distance', `-${distance}px`);
      pending.push({ inner, distance });
      if (distance > maxDistance) maxDistance = distance;
    }
    if (!pending.length || typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return;
    // One shared pace and cycle for every scrolling entry on this board: all
    // start together, travel at the same px/s, hold their full text when they
    // arrive, then reset together and repeat after a short pause.
    const speed = 60;
    const startDelayMs = 1200;
    const endHoldMs = 3200;
    const maxScrollMs = (maxDistance / speed) * 1000;
    const cycleMs = startDelayMs + maxScrollMs + endHoldMs;
    const startOffset = startDelayMs / cycleMs;
    // Keep every item on its full text for the whole end hold, then jump back
    // together at the very end of the cycle.
    const jumpOffset = 1 - Math.min(0.0005, 0.5 / cycleMs);
    const timeline = document.timeline;
    const sharedStart = timeline && typeof timeline.currentTime === 'number' ? timeline.currentTime : null;
    for (const { inner, distance } of pending) {
      const scrollMs = (distance / speed) * 1000;
      const endOffset = (startDelayMs + scrollMs) / cycleMs;
      const endX = `translateX(${-distance}px)`;
      const frames = [
        { offset: 0, transform: 'translateX(0)' },
        { offset: startOffset, transform: 'translateX(0)' },
        { offset: endOffset, transform: endX },
        { offset: Math.max(endOffset + 1e-6, jumpOffset), transform: endX },
        { offset: 1, transform: 'translateX(0)' },
      ];
      const anim = inner.animate(frames, { duration: cycleMs, iterations: Infinity, easing: 'linear' });
      if (sharedStart !== null) {
        try { anim.startTime = sharedStart; } catch { /* keep default start */ }
      }
      state.scrollAnims.push(anim);
    }
  }

  // ------------------------------ Board -----------------------------------
  function renderBoard() {
    const grid = $('board-grid');
    const data = state.snapshot;
    if (!grid || !data) return;
    state.clockNodes = [];
    state.weatherNodes = [];
    clear(grid);
    const board = state.board || data.board || { widgets: [] };
    const orientation = data.display && data.display.orientation === 'portrait' ? 'portrait' : 'landscape';
    grid.classList.toggle('portrait', orientation === 'portrait');
    grid.classList.toggle('landscape', orientation === 'landscape');
    const widgets = Array.isArray(board.widgets) ? board.widgets : [];
    if (!widgets.length) {
      grid.appendChild(el('div', { class: 'bs-board-empty', text: 'No widgets yet — add some in Oppidum under Admin → Displays.' }));
    }
    for (const widget of widgets) {
      const section = makeWidgetShell(widget);
      switch (widget.type) {
        case 'clock': renderClockWidget(section, widget, false); break;
        case 'agenda': renderAgendaWidget(section, widget, data); break;
        case 'month': renderMonthWidget(section, widget, data); break;
        case 'tasks': renderTasksWidget(section, widget, data); break;
        case 'list': renderListWidget(section, widget, data); break;
        case 'weather': renderWeatherWidget(section, widget, data); break;
        case 'photos': renderPhotosWidget(section, widget, data); break;
        case 'rss': renderRssWidget(section, widget, data); break;
        default: break;
      }
      grid.appendChild(section);
    }
    // Drop slideshow timers for photo widgets no longer on this board.
    const activePhotoIds = new Set(widgets.filter((w) => w && w.type === 'photos').map((w) => w.id));
    for (const [id, entry] of Object.entries(state.photoWidgets)) {
      if (activePhotoIds.has(id)) continue;
      if (entry && entry.timer) clearInterval(entry.timer);
      delete state.photoWidgets[id];
    }
    updateClocks();
    fitClockWidgets();
    fitWeatherWidgets();
    setupAutoScroll();
  }

  function rotationIntervalMs() {
    return Math.max(1, Number(state.rotation && state.rotation.interval_seconds) || 60) * 1000;
  }
  function rotationIndexAt(nowMs) {
    const len = state.rotation && Array.isArray(state.rotation.boards) ? state.rotation.boards.length : 0;
    return len ? Math.floor(nowMs / rotationIntervalMs()) % len : 0;
  }
  function applyActiveBoard(board) {
    state.board = board || null;
    applyHeader(state.board);
    applyTheme(state.board);
    renderBoard();
  }
  function updateHeadNote() {
    if (state.preview) {
      $('head-note').textContent = 'Preview — not saved yet';
    } else if (state.rotation && state.rotation.boards.length > 1) {
      $('head-note').textContent = (state.board && state.board.name) || '';
    } else {
      $('head-note').textContent = '';
    }
  }
  function syncRotationBoard(force) {
    if (!state.rotation || !Array.isArray(state.rotation.boards) || state.rotation.boards.length < 2) return;
    const idx = rotationIndexAt(Date.now());
    if (!force && idx === state.rotationIndex) return;
    state.rotationIndex = idx;
    applyActiveBoard(state.rotation.boards[idx]);
    updateHeadNote();
  }

  function applySnapshot(snapshot, isPreview) {
    if (!snapshot || typeof snapshot !== 'object') return;
    state.snapshot = snapshot;
    state.preview = !!isPreview;
    state.lastOk = new Date();
    const rotation = !isPreview && snapshot.rotation && snapshot.rotation.enabled && Array.isArray(snapshot.rotation.boards) && snapshot.rotation.boards.length > 1 ? snapshot.rotation : null;
    state.rotation = rotation;
    state.rotationIndex = -1;
    if (rotation) {
      const idx = rotationIndexAt(Date.now());
      state.rotationIndex = idx;
      state.board = rotation.boards[idx];
    } else {
      state.board = snapshot.board || null;
    }
    $('household').textContent = (snapshot.household && snapshot.household.name) || 'Oppidum';
    $('view-note').textContent = snapshot.display && snapshot.display.view_member_name ? 'Viewing as ' + snapshot.display.view_member_name : 'Household view';
    $('updated').textContent = state.preview ? 'Preview' : 'Updated ' + fmtTime(state.lastOk.toISOString());
    document.title = ((snapshot.household && snapshot.household.name) || 'Oppidum') + ' · Big Screen';
    applyHeader(state.board);
    applyTheme(state.board);
    updateHeadNote();
    renderBoard();
  }

  function setStatus(text, dotCls) {
    const status = $('status');
    if (status) status.textContent = text;
    const dot = $('sync-dot');
    if (dot) dot.className = 'bs-dot' + (dotCls ? ' ' + dotCls : '');
  }

  function snapshotUrl() {
    const now = Date.now();
    const from = new Date(now - 33 * 86_400_000).toISOString();
    const to = new Date(now + 34 * 86_400_000).toISOString();
    return state.apiBase + '/api/display/snapshot?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
  }

  async function fetchSnapshot() {
    if (!state.token || state.loading || state.preview) return;
    state.loading = true;
    try {
      const res = await fetch(snapshotUrl(), {
        headers: { Authorization: 'Bearer ' + state.token, Accept: 'application/json' },
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) {
        setStatus('Display disconnected', 'err');
        postToParent({ type: 'oppidum-display-auth-error' });
        state.token = null;
        return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      applySnapshot(data, false);
      setStatus('Connected', '');
    } catch {
      setStatus(state.snapshot ? 'Reconnecting…' : 'Offline — retrying…', 'warn');
    } finally {
      state.loading = false;
    }
  }

  function stopLive() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    state.token = null;
  }

  function startLive(token, apiBase) {
    state.preview = false;
    state.token = token;
    state.apiBase = apiBase || '';
    if (state.timer) clearInterval(state.timer);
    setStatus('Connecting…', 'warn');
    void fetchSnapshot();
    state.timer = setInterval(() => void fetchSnapshot(), 30000);
  }

  if (!state.clockTimer) {
    state.clockTimer = setInterval(() => {
      updateClocks();
      syncRotationBoard(false);
      refreshDaylight();
    }, 1000);
  }

  // Web fonts can finish loading after the first render, changing text widths;
  // re-fit and re-measure scrolling once they are ready.
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
    document.fonts.ready.then(() => {
      if (!state.snapshot) return;
      fitClockWidgets();
      fitWeatherWidgets();
      setupAutoScroll();
    }).catch(() => {});
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'oppidum-display-init' && typeof msg.token === 'string') {
      startLive(msg.token, typeof msg.api_base === 'string' ? msg.api_base : '');
    } else if (msg.type === 'oppidum-display-preview' && msg.snapshot) {
      stopLive();
      setStatus('Preview', '');
      applySnapshot(msg.snapshot, true);
    }
  });

  function announceReady() { postToParent({ type: 'oppidum-display-ready' }); }
  announceReady();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announceReady);
})();
