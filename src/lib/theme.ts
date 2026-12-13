/**
 * Theme handling — light / dark / system, persisted in localStorage.
 * Applied as [data-theme] on <html>; CSS variables do the rest.
 */

export type ThemePref = 'light' | 'dark' | 'system';

const KEY = 'theme';
const MEDIA = '(prefers-color-scheme: dark)';

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem('jacos:' + KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function resolved(pref: ThemePref): 'light' | 'dark' {
  if (pref !== 'system') return pref;
  try {
    return window.matchMedia(MEDIA).matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(pref: ThemePref): void {
  const mode = resolved(pref);
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
}

export function setThemePref(pref: ThemePref): void {
  try {
    if (pref === 'system') localStorage.removeItem('jacos:' + KEY);
    else localStorage.setItem('jacos:' + KEY, pref);
  } catch {
    /* private mode — theme applies for this session only */
  }
  applyTheme(pref);
  window.dispatchEvent(new CustomEvent('jacos:theme'));
}

/** Follow OS theme changes while the preference is "system". Call once at boot. */
export function watchSystemTheme(): () => void {
  const mq = window.matchMedia(MEDIA);
  const onChange = () => {
    if (getThemePref() === 'system') applyTheme('system');
  };
  mq.addEventListener?.('change', onChange);
  return () => mq.removeEventListener?.('change', onChange);
}

/* -------------------------------------------------------------------------- */
/* Per-profile themes                                                         */
/* -------------------------------------------------------------------------- */

/**
 * The colour a profile paints itself with.
 *
 * This is a *profile* setting, not an app setting: it is saved on your account
 * and applied only while someone is looking at `/<you>`. Opening any other page
 * puts the visitor's own theme straight back — the tint never leaks into the
 * rest of the app.
 */
export type ProfileTheme =
  | 'custom'
  | 'default'
  | 'orange'
  | 'sunset'
  | 'violet'
  | 'ocean'
  | 'forest'
  | 'rose'
  | 'mono';

export const PROFILE_THEMES: { id: ProfileTheme; label: string; swatch: string; deep: string }[] = [
  { id: 'custom', label: 'Custom…', swatch: '#7c5cff', deep: '#5a3ce0' },
  { id: 'default', label: 'Default', swatch: '#ff5500', deep: '#e64d00' },
  { id: 'orange', label: 'Inferno', swatch: '#ff7a00', deep: '#e05600' },
  { id: 'sunset', label: 'Sunset', swatch: '#ff5a7a', deep: '#d6415f' },
  { id: 'violet', label: 'Violet', swatch: '#9b6bff', deep: '#7a4ce0' },
  { id: 'ocean', label: 'Ocean', swatch: '#2fa8ff', deep: '#1c85d6' },
  { id: 'forest', label: 'Forest', swatch: '#3ec98a', deep: '#2aa46d' },
  { id: 'rose', label: 'Rose', swatch: '#e2559c', deep: '#c03c80' },
  { id: 'mono', label: 'Mono', swatch: '#8b8b8b', deep: '#6e6e6e' },
];

export function isProfileTheme(v: unknown): v is ProfileTheme {
  return typeof v === 'string' && PROFILE_THEMES.some((t) => t.id === v);
}

/**
 * Paint the app in a profile's colours (or undo it with `null`).
 *
 * Only the accent variables change, so every surface that already reads
 * `--orange` follows without a second theme system.
 */
/** Darken a #rrggbb colour — used for the hover/active accent of a custom theme. */
export function shade(hex: string, amount = -0.16): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const parts = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const next = amount < 0 ? c * (1 + amount) : c + (255 - c) * amount;
    return Math.max(0, Math.min(255, Math.round(next)));
  });
  return `#${parts.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Paint a profile's colours — a named theme, a custom hex, or nothing.
 *
 * `custom` is the colour picked from the wheel; it is saved on the profile and
 * travels with the page, so a visitor sees your colour the moment they land.
 */
export function applyProfileTheme(theme: ProfileTheme | null, custom?: string | null): void {
  const root = document.documentElement;
  const picked =
    theme === 'custom' && custom && /^#[0-9a-f]{6}$/i.test(custom)
      ? { id: 'custom' as ProfileTheme, swatch: custom.toLowerCase(), deep: shade(custom) }
      : theme && theme !== 'default'
        ? PROFILE_THEMES.find((t) => t.id === theme) ?? null
        : null;
  if (!picked) {
    root.removeAttribute('data-profile-theme');
    root.style.removeProperty('--orange');
    root.style.removeProperty('--orange-hover');
    root.style.removeProperty('--orange-active');
    root.style.removeProperty('--orange-tint');
    return;
  }
  root.setAttribute('data-profile-theme', picked.id);
  root.style.setProperty('--orange', picked.swatch);
  root.style.setProperty('--orange-hover', picked.deep);
  root.style.setProperty('--orange-active', picked.deep);
  const dark = root.dataset.theme === 'dark';
  root.style.setProperty(
    '--orange-tint',
    dark ? `color-mix(in srgb, ${picked.swatch} 22%, #000)` : `color-mix(in srgb, ${picked.swatch} 12%, #fff)`,
  );
}
