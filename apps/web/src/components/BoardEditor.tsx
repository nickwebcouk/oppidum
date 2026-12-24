import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Copy, Plus, Save, Trash2, Upload } from 'lucide-react';
import {
  BOARD_COLOR_TOKENS,
  BOARD_FONT_SCALE_DEFAULT,
  BOARD_FONT_SCALE_MAX,
  BOARD_FONT_SCALE_MIN,
  BOARD_FONT_SCALE_STEP,
  BOARD_LAYOUT_PRESETS,
  BOARD_ORIENTATIONS,
  BOARD_ROTATION_DEFAULT_SECONDS,
  BOARD_ROTATION_MAX_SECONDS,
  BOARD_ROTATION_MIN_SECONDS,
  BOARD_THEME_PRESETS,
  BOARD_WIDGET_DEFS,
  boardOrientationDims,
  createBoardFromPreset,
  findBoardWidgetPlacement,
  getBoardWidgetDef,
  isBoardHexColor,
  newId,
  normalizeBoardConfig,
  rotateBoardWidgets,
  type BoardConfig,
  type BoardOrientation,
  type BoardWidget,
  type BoardWidgetDef,
  type DisplayRotation,
} from '@oppidum/shared';
import { adminApi, apiError, copyText } from '../app/adminClient';
import { useApp } from '../app/context';
import { DemoDisabledNote } from './DemoBanner';
import { toast } from '../app/toast';

function overlaps(a: BoardWidget, b: BoardWidget): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function canPlace(widgets: BoardWidget[], candidate: BoardWidget, cols: number, rows: number, ignoreId?: string): boolean {
  if (candidate.x < 0 || candidate.y < 0 || candidate.x + candidate.w > cols || candidate.y + candidate.h > rows) return false;
  return !widgets.some((w) => w.id !== ignoreId && overlaps(w, candidate));
}

interface SavedBoardEntry {
  id: string;
  name: string;
  config: BoardConfig;
}

type ThemeTarget = 'day' | 'night';

function asBoardOrientation(value: unknown): BoardOrientation {
  return value === 'portrait' ? 'portrait' : 'landscape';
}

function clampNightOffset(value: string | number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(180, Math.max(0, Math.round(n)));
}

