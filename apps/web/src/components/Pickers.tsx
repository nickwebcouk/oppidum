import { forwardRef, useEffect, useImperativeHandle, useRef, type CSSProperties } from 'react';
import { MEMBER_EMOJIS, SWATCHES, isSingleGrapheme, lastGrapheme, singleGrapheme } from '@oppidum/shared';

/** Shared full-width colour selector with preset swatches and a final custom picker. */
export function ColorPicker({
  value,
  onChange,
  colors,
  label = 'Colour',
  allowCustom = true,
}: {
  value: string;
  onChange: (value: string) => void;
  colors?: readonly string[];
  label?: string;
  allowCustom?: boolean;
}) {
  const swatches = colors || SWATCHES.map((s) => s.value);
  const normalized = /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#000000';
  const isPreset = swatches.some((c) => c.toLowerCase() === value.toLowerCase());
  const nameFor = (c: string) => SWATCHES.find((s) => s.value.toLowerCase() === c.toLowerCase())?.name || c;
  return (
    <div className="color-picker" role="group" aria-label={label}>
      {swatches.map((c) => {
        const active = value.toLowerCase() === c.toLowerCase();
        return (
          <button
            key={c}
            type="button"
            className={`color-swatch${active ? ' selected' : ''}`}
            style={{ background: c }}
            title={nameFor(c)}
            aria-label={`${nameFor(c)} colour`}
            aria-pressed={active}
            onClick={() => onChange(c)}
          />
        );
      })}
      {allowCustom ? (
        <label
          className={`color-swatch color-swatch-custom${!isPreset ? ' selected' : ''}`}
          style={!isPreset ? { background: normalized } : undefined}
          title="Custom colour"
        >
          <input type="color" value={normalized} aria-label={`${label} — custom colour`} onChange={(e) => onChange(e.target.value)} />
          {isPreset ? <span aria-hidden="true">+</span> : null}
        </label>
      ) : null}
    </div>
  );
}

/** Full-width responsive grid of quick emoji buttons. */
export function EmojiSuggestions({
  value,
  onChange,
  label = 'Emoji suggestions',
}: {
  value: string;
  onChange: (emoji: string) => void;
  label?: string;
}) {
  return (
    <div className="emoji-grid" role="group" aria-label={label} style={{ ['--emoji-count' as any]: MEMBER_EMOJIS.length }}>
      {MEMBER_EMOJIS.map((e) => {
        const active = value.trim() === e;
        return (
          <button
            key={e}
            type="button"
            className={`emoji-choice${active ? ' active' : ''}`}
            aria-label={`Use emoji ${e}`}
            aria-pressed={active}
            onClick={() => onChange(e)}
          >
            {e}
          </button>
        );
      })}
    </div>
  );
}

export interface EmojiInputProps {
  id?: string;
  value: string;
  onChange: (one: string) => void;
  ariaLabel?: string;
  describedBy?: string;
  invalid?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * Compact one-grapheme emoji field hardened against mobile IMEs and paste. Every
 * path funnels through singleGrapheme/lastGrapheme and writes the sanitised value
 * back to the DOM immediately so multi-character composition cannot remain visible.
 */
export const EmojiInput = forwardRef<HTMLInputElement, EmojiInputProps>(function EmojiInput(
  { id, value, onChange, ariaLabel = 'Emoji — one character', describedBy, invalid, placeholder = '🙂', autoFocus, className, style },
  forwardedRef,
) {
  const innerRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef(value);
  useImperativeHandle(forwardedRef, () => innerRef.current as HTMLInputElement);

  useEffect(() => {
    valueRef.current = value;
    if (value.trim() && !isSingleGrapheme(value)) {
      const one = singleGrapheme(value);
      valueRef.current = one;
      onChange(one);
    }
  }, [value, onChange]);

  const commit = (one: string) => {
    valueRef.current = one;
    onChange(one);
  };
  const fromInput = (raw: string): string => {
    const one = singleGrapheme(raw, valueRef.current);
    commit(one);
    return one;
  };

  return (
    <input
      ref={innerRef}
      id={id}
      className={`input${className ? ` ${className}` : ''}`}
      value={value}
      onChange={(e) => {
        const el = e.currentTarget;
        const one = fromInput(el.value);
        if (el.value !== one) el.value = one;
      }}
      onBeforeInput={(e) => {
        const native = e.nativeEvent as InputEvent;
        const type = native.inputType || '';
        if (!type || type.startsWith('delete')) return;
        const el = e.currentTarget;
        const data = typeof native.data === 'string' ? native.data : '';
        if (!data) return;
        if (type === 'insertCompositionText') {
          if (!isSingleGrapheme(data)) {
            e.preventDefault();
            const one = lastGrapheme(data);
            if (one) {
              commit(one);
              el.value = one;
            }
          }
          return;
        }
        if (type === 'insertText' || type === 'insertReplacementText') {
          const start = el.selectionStart ?? el.value.length;
          const end = el.selectionEnd ?? el.value.length;
          const result = el.value.slice(0, start) + data + el.value.slice(end);
          if (!isSingleGrapheme(result)) {
            e.preventDefault();
            const one = lastGrapheme(data) || singleGrapheme(data, valueRef.current);
            if (one) {
              commit(one);
              el.value = one;
              try {
                el.setSelectionRange(one.length, one.length);
              } catch {
                /* ignore */
              }
            }
          }
        }
      }}
      onCompositionUpdate={(e) => {
        const el = e.currentTarget;
        const data = typeof e.data === 'string' && e.data ? e.data : el.value;
        if (!data || isSingleGrapheme(data)) return;
        const one = lastGrapheme(data);
        if (one) {
          commit(one);
          el.value = one;
        }
      }}
      onCompositionEnd={(e) => {
        const el = e.currentTarget;
        const one = fromInput(el.value);
        if (el.value !== one) el.value = one;
      }}
      onPaste={(e) => {
        const text = e.clipboardData.getData('text');
        if (!text) return;
        e.preventDefault();
        const one = fromInput(text);
        const el = e.currentTarget;
        if (el.value !== one) el.value = one;
      }}
      onFocus={(e) => e.currentTarget.select()}
      maxLength={32}
      placeholder={placeholder}
      autoCorrect="off"
      autoCapitalize="off"
      autoComplete="off"
      spellCheck={false}
      inputMode="text"
      autoFocus={autoFocus}
      aria-label={ariaLabel}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      style={{
        width: 64,
        minWidth: 64,
        flex: '0 0 64px',
        height: 48,
        padding: 0,
        textAlign: 'center',
        fontSize: '1.5rem',
        lineHeight: 1,
        ...style,
      }}
    />
  );
});