function MultiPick({
  label,
  hint,
  options,
  selected,
  onChange,
}: {
  label: string;
  hint?: string;
  options: Array<{ id: string; label: string }>;
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const toggle = (id: string) => {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  };
  return (
    <div className="field">
      <span className="label">{label}</span>
      {hint ? <p className="help" style={{ marginTop: 0, marginBottom: 4 }}>{hint}</p> : null}
      {options.length === 0 ? (
        <p className="help">No options available in this household yet.</p>
      ) : (
        <div className="board-check-list">
          {options.map((o) => (
            <label key={o.id} className="check-row">
              <input type="checkbox" checked={selected.includes(o.id)} onChange={() => toggle(o.id)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      )}
      {selected.length > 0 ? (
        <button type="button" className="link-btn" style={{ alignSelf: 'flex-start', fontSize: '0.78rem' }} onClick={() => onChange([])}>
          Clear selection (use all)
        </button>
      ) : null}
    </div>
  );
}

export function BoardEditor({
  display,
  onClose,
  onSaved,
}: {
  display: any;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
}) {
  const { bootstrap } = useApp();
  const demo = !!bootstrap?.demo?.enabled;
  const previewEntry = '/display/app/index.html';
  const [library, setLibrary] = useState<SavedBoardEntry[]>([]);
  const [displayOrientation, setDisplayOrientation] = useState<BoardOrientation>('landscape');
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [rotation, setRotation] = useState<DisplayRotation>({
    enabled: false,
    interval_seconds: BOARD_ROTATION_DEFAULT_SECONDS,
    board_ids: [],
  });
  const [themeTarget, setThemeTarget] = useState<ThemeTarget>('day');
  const [confirmDeleteBoard, setConfirmDeleteBoard] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [saving, setSaving] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [meta, setMeta] = useState<any>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [photoSources, setPhotoSources] = useState<any[]>([]);
  const [photoAlbums, setPhotoAlbums] = useState<Record<string, { loading: boolean; albums: any[]; error?: string }>>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const previewFrameRef = useRef<HTMLIFrameElement>(null);
  const previewStageRef = useRef<HTMLDivElement>(null);
  const previewSnapshotRef = useRef<any>(null);
  const selectedBoard = library.find((b) => b.id === selectedBoardId) || library[0] || null;
  const board = selectedBoard?.config || null;
  const gridDims = boardOrientationDims(displayOrientation);
  const gridOrientation: BoardOrientation = displayOrientation;
  const setBoard = useCallback(
    (valueOrUpdater: BoardConfig | ((prev: BoardConfig | null) => BoardConfig | null)) => {
      setLibrary((prev) => {
        const targetId = selectedBoardId || prev[0]?.id;
        if (!targetId) return prev;
        return prev.map((b) => {
          if (b.id !== targetId) return b;
          const next = typeof valueOrUpdater === 'function' ? valueOrUpdater(b.config) : valueOrUpdater;
          if (!next) return b;
          const name = (next.name || b.name || 'Board').slice(0, 60);
          return { ...b, name, config: next };
        });
      });
    },
    [selectedBoardId],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await adminApi(`/api/admin/displays/${display.id}/board`);
      if (cancelled) return;
      if (!res.ok) {
        setLoadError(apiError(res.data, 'Could not load this board.'));
        return;
      }
      try {
        const rawBoards: any[] = Array.isArray(res.data.boards) ? res.data.boards : [];
        const apiOrientation = asBoardOrientation(res.data.orientation ?? rawBoards[0]?.config?.orientation);
        let entries: SavedBoardEntry[];
        if (rawBoards.length) {
          entries = rawBoards.map((b, index) => {
            const config = normalizeBoardConfig(b.config, apiOrientation);
            const name = (typeof b.name === 'string' && b.name.trim()) || config.name || `Board ${index + 1}`;
            return { id: String(b.id || newId()), name, config: normalizeBoardConfig({ ...config, name }, apiOrientation) };
          });
        } else {
          const config = normalizeBoardConfig(res.data.board, apiOrientation);
          const name = config.name || 'Family board';
          entries = [{ id: newId(), name, config: normalizeBoardConfig({ ...config, name }, apiOrientation) }];
        }
        const validIds = entries.map((e) => e.id);
        const rotRaw: any = res.data.rotation || {};
        const rawIds = Array.isArray(rotRaw.board_ids) ? rotRaw.board_ids.filter((id: any) => validIds.includes(id)) : validIds;
        const rawInterval = Number(rotRaw.interval_seconds);
        const rotationState: DisplayRotation = {
          enabled: rotRaw.enabled === true,
          interval_seconds: Number.isFinite(rawInterval)
            ? Math.min(BOARD_ROTATION_MAX_SECONDS, Math.max(BOARD_ROTATION_MIN_SECONDS, Math.round(rawInterval)))
            : BOARD_ROTATION_DEFAULT_SECONDS,
          board_ids: [...new Set<string>(rawIds)],
        };
        setLibrary(entries);
        setDisplayOrientation(apiOrientation);
        setSelectedBoardId(entries[0]!.id);
        setRotation(rotationState);
        if (cancelled) return;
        // Load household options (calendars/lists/members) for widget settings.
        const preview = await adminApi(`/api/admin/displays/${display.id}/preview`, { method: 'POST', body: { board: entries[0]!.config, orientation: apiOrientation } });
        if (!cancelled && preview.ok) setMeta(preview.data.snapshot);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Could not read this board config.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [display.id]);

  const selected = board && selectedId ? board.widgets.find((w) => w.id === selectedId) || null : null;
  const selectedDef = selected ? getBoardWidgetDef(selected.type) : null;
  const selectedPhotoSourceId = selected?.type === 'photos' ? String(selected.config.sourceId || '') : '';

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await adminApi('/api/admin/photo-sources');
      if (!cancelled && res.ok) setPhotoSources(res.data.sources || []);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedPhotoSourceId) return;
    let cancelled = false;
    setPhotoAlbums((prev) => ({ ...prev, [selectedPhotoSourceId]: { loading: true, albums: prev[selectedPhotoSourceId]?.albums || [] } }));
    (async () => {
      const res = await adminApi(`/api/admin/photo-sources/${encodeURIComponent(selectedPhotoSourceId)}/albums`);
      if (cancelled) return;
      if (res.ok) {
        setPhotoAlbums((prev) => ({ ...prev, [selectedPhotoSourceId]: { loading: false, albums: res.data.albums || [] } }));
      } else {
        setPhotoAlbums((prev) => ({
          ...prev,
          [selectedPhotoSourceId]: { loading: false, albums: [], error: apiError(res.data, 'Could not load albums from this photo source.') },
        }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedPhotoSourceId]);

  useLayoutEffect(() => {
    if (mode !== 'preview') return;
    const stage = previewStageRef.current;
    if (!stage) return;
    const logicalWidth = gridOrientation === 'portrait' ? 1080 : 1920;
    const updateScale = () => {
      const width = stage.clientWidth || 1;
      stage.style.setProperty('--preview-scale', String(width / logicalWidth));
    };
    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [mode, gridOrientation]);

  function postPreview() {
    const frame = previewFrameRef.current;
    if (frame?.contentWindow && previewSnapshotRef.current) {
      frame.contentWindow.postMessage({ type: 'oppidum-display-preview', snapshot: previewSnapshotRef.current }, '*');
    }
  }

  useEffect(() => {
    const handler = (ev: MessageEvent) => {
      if (ev.source !== previewFrameRef.current?.contentWindow) return;
      const data = ev.data;
      if (data && typeof data === 'object' && data.type === 'oppidum-display-ready') postPreview();
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  useEffect(() => {
    if (mode !== 'preview' || !board) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const res = await adminApi(`/api/admin/displays/${display.id}/preview`, { method: 'POST', body: { board, orientation: displayOrientation } });
      if (cancelled) return;
      if (!res.ok) {
        setPreviewError(apiError(res.data, 'Could not build the live preview.'));
        return;
      }
      setPreviewError(null);
      previewSnapshotRef.current = res.data.snapshot;
      setMeta(res.data.snapshot);
      postPreview();
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mode, board, display.id, displayOrientation]);

  const updateWidget = useCallback(
    (id: string, patch: Partial<BoardWidget>) => {
      setBoard((prev) => (prev ? { ...prev, widgets: prev.widgets.map((w) => (w.id === id ? { ...w, ...patch } : w)) } : prev));
    },
    [setBoard],
  );

  const updateConfig = useCallback(
    (id: string, patch: Record<string, any>) => {
      setBoard((prev) =>
        prev
          ? {
              ...prev,
              widgets: prev.widgets.map((w) => (w.id === id ? { ...w, config: { ...w.config, ...patch } } : w)),
            }
          : prev,
      );
    },
    [setBoard],
  );

  const updateThemeColor = (token: keyof BoardConfig['theme']['colors'], value: string) => {
    if (!isBoardHexColor(value)) return;
    setBoard((prev) => {
      if (!prev) return prev;
      if (themeTarget === 'night') {
        return {
          ...prev,
          theme: { ...prev.theme, night: { ...prev.theme.night, preset: 'custom', colors: { ...prev.theme.night.colors, [token]: value } } },
        };
      }
      return {
        ...prev,
        theme: { ...prev.theme, preset: 'custom', colors: { ...prev.theme.colors, [token]: value } },
      };
    });
  };

  const applyThemePreset = (presetId: string) => {
    const preset = BOARD_THEME_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setBoard((prev) => {
      if (!prev) return prev;
      if (themeTarget === 'night') {
        return {
          ...prev,
          theme: { ...prev.theme, night: { ...prev.theme.night, preset: preset.id, colors: { ...preset.colors } } },
        };
      }
      return { ...prev, theme: { ...prev.theme, preset: preset.id, colors: { ...preset.colors } } };
    });
  };

  const updateNight = (patch: Partial<BoardConfig['theme']['night']>) => {
    setBoard((prev) => (prev ? { ...prev, theme: { ...prev.theme, night: { ...prev.theme.night, ...patch } } } : prev));
  };

  const applyLayoutPreset = (presetId: string) => {
    if (!presetId || !board) return;
    const preset = createBoardFromPreset(presetId, undefined, displayOrientation);
    setBoard((prev) => (prev ? { ...prev, widgets: preset.widgets } : prev));
    setSelectedId(null);
  };

  const changeOrientation = (orientation: BoardOrientation) => {
    if (orientation === displayOrientation) return;
    try {
      const nextLibrary = library.map((entry) => {
        try {
          const widgets = rotateBoardWidgets(entry.config.widgets, displayOrientation, orientation);
          const config = normalizeBoardConfig({ ...entry.config, widgets }, orientation);
          const name = (config.name || entry.name || 'Board').slice(0, 60);
          return { ...entry, name, config: normalizeBoardConfig({ ...config, name }, orientation) };
        } catch (err) {
          const boardName = entry.name || entry.config.name || 'Board';
          throw new Error(`${boardName}: ${err instanceof Error ? err.message : 'could not be rearranged.'}`);
        }
      });
      setLibrary(nextLibrary);
      setDisplayOrientation(orientation);
      setSelectedId(null);
      toast(`Switched this display to ${orientation === 'portrait' ? 'portrait' : 'landscape'} — widgets on every board were rotated and auto-fitted. Save to apply.`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'That orientation could not be applied to the current layout.', 'error');
    }
  };

  const addWidget = (def: BoardWidgetDef) => {
    if (!board) return;
    const placement = findBoardWidgetPlacement(board.widgets, def, displayOrientation);
    if (!placement) {
      toast(`No room for a ${def.name} widget — even its minimum ${def.minW}×${def.minH} doesn’t fit. Move or remove something first.`, 'error');
      return;
    }
    const widget: BoardWidget = {
      id: newId(),
      type: def.type,
      x: placement.x,
      y: placement.y,
      w: placement.w,
      h: placement.h,
      config: JSON.parse(JSON.stringify(def.defaultConfig || {})),
    };
    setBoard((prev) => (prev ? { ...prev, widgets: [...prev.widgets, widget] } : prev));
    setSelectedId(widget.id);
    if (placement.resized) {
      toast(`${def.name} added at ${placement.w}×${placement.h} (recommended ${def.defaultW}×${def.defaultH}) to fit the free space.`, 'info');
    }
  };

  const removeWidget = (id: string) => {
    setBoard((prev) => (prev ? { ...prev, widgets: prev.widgets.filter((w) => w.id !== id) } : prev));
    setSelectedId(null);
  };

  const startDrag = (e: React.PointerEvent, widget: BoardWidget, dragMode: 'move' | 'resize') => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedId(widget.id);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dragDims = boardOrientationDims(displayOrientation);
    const cellW = rect.width / dragDims.cols;
    const cellH = rect.height / dragDims.rows;
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...widget };
    const def = getBoardWidgetDef(widget.type);
    setDragId(widget.id);
    const onMove = (ev: PointerEvent) => {
      const dx = Math.round((ev.clientX - startX) / cellW);
      const dy = Math.round((ev.clientY - startY) / cellH);
      setBoard((prev) => {
        if (!prev) return prev;
        const dims = dragDims;
        let nx = orig.x, ny = orig.y, nw = orig.w, nh = orig.h;
        if (dragMode === 'move') {
          nx = Math.min(Math.max(orig.x + dx, 0), dims.cols - orig.w);
          ny = Math.min(Math.max(orig.y + dy, 0), dims.rows - orig.h);
        } else {
          nw = Math.min(Math.max(orig.w + dx, def?.minW || 1), dims.cols - orig.x);
          nh = Math.min(Math.max(orig.h + dy, def?.minH || 1), dims.rows - orig.y);
        }
        if (nx === orig.x && ny === orig.y && nw === orig.w && nh === orig.h) return prev;
        const candidate = { ...orig, x: nx, y: ny, w: nw, h: nh };
        if (!canPlace(prev.widgets, candidate, dims.cols, dims.rows, orig.id)) return prev;
        return { ...prev, widgets: prev.widgets.map((w) => (w.id === orig.id ? candidate : w)) };
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDragId(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const nudgeWidget = (widget: BoardWidget, dx: number, dy: number, resize: boolean) => {
    if (!board) return;
    const def = getBoardWidgetDef(widget.type);
    const dims = boardOrientationDims(displayOrientation);
    let candidate: BoardWidget;
    if (resize) {
      candidate = {
        ...widget,
        w: Math.min(Math.max(widget.w + dx, def?.minW || 1), dims.cols - widget.x),
        h: Math.min(Math.max(widget.h + dy, def?.minH || 1), dims.rows - widget.y),
      };
    } else {
      candidate = {
        ...widget,
        x: Math.min(Math.max(widget.x + dx, 0), dims.cols - widget.w),
        y: Math.min(Math.max(widget.y + dy, 0), dims.rows - widget.h),
      };
    }
    if (!canPlace(board.widgets, candidate, dims.cols, dims.rows, widget.id)) return;
    updateWidget(widget.id, candidate);
  };

  const uniqueBoardName = (base: string, entries: SavedBoardEntry[]): string => {
    const clean = base.trim().slice(0, 60) || 'Board';
    if (!entries.some((e) => (e.config.name || e.name).toLowerCase() === clean.toLowerCase())) return clean;
    let n = 2;
    while (true) {
      const candidate = `${clean.slice(0, 55).trim()} ${n}`;
      if (!entries.some((e) => (e.config.name || e.name).toLowerCase() === candidate.toLowerCase())) return candidate;
      n++;
    }
  };

  const duplicateBoard = () => {
    if (!board || !selectedBoard) return;
    const id = newId();
    const baseName = `${board.name || selectedBoard.name || 'Board'} copy`;
    const name = uniqueBoardName(baseName, library);
    const copy = normalizeBoardConfig({ ...board, name }, displayOrientation);
    const entry: SavedBoardEntry = { id, name, config: copy };
    setLibrary((prev) => [...prev, entry]);
    setSelectedBoardId(id);
    setSelectedId(null);
    setConfirmDeleteBoard(null);
    toast(`Created “${name}” — edit it, then save`, 'success');
  };

  const removeBoard = (id: string) => {
    if (library.length <= 1) return;
    const next = library.filter((b) => b.id !== id);
    const nextSelectedId = selectedBoardId === id ? next[0]!.id : selectedBoardId;
    setLibrary(next);
    setSelectedBoardId(nextSelectedId);
    setSelectedId(null);
    setConfirmDeleteBoard(null);
    setRotation((prev) => ({ ...prev, board_ids: prev.board_ids.filter((x) => x !== id) }));
  };

  const toggleRotationBoard = (id: string) => {
    setRotation((prev) => {
      const set = new Set(prev.board_ids);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      return { ...prev, board_ids: library.map((b) => b.id).filter((bid) => set.has(bid)) };
    });
  };

  const setRotationEnabled = (enabled: boolean) => {
    setRotation((prev) => ({
      ...prev,
      enabled,
      board_ids: enabled && prev.board_ids.length === 0 ? library.map((b) => b.id) : prev.board_ids,
    }));
  };

  const setRotationInterval = (value: string) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    setRotation((prev) => ({ ...prev, interval_seconds: Math.min(BOARD_ROTATION_MAX_SECONDS, Math.max(BOARD_ROTATION_MIN_SECONDS, Math.round(n))) }));
  };

  const save = async () => {
    if (!library.length) return;
    setSaving(true);
    const res = await adminApi(`/api/admin/displays/${display.id}/boards`, {
      method: 'PUT',
      body: {
        orientation: displayOrientation,
        boards: library.map((b, index) => ({
          id: b.id,
          name: (b.config.name || b.name || `Board ${index + 1}`).trim().slice(0, 60),
          config: b.config,
        })),
        rotation,
      },
    });
    setSaving(false);
    if (!res.ok) {
      toast(apiError(res.data, 'Could not save the boards.'), 'error');
      return;
    }
    const savedOrientation = asBoardOrientation(res.data.orientation ?? displayOrientation);
    const rawBoards: any[] = Array.isArray(res.data.boards) ? res.data.boards : [];
    const entries: SavedBoardEntry[] = rawBoards.map((b, index) => {
      const cfg = normalizeBoardConfig(b.config, savedOrientation);
      const name = (typeof b.name === 'string' && b.name.trim()) || cfg.name || `Board ${index + 1}`;
      return { id: String(b.id), name, config: normalizeBoardConfig({ ...cfg, name }, savedOrientation) };
    });
    if (entries.length) {
      setLibrary(entries);
      setDisplayOrientation(savedOrientation);
      setSelectedBoardId((prev) => (prev && entries.some((e) => e.id === prev) ? prev : entries[0]!.id));
    }
    if (res.data.rotation) setRotation(res.data.rotation);
    setConfirmDeleteBoard(null);
    toast('Boards saved — the display picks them up on its next refresh', 'success');
    await onSaved?.();
  };

  const copyConfig = async () => {
    if (!board) return;
    await copyText(JSON.stringify(board, null, 2));
  };

  const applyImport = () => {
    try {
      const parsed = JSON.parse(importText);
      const normalized = normalizeBoardConfig(parsed, displayOrientation);
      if (demo && normalized.widgets.some((w) => w.type === 'rss')) {
        setImportError('RSS feed widgets are disabled in the demo.');
        return;
      }
      const id = newId();
      const baseName = normalized.name || 'Imported board';
      const name = uniqueBoardName(baseName, library);
      const config = normalizeBoardConfig({ ...normalized, name }, displayOrientation);
      setLibrary((prev) => [...prev, { id, name, config }]);
      setSelectedBoardId(id);
      setSelectedId(null);
      setConfirmDeleteBoard(null);
      setImportOpen(false);
      setImportError(null);
      setImportText('');
      toast(`Imported “${name}” as a new board — Save boards to keep it`, 'success');
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Paste a valid board config JSON.');
    }
  };

  const calendarOptions = ((meta?.calendars || []) as any[]).map((c) => ({ id: c.id, label: c.name }));
  const listOptions = ((meta?.lists || []) as any[]).map((l) => ({ id: l.id, label: `${l.icon || '📝'} ${l.name}` }));
  const memberOptions = ((meta?.members || []) as any[]).filter((m) => !m.deleted_at && m.active).map((m) => ({ id: m.id, label: `${m.emoji || '🙂'} ${m.name}` }));

  return (
    <div className="board-editor-overlay" role="dialog" aria-modal="true" aria-label={`Edit board for ${display.name}`}>
      <div className="board-editor-header">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          <ArrowLeft size={15} /> Displays
        </button>
        <div style={{ minWidth: 0 }}>
          <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem' }}>Edit boards — {display.name}</strong>
          <div className="help" style={{ margin: 0 }}>
            {display.view_member_name ? `Viewing as ${display.view_member_name}` : 'Household view'} · {gridOrientation === 'portrait' ? 'Portrait' : 'Landscape'} · {gridDims.cols} × {gridDims.rows} grid
            {library.length > 1 ? ` · ${library.length} boards` : ''}
          </div>
        </div>
        <div className="toolbar-spacer" />
        <div className="chips">
          <button type="button" className={`btn btn-sm ${mode === 'edit' ? 'btn-secondary' : 'btn-ghost'}`} onClick={() => setMode('edit')}>
            Edit layout
          </button>
          <button type="button" className={`btn btn-sm ${mode === 'preview' ? 'btn-secondary' : 'btn-ghost'}`} onClick={() => setMode('preview')}>
            Live preview
          </button>
        </div>
        <div className="chips">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyConfig()} disabled={!board}>
            <Copy size={14} /> Copy config
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setImportError(null); setImportOpen(true); }} disabled={!board}>
            <Upload size={14} /> Import JSON
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={!board || saving}>
            <Save size={14} /> {saving ? 'Saving…' : library.length > 1 ? 'Save boards' : 'Save board'}
          </button>
        </div>
      </div>

      {demo ? (
        <div style={{ padding: '0 16px' }}>
          <DemoDisabledNote>
            Demo mode: rearrange widgets, change text sizes, themes, rotation and the demo album freely. RSS feed widgets are disabled; changes reset when the demo resets.
          </DemoDisabledNote>
        </div>
      ) : null}

      {loadError ? (
        <div className="centered-page">
          <div className="panel stack">
            <strong>Could not open the board editor</strong>
            <p className="help">{loadError}</p>
            <button type="button" className="btn btn-primary" onClick={onClose}>Back to Displays</button>
          </div>
        </div>
      ) : !board ? (
        <div className="centered-page"><p className="muted">Loading board…</p></div>
      ) : mode === 'preview' ? (
        <div className="board-preview-wrap">
          <div ref={previewStageRef} className={`board-preview-stage${gridOrientation === 'portrait' ? ' portrait' : ''}`}>
            <iframe
              ref={previewFrameRef}
              key={previewEntry}
              className="board-preview-frame"
              src={previewEntry}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              title="Board live preview"
              onLoad={() => {
                setTimeout(postPreview, 120);
              }}
            />
          </div>
          {previewError ? <p className="auth-error">{previewError}</p> : null}
          <p className="help" style={{ textAlign: 'center', maxWidth: 700 }}>
            This preview uses real household data with this display’s visibility. Unsaved edits are only previewed here — switch back to Edit layout and press Save board to publish them.
          </p>
        </div>
      ) : (
        <div className="board-editor-body">
          <aside className="board-editor-side board-editor-left">
            <section className="panel-soft stack-sm">
              <strong className="small">Boards</strong>
              <div className="board-library-list">
                {library.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`board-library-item${entry.id === selectedBoardId ? ' active' : ''}`}
                    onClick={() => {
                      setSelectedBoardId(entry.id);
                      setSelectedId(null);
                      setConfirmDeleteBoard(null);
                    }}
                  >
                    <span>{entry.config.name || entry.name || 'Untitled board'}</span>
                    <span className="help">{entry.config.widgets.length} widget{entry.config.widgets.length === 1 ? '' : 's'}</span>
                  </button>
                ))}
              </div>
              <div className="chips">
                <button type="button" className="btn btn-ghost btn-sm" onClick={duplicateBoard} disabled={!board}>
                  <Plus size={14} /> New board
                </button>
                {library.length > 1 ? (
                  confirmDeleteBoard === selectedBoardId ? (
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => selectedBoardId && removeBoard(selectedBoardId)}>
                      Confirm delete
                    </button>
                  ) : (
                    <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => setConfirmDeleteBoard(selectedBoardId)}>
                      <Trash2 size={14} /> Delete
                    </button>
                  )
                ) : null}
                {confirmDeleteBoard === selectedBoardId && library.length > 1 ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDeleteBoard(null)}>
                    Keep
                  </button>
                ) : null}
              </div>
              <p className="help" style={{ marginTop: 0 }}>
                Give each board its own name, widgets and colours. Duplicate the current one to start another style.
              </p>
            </section>

            <section className="panel-soft stack-sm">
              <strong className="small">Rotation</strong>
              <label className="check-row">
                <input type="checkbox" checked={rotation.enabled} onChange={(e) => setRotationEnabled(e.target.checked)} />
                <span>Rotate boards on this display</span>
              </label>
              {rotation.enabled ? (
                <>
                  <div className="field">
                    <label htmlFor="rotation-interval">Switch every (seconds)</label>
                    <input
                      id="rotation-interval"
                      className="input"
                      type="number"
                      min={BOARD_ROTATION_MIN_SECONDS}
                      max={BOARD_ROTATION_MAX_SECONDS}
                      value={rotation.interval_seconds}
                      onChange={(e) => setRotationInterval(e.target.value)}
                    />
                  </div>
                  <div className="chips">
                    {[30, 60, 300, 900].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        className="chip"
                        aria-pressed={rotation.interval_seconds === sec}
                        onClick={() => setRotation((prev) => ({ ...prev, interval_seconds: sec }))}
                      >
                        {sec < 60 ? `${sec}s` : `${sec / 60}m`}
                      </button>
                    ))}
                  </div>
                  <div className="board-check-list">
                    {library.map((entry) => (
                      <label key={entry.id} className="check-row">
                        <input type="checkbox" checked={rotation.board_ids.includes(entry.id)} onChange={() => toggleRotationBoard(entry.id)} />
                        <span>{entry.config.name || entry.name || 'Untitled board'}</span>
                      </label>
                    ))}
                  </div>
                  {rotation.board_ids.length < 2 ? (
                    <p className="help" style={{ marginTop: 0 }}>Tick at least two boards for the rotation to switch between them.</p>
                  ) : (
                    <p className="help" style={{ marginTop: 0 }}>
                      Boards switch every {rotation.interval_seconds} seconds in the order of the Boards list, aligned to the clock. Changes appear on the TV within 30 seconds.
                    </p>
                  )}
                </>
              ) : (
                <p className="help" style={{ marginTop: 0 }}>Show one board all the time, or enable rotation to cycle through several styled boards.</p>
              )}
            </section>

            <section className="panel-soft stack-sm">
              <strong className="small">Layout presets</strong>
              <p className="help" style={{ marginTop: 0 }}>Replace the widgets with a ready-made arrangement (theme stays as is).</p>
              <select
                className="input"
                aria-label="Load layout preset"
                value=""
                onChange={(e) => {
                  const value = e.target.value;
                  if (value) applyLayoutPreset(value);
                  e.target.value = '';
                }}
              >
                <option value="">Load layout preset…</option>
                {BOARD_LAYOUT_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <p className="help" style={{ marginTop: 0 }}>
                {BOARD_LAYOUT_PRESETS.map((p) => `${p.name}: ${p.description}`).join(' · ')}
              </p>
            </section>

            <section className="panel-soft stack-sm">
              <strong className="small">Add a widget</strong>
              {BOARD_WIDGET_DEFS.filter((def) => !demo || def.type !== 'rss').map((def) => (
                <button key={def.type} type="button" className="board-palette-btn" onClick={() => addWidget(def)} title={def.description}>
                  <span className="board-palette-icon" aria-hidden="true">{def.icon}</span>
                  <span style={{ minWidth: 0 }}>
                    <strong>{def.name}</strong>
                    <span className="help" style={{ display: 'block', marginTop: 1 }}>
                      {def.defaultW}×{def.defaultH} · min {def.minW}×{def.minH}
                    </span>
                  </span>
                  <Plus size={15} style={{ marginLeft: 'auto', flex: 'none' }} />
                </button>
              ))}
              {demo ? <p className="help" style={{ margin: 0 }}>RSS feed widgets are disabled in the demo.</p> : null}
            </section>

            <p className="help">
              Drag widgets to move them, drag the bottom-right corner to resize, or select one and use arrow keys (Shift+arrow resizes). Widgets snap to the grid and cannot overlap.
            </p>
          </aside>

          <main className="board-editor-main">
            <div
              className={`board-canvas${gridOrientation === 'portrait' ? ' portrait' : ''}`}
              ref={canvasRef}
              style={{ backgroundSize: `${100 / gridDims.cols}% ${100 / gridDims.rows}%` }}
              onPointerDown={(e) => { if (e.target === canvasRef.current) setSelectedId(null); }}
            >
              {board.widgets.length === 0 ? (
                <div className="board-canvas-empty">
                  <strong>Empty board</strong>
                  <span className="help">Add widgets from the left, or load a layout preset.</span>
                </div>
              ) : null}
              {board.widgets.map((widget) => {
                const def = getBoardWidgetDef(widget.type);
                const isSelected = selectedId === widget.id;
                return (
                  <div
                    key={widget.id}
                    className={`board-cell${isSelected ? ' selected' : ''}${dragId === widget.id ? ' dragging' : ''}`}
                    style={{
                      left: `${(widget.x / gridDims.cols) * 100}%`,
                      top: `${(widget.y / gridDims.rows) * 100}%`,
                      width: `${(widget.w / gridDims.cols) * 100}%`,
                      height: `${(widget.h / gridDims.rows) * 100}%`,
                    }}
                    tabIndex={0}
                    role="button"
                    aria-label={`${def?.name || widget.type} widget at column ${widget.x + 1}, row ${widget.y + 1}, size ${widget.w} by ${widget.h}`}
                    onPointerDown={(e) => startDrag(e, widget, 'move')}
                    onFocus={() => setSelectedId(widget.id)}
                    onKeyDown={(e) => {
                      const step = e.shiftKey ? 1 : 1;
                      if (e.key === 'ArrowLeft') { e.preventDefault(); e.shiftKey ? nudgeWidget(widget, -step, 0, true) : nudgeWidget(widget, -step, 0, false); }
                      else if (e.key === 'ArrowRight') { e.preventDefault(); e.shiftKey ? nudgeWidget(widget, step, 0, true) : nudgeWidget(widget, step, 0, false); }
                      else if (e.key === 'ArrowUp') { e.preventDefault(); e.shiftKey ? nudgeWidget(widget, 0, -step, true) : nudgeWidget(widget, 0, -step, false); }
                      else if (e.key === 'ArrowDown') { e.preventDefault(); e.shiftKey ? nudgeWidget(widget, 0, step, true) : nudgeWidget(widget, 0, step, false); }
                      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeWidget(widget.id); }
                    }}
                  >
                    <div className="board-cell-inner">
                      <div className="board-cell-title">
                        <span>{def?.icon} {def?.name || widget.type}</span>
                        <span className="board-cell-size">{widget.w}×{widget.h}</span>
                      </div>
                      <div className="board-cell-sub">
                        x {widget.x + 1} · y {widget.y + 1}
                      </div>
                      <button
                        type="button"
                        className="board-resize"
                        aria-label={`Resize ${def?.name || widget.type}`}
                        title="Drag to resize"
                        onPointerDown={(e) => startDrag(e, widget, 'resize')}
                        onClick={(e) => e.stopPropagation()}
                      >
                        ⤡
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="help" style={{ textAlign: 'center', marginTop: 10 }}>
              The board is a {gridDims.cols}-column × {gridDims.rows}-row {gridOrientation} grid ({gridOrientation === 'portrait' ? '9:16' : '16:9'}). Widgets snap into place; empty cells are allowed.
            </p>
          </main>

          <aside className="board-editor-side board-editor-right">
            <section className="panel-soft stack-sm">
              <strong className="small">Board</strong>
              <div className="field">
                <label htmlFor="board-orientation">Screen orientation (this display)</label>
                <select
                  id="board-orientation"
                  className="input"
                  value={gridOrientation}
                  onChange={(e) => changeOrientation(e.target.value as BoardOrientation)}
                >
                  {BOARD_ORIENTATIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} — {o.cols} × {o.rows} grid ({o.aspectLabel})
                    </option>
                  ))}
                </select>
                <p className="help" style={{ marginTop: 4 }}>
                  Applies to every board on this display — it never switches orientation between boards. Changing it rotates widgets on all boards and auto-arranges/resizes them where needed to fit the new grid.
                </p>
              </div>
              <div className="field">
                <label htmlFor="board-name">Board name</label>
                <input
                  id="board-name"
                  className="input"
                  value={board.name || ''}
                  placeholder="e.g. Kitchen mornings"
                  maxLength={60}
                  onChange={(e) => setBoard((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
                />
              </div>
              <label className="check-row" style={{ alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={board.showHeader !== false}
                  onChange={(e) => setBoard((prev) => (prev ? { ...prev, showHeader: e.target.checked } : prev))}
                />
                <span>
                  Show the household header bar
                  <span className="help" style={{ display: 'block', marginTop: 2 }}>
                    Turn this off to hide the household name/status bar at the top so widgets can use the whole screen.
                  </span>
                </span>
              </label>
              <div className="field">
                <label htmlFor="board-font-scale">
                  Text size — {Math.round((board.fontScale ?? BOARD_FONT_SCALE_DEFAULT) * 100)}%
                </label>
                <input
                  id="board-font-scale"
                  type="range"
                  min={Math.round(BOARD_FONT_SCALE_MIN * 100)}
                  max={Math.round(BOARD_FONT_SCALE_MAX * 100)}
                  step={Math.round(BOARD_FONT_SCALE_STEP * 100)}
                  value={Math.round((board.fontScale ?? BOARD_FONT_SCALE_DEFAULT) * 100)}
                  onChange={(e) => {
                    const pct = Number(e.target.value);
                    setBoard((prev) => (prev ? { ...prev, fontScale: pct / 100 } : prev));
                  }}
                  style={{ width: '100%' }}
                />
                <div className="chips" role="group" aria-label="Text size presets">
                  {[80, 90, 100, 110, 125, 140].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      className={`chip ${Math.round((board.fontScale ?? BOARD_FONT_SCALE_DEFAULT) * 100) === pct ? 'active' : ''}`}
                      aria-pressed={Math.round((board.fontScale ?? BOARD_FONT_SCALE_DEFAULT) * 100) === pct}
                      onClick={() => setBoard((prev) => (prev ? { ...prev, fontScale: pct / 100 } : prev))}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
                <p className="help" style={{ marginTop: 0 }}>
                  Scales text across the whole display for easier reading without changing the widget layout. Default is 100%. Also included in exported board config.
                </p>
              </div>
              <label className="check-row" style={{ alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={board.scrollText !== false}
                  onChange={(e) => setBoard((prev) => (prev ? { ...prev, scrollText: e.target.checked } : prev))}
                />
                <span>
                  Scroll long text
                  <span className="help" style={{ display: 'block', marginTop: 2 }}>
                    Moves long titles and list items sideways so the full text can be read. Turn off to keep them still and clipped.
                  </span>
                </span>
              </label>
            </section>

            {selected && selectedDef ? (
              <section className="panel-soft stack-sm">
                <div className="row-center" style={{ justifyContent: 'space-between' }}>
                  <strong className="small">{selectedDef.icon} {selectedDef.name}</strong>
                  <button type="button" className="btn btn-quiet-danger btn-sm" onClick={() => removeWidget(selected.id)}>
                    <Trash2 size={14} /> Remove
                  </button>
                </div>
                <p className="help" style={{ marginTop: 0 }}>{selectedDef.description}</p>
                <div className="chips">
                  <span className="badge">{selected.w}×{selected.h}</span>
                  <span className="badge">col {selected.x + 1}, row {selected.y + 1}</span>
                </div>
                {selected.type === 'clock' ? (
                  <div className="stack-sm">
                    <label className="check-row"><input type="checkbox" checked={selected.config.showDate !== false} onChange={(e) => updateConfig(selected.id, { showDate: e.target.checked })} /><span>Show date under the clock</span></label>
                    <label className="check-row"><input type="checkbox" checked={selected.config.showSeconds === true} onChange={(e) => updateConfig(selected.id, { showSeconds: e.target.checked })} /><span>Show seconds</span></label>
                    <label className="check-row"><input type="checkbox" checked={selected.config.format24 !== false} onChange={(e) => updateConfig(selected.id, { format24: e.target.checked })} /><span>24-hour clock</span></label>
                  </div>
                ) : null}
                {selected.type === 'agenda' ? (
                  <div className="stack-sm">
                    <div className="row">
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor="agenda-days">Days ahead</label>
                        <input id="agenda-days" className="input" type="number" min={1} max={31} value={Number(selected.config.days ?? 7)} onChange={(e) => updateConfig(selected.id, { days: Number(e.target.value) || 1 })} />
                      </div>
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor="agenda-max">Max events</label>
                        <input id="agenda-max" className="input" type="number" min={1} max={30} value={Number(selected.config.maxItems ?? 10)} onChange={(e) => updateConfig(selected.id, { maxItems: Number(e.target.value) || 1 })} />
                      </div>
                    </div>
                    <label className="check-row"><input type="checkbox" checked={selected.config.showLocation !== false} onChange={(e) => updateConfig(selected.id, { showLocation: e.target.checked })} /><span>Show event locations</span></label>
                    <MultiPick label="Calendars" hint="Leave all unticked to show every visible calendar." options={calendarOptions} selected={selected.config.calendarIds || []} onChange={(next) => updateConfig(selected.id, { calendarIds: next })} />
                  </div>
                ) : null}
                {selected.type === 'month' ? (
                  <div className="stack-sm">
                    <label className="check-row"><input type="checkbox" checked={selected.config.startMonday !== false} onChange={(e) => updateConfig(selected.id, { startMonday: e.target.checked })} /><span>Start the week on Monday</span></label>
                    <label className="check-row"><input type="checkbox" checked={selected.config.showTitles !== false} onChange={(e) => updateConfig(selected.id, { showTitles: e.target.checked })} /><span>Show event titles (off = coloured dots)</span></label>
                    <MultiPick label="Calendars" hint="Leave all unticked to show every visible calendar." options={calendarOptions} selected={selected.config.calendarIds || []} onChange={(next) => updateConfig(selected.id, { calendarIds: next })} />
                  </div>
                ) : null}
                {selected.type === 'tasks' ? (
                  <div className="stack-sm">
                    <div className="field">
                      <label htmlFor="tasks-mode">Which tasks</label>
                      <select id="tasks-mode" className="input" value={selected.config.mode || 'open'} onChange={(e) => updateConfig(selected.id, { mode: e.target.value })}>
                        <option value="open">All open tasks</option>
                        <option value="today">Due today or overdue</option>
                        <option value="overdue">Overdue only</option>
                        <option value="all">All tasks (incl. done)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="tasks-max">Max tasks</label>
                      <input id="tasks-max" className="input" type="number" min={1} max={30} value={Number(selected.config.maxItems ?? 8)} onChange={(e) => updateConfig(selected.id, { maxItems: Number(e.target.value) || 1 })} />
                    </div>
                    <label className="check-row"><input type="checkbox" checked={selected.config.showMeta !== false} onChange={(e) => updateConfig(selected.id, { showMeta: e.target.checked })} /><span>Show status, category, due date and people</span></label>
                    <MultiPick label="Assigned to" hint="Leave all unticked to show tasks for everyone." options={memberOptions} selected={selected.config.assigneeIds || []} onChange={(next) => updateConfig(selected.id, { assigneeIds: next })} />
                  </div>
                ) : null}
                {selected.type === 'list' ? (
                  <div className="stack-sm">
                    <div className="row">
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor="list-max-lists">Max lists</label>
                        <input id="list-max-lists" className="input" type="number" min={1} max={8} value={Number(selected.config.maxLists ?? 3)} onChange={(e) => updateConfig(selected.id, { maxLists: Number(e.target.value) || 1 })} />
                      </div>
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor="list-max-items">Max items each</label>
                        <input id="list-max-items" className="input" type="number" min={1} max={20} value={Number(selected.config.maxItemsPerList ?? 6)} onChange={(e) => updateConfig(selected.id, { maxItemsPerList: Number(e.target.value) || 1 })} />
                      </div>
                    </div>
                    <MultiPick label="Lists" hint="Leave all unticked to show every list with unchecked items." options={listOptions} selected={selected.config.listIds || []} onChange={(next) => updateConfig(selected.id, { listIds: next })} />
                  </div>
                ) : null}
                {selected.type === 'weather' ? (
                  <p className="help" style={{ marginTop: 0 }}>
                    Shows current conditions for the household weather location (Admin → Household or setup), or this display’s member location if they set one in Settings.
                  </p>
                ) : null}
                {selected.type === 'photos' ? (
                  <div className="stack-sm">
                    {photoSources.length === 0 ? (
                      <p className="help" style={{ marginTop: 0 }}>
                        Connect a photo library in Admin → Displays → External Providers → Immich first, then pick an album here.
                      </p>
                    ) : (
                      <>
                        <div className="field">
                          <label htmlFor="photos-source">Photo source</label>
                          <select
                            id="photos-source"
                            className="input"
                            value={selected.config.sourceId || ''}
                            onChange={(e) => updateConfig(selected.id, { sourceId: e.target.value, albumId: '' })}
                          >
                            <option value="">Choose a source…</option>
                            {photoSources.map((ps) => (
                              <option key={ps.id} value={ps.id}>
                                {ps.name} ({ps.provider === 'immich' ? 'Immich' : ps.provider})
                              </option>
                            ))}
                          </select>
                        </div>
                        {selected.config.sourceId ? (() => {
                          const state = photoAlbums[selected.config.sourceId];
                          const albums = state?.albums || [];
                          return (
                            <div className="field">
                              <label htmlFor="photos-album">Album</label>
                              <select
                                id="photos-album"
                                className="input"
                                value={selected.config.albumId || ''}
                                disabled={!state || state.loading}
                                onChange={(e) => updateConfig(selected.id, { albumId: e.target.value })}
                              >
                                <option value="">{state?.loading ? 'Loading albums…' : 'Choose an album…'}</option>
                                {albums.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.name} ({a.asset_count} photo{a.asset_count === 1 ? '' : 's'})
                                  </option>
                                ))}
                              </select>
                              {state?.loading ? <p className="help">Loading albums from the photo source…</p> : null}
                              {state?.error ? <p className="auth-error">{state.error}</p> : null}
                              {!state?.loading && !state?.error && albums.length === 0 ? <p className="help">No albums found for this photo source.</p> : null}
                            </div>
                          );
                        })() : (
                          <p className="help" style={{ marginTop: 0 }}>Pick a photo source first.</p>
                        )}
                        {demo ? <p className="help" style={{ margin: 0 }}>Demo mode uses the bundled pretend Immich album above — no server or API key needed.</p> : null}
                        <div className="row">
                          <div className="field" style={{ flex: 1 }}>
                            <label htmlFor="photos-interval">Change every (seconds)</label>
                            <input
                              id="photos-interval"
                              className="input"
                              type="number"
                              min={5}
                              max={3600}
                              value={Number(selected.config.interval ?? 15)}
                              onChange={(e) => updateConfig(selected.id, { interval: Math.min(3600, Math.max(5, Number(e.target.value) || 5)) })}
                            />
                          </div>
                          <div className="field" style={{ flex: 1 }}>
                            <label htmlFor="photos-fit">Photo fit</label>
                            <select
                              id="photos-fit"
                              className="input"
                              value={selected.config.fit === 'contain' ? 'contain' : 'cover'}
                              onChange={(e) => updateConfig(selected.id, { fit: e.target.value })}
                            >
                              <option value="cover">Cover — fill the widget</option>
                              <option value="contain">Contain — show the whole photo</option>
                            </select>
                          </div>
                        </div>
                        <label className="check-row">
                          <input type="checkbox" checked={selected.config.shuffle !== false} onChange={(e) => updateConfig(selected.id, { shuffle: e.target.checked })} />
                          <span>Shuffle photo order</span>
                        </label>
                      </>
                    )}
                  </div>
                ) : null}
                {selected.type === 'rss' ? (
                  <div className="stack-sm">
                    <div className="field">
                      <label htmlFor="rss-url">Feed URL</label>
                      <input
                        id="rss-url"
                        className="input"
                        type="url"
                        value={selected.config.url || ''}
                        onChange={(e) => updateConfig(selected.id, { url: e.target.value })}
                        placeholder="https://feeds.bbci.co.uk/news/rss.xml"
                        autoCapitalize="off"
                        spellCheck={false}
                      />
                      <p className="help" style={{ marginTop: 4, marginBottom: 0 }}>
                        RSS or Atom feed address. The server fetches and caches it, so the display never talks to the feed directly.
                      </p>
                    </div>
                    <div className="field">
                      <label htmlFor="rss-title">Title (optional)</label>
                      <input
                        id="rss-title"
                        className="input"
                        value={selected.config.title || ''}
                        onChange={(e) => updateConfig(selected.id, { title: e.target.value })}
                        placeholder="Use the feed title"
                        maxLength={80}
                      />
                    </div>
                    <div className="row">
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor="rss-max">Items shown</label>
                        <input
                          id="rss-max"
                          className="input"
                          type="number"
                          min={1}
                          max={20}
                          value={Number(selected.config.maxItems ?? 8)}
                          onChange={(e) => updateConfig(selected.id, { maxItems: Math.min(20, Math.max(1, Number(e.target.value) || 1)) })}
                        />
                      </div>
                      <div className="field" style={{ flex: 1 }}>
                        <label htmlFor="rss-refresh">Refresh every (min)</label>
                        <input
                          id="rss-refresh"
                          className="input"
                          type="number"
                          min={5}
                          max={120}
                          value={Number(selected.config.refreshMinutes ?? 15)}
                          onChange={(e) => updateConfig(selected.id, { refreshMinutes: Math.min(120, Math.max(5, Number(e.target.value) || 5)) })}
                        />
                      </div>
                    </div>
                    <label className="check-row">
                      <input type="checkbox" checked={selected.config.showSummary !== false} onChange={(e) => updateConfig(selected.id, { showSummary: e.target.checked })} />
                      <span>Show item summaries</span>
                    </label>
                    <label className="check-row">
                      <input type="checkbox" checked={selected.config.showDate !== false} onChange={(e) => updateConfig(selected.id, { showDate: e.target.checked })} />
                      <span>Show published dates</span>
                    </label>
                  </div>
                ) : null}
              </section>
            ) : (
              <section className="panel-soft stack-sm">
                <strong className="small">Widget settings</strong>
                <p className="help" style={{ marginTop: 0 }}>Select a widget on the canvas to change its settings, size and position.</p>
              </section>
            )}

            <section className="panel-soft stack-sm">
              <strong className="small">Display theme</strong>
              <label className="check-row" style={{ alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={board.theme.night.enabled}
                  onChange={(e) => updateNight({ enabled: e.target.checked })}
                />
                <span>
                  Automatic day/night colours
                  <span className="help" style={{ display: 'block', marginTop: 2 }}>
                    Uses sunrise and sunset for the weather location. Switch to night colours before sunset and back to day colours after sunrise.
                  </span>
                </span>
              </label>
              {board.theme.night.enabled ? (
                <div className="row">
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="night-dark-before">Go dark before sunset (minutes)</label>
                    <input
                      id="night-dark-before"
                      className="input"
                      type="number"
                      min={0}
                      max={180}
                      value={board.theme.night.dark_before_sunset_minutes}
                      onChange={(e) => updateNight({ dark_before_sunset_minutes: clampNightOffset(e.target.value) })}
                    />
                  </div>
                  <div className="field" style={{ flex: 1 }}>
                    <label htmlFor="night-light-after">Go light after sunrise (minutes)</label>
                    <input
                      id="night-light-after"
                      className="input"
                      type="number"
                      min={0}
                      max={180}
                      value={board.theme.night.light_after_sunrise_minutes}
                      onChange={(e) => updateNight({ light_after_sunrise_minutes: clampNightOffset(e.target.value) })}
                    />
                  </div>
                </div>
              ) : null}
              <div className="chips" role="group" aria-label="Colours to edit">
                <button type="button" className="chip" aria-pressed={themeTarget === 'day'} onClick={() => setThemeTarget('day')}>
                  Day colours
                </button>
                <button type="button" className="chip" aria-pressed={themeTarget === 'night'} onClick={() => setThemeTarget('night')}>
                  Night colours
                </button>
              </div>
              <div className="board-theme-grid">
                {BOARD_THEME_PRESETS.map((preset) => {
                  const activePreset = themeTarget === 'night' ? board.theme.night.preset : board.theme.preset;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`board-theme-preset${activePreset === preset.id ? ' active' : ''}`}
                      title={`${preset.name} — ${preset.description}`}
                      aria-pressed={activePreset === preset.id}
                      onClick={() => applyThemePreset(preset.id)}
                    >
                      <span className="board-theme-swatches" aria-hidden="true">
                        <span style={{ background: preset.colors.bg }} />
                        <span style={{ background: preset.colors.panel }} />
                        <span style={{ background: preset.colors.accent }} />
                        <span style={{ background: preset.colors.ink }} />
                      </span>
                      <span>{preset.name}</span>
                    </button>
                  );
                })}
              </div>
              <p className="help" style={{ marginTop: 0 }}>
                Pick a {themeTarget} preset, then customise any colour below.
                {(themeTarget === 'night' ? board.theme.night.preset : board.theme.preset) === 'custom' ? ` This board’s ${themeTarget} palette is custom.` : ''}
              </p>
              {BOARD_COLOR_TOKENS.map((token) => {
                const colors = themeTarget === 'night' ? board.theme.night.colors : board.theme.colors;
                return (
                  <div key={token.id} className="board-color-row">
                    <label htmlFor={`board-color-${token.id}`}>{token.label}</label>
                    <div className="row" style={{ alignItems: 'center', gap: 6 }}>
                      <input
                        id={`board-color-${token.id}`}
                        type="color"
                        className="board-color-input"
                        value={colors[token.id]}
                        onChange={(e) => updateThemeColor(token.id, e.target.value)}
                      />
                      <code>{colors[token.id]}</code>
                    </div>
                  </div>
                );
              })}
              <p className="help" style={{ marginTop: 0 }}>
                Copied/exported config includes day colours, night colours, offsets, header option, board name and widgets. Weather/daylight uses the household location set in Admin → Household or first-run setup; members can override their own location in Settings.
              </p>
            </section>
          </aside>
        </div>
      )}

      {importOpen ? (
        <div className="board-import-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setImportOpen(false); }}>
          <div className="board-import-modal panel stack" role="dialog" aria-modal="true" aria-label="Import board config">
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem' }}>Paste a board config</strong>
            <p className="help" style={{ marginTop: 0 }}>
              Paste the JSON copied from another display or shared by someone else. It is imported as a new board, leaving your existing boards untouched (you can delete it or edit it before saving). Widgets must fit the 12×8 grid without overlapping; colours, day/night settings, header option and layout are validated before loading.
            </p>
            <textarea
              className="input"
              rows={14}
              aria-label="Board config JSON"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder='{ "version": 1, "theme": { ... }, "widgets": [ ... ] }'
              spellCheck={false}
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.78rem' }}
            />
            {importError ? <p className="auth-error">{importError}</p> : null}
            <div className="chips" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImportOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={!importText.trim()} onClick={applyImport}>Load config</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
