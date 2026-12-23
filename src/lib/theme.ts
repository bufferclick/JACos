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

/**
 * Write the light/dark mode onto the root — and nothing else.
 *
 * This exists because the obvious version recursed until the stack died:
 * clearing a theme called `applyTheme` to restore the visitor's look, and
 * `applyTheme` repainted the previously remembered theme by calling back into
 * the picker, which cleared it again. Keeping "set the mode" and "apply the
 * preference" apart is what stops that loop existing at all.
 */
function setMode(mode: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
}

export function applyTheme(pref: ThemePref): void {
  setMode(resolved(pref));
  // a tint is built *from* the light/dark mode, so it has to be rebuilt with it
  if (lastPaint?.theme) applyProfileTheme(lastPaint.theme, lastPaint.custom);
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
 * and applied only while someone is looking at `/u/<you>`. Opening any other page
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
 * True while the colours on screen came from the first-paint cache and no real
 * profile has replaced them yet.
 *
 * Only an explicit release ends it (`holdCachedPaint(false)`), never a paint:
 * the boot sequence repaints the same cached tint several times (mode, route,
 * account refresh) and each of those must not be mistaken for the real answer.
 * `loadMine()` in App releases it, once it knows who is signed in.
 */
let cachedPaintOnly = false;

/** Hold the cached tint instead of stripping it while the app is starting. */
export function holdCachedPaint(hold: boolean): void {
  cachedPaintOnly = hold;
  /*
   * A dark/light switch must repaint even while the tint is held: `applyTheme`
   * only rebuilds a tint it already knows about, and during the hold the only
   * record of it is the DOM attribute.
   */
  if (hold && !lastPaint?.theme) {
    const cached = readCachedTheme(owner ? `user:${owner.toLowerCase()}` : 'mine');
    if (cached) lastPaint = cached;
  }
}

function cachedPaintHeld(): boolean {
  return cachedPaintOnly && !!document.documentElement.getAttribute('data-profile-theme');
}

/** What is painted right now, so a light/dark switch can repaint the same tint. */
let lastPaint: { theme: ProfileTheme | null; custom: string | null } | null | undefined = undefined;

/** Who owns the current colours: a profile being viewed, or nobody. */
let owner: string | null = null;

export function themeOwner(): string | null {
  return owner;
}

export function setThemeOwner(username: string | null): void {
  owner = username;
}

/**
 * The signed-in account's own theme — the app's colours whenever no profile is
 * being viewed. Kept here so a change is known to everything that repaints,
 * instead of each caller remembering its own copy and fighting the others.
 */
let ownTheme: { theme: ProfileTheme | null; custom: string | null } = { theme: null, custom: null };

export function setOwnTheme(theme: ProfileTheme | null, custom?: string | null): void {
  ownTheme = { theme: theme ?? null, custom: custom ?? null };
  rememberOwnTheme(ownTheme.theme, ownTheme.custom);
  if (!owner) applyProfileTheme(ownTheme.theme, ownTheme.custom);
}

export function paintOwnTheme(): void {
  applyProfileTheme(ownTheme.theme, ownTheme.custom);
}

/**
 * How dark a colour is, 0 (black) to 1 (white) — the WCAG weighting, which
 * matches what an eye reports better than a plain average.
 */
export function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const r = channel((n >> 16) & 255);
  const g = channel((n >> 8) & 255);
  const b = channel(n & 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black on light accents, white on dark ones — never grey on grey. */
export function inkOn(hex: string): string {
  return luminance(hex) > 0.45 ? '#121212' : '#ffffff';
}

let painting = false;

export function applyProfileTheme(theme: ProfileTheme | null, custom?: string | null): void {
  /*
   * A hard stop on re-entry.
   *
   * The first version of this file recursed until the tab died — one call
   * repainted, that paint set the mode, setting the mode repainted. The cause is
   * fixed, but a theme is applied from a lot of places (routes, settings, live
   * pings, account switches), and a stack overflow white-screens the app. A
   * paint inside a paint is never intentional, so the inner one is dropped.
   */
  if (painting) return;
  painting = true;
  try {
    paintProfileTheme(theme, custom);
  } finally {
    painting = false;
  }
}

function paintProfileTheme(theme: ProfileTheme | null, custom?: string | null): void {
  const root = document.documentElement;
  const picked =
    theme === 'custom' && custom && /^#[0-9a-f]{6}$/i.test(custom)
      ? { id: 'custom' as ProfileTheme, swatch: custom.toLowerCase(), deep: shade(custom) }
      : theme && theme !== 'default'
        ? PROFILE_THEMES.find((t) => t.id === theme) ?? null
        : null;
  if (!picked) {
    /*
     * Nothing to paint — but do NOT strip a tint that is only there because the
     * last visit was remembered.
     *
     * `main.tsx` paints the cached colour before the first frame so a refresh
     * never flashes the default. The account store is not loaded at that point
     * (`getSession()` is still null until `loadStoredSession()` runs), so the
     * App's "back to my own colours" effect ran with the owner unknown, found
     * no theme, and *removed* the very tint that had just been painted — a
     * visible flash of default orange on every load, in exactly the case the
     * cache exists to prevent. While the app is booting the cache is kept; the
     * real profile arrives a frame later and corrects it invisibly.
     */
    if (cachedPaintHeld()) {
      setMode(resolved(getThemePref()));
      return;
    }
    lastPaint = null;
    cachedPaintOnly = false;
    root.removeAttribute('data-profile-theme');
    for (const v of ['--orange', '--orange-hover', '--orange-active', '--orange-tint', '--on-accent', '--bg', '--panel', '--panel-grey', '--field', '--selection']) {
      root.style.removeProperty(v);
    }
    // back to the visitor's own look. The mode is set directly, not through
    // `applyTheme`, which would try to repaint this very theme again.
    setMode(resolved(getThemePref()));
    lastPaint = { theme: null, custom: null };
    return;
  }

  lastPaint = { theme, custom: custom ?? null };
  cacheTheme(owner ? `user:${owner.toLowerCase()}` : 'mine', theme, custom ?? null);

  /*
   * A theme is the whole app, not a highlight.
   *
   * The accent comes first, then every surface is built *from* it: the dark
   * theme gets a near-black tinted with your colour, the light theme a paper
   * one. That is what makes a profile feel painted rather than tagged — and it
   * is the same treatment for the whole app while you wear it.
   */
  const dark = resolved(getThemePref()) === 'dark';
  const base = dark ? '#0e0e11' : '#ffffff';
  const mixPct = dark ? 10 : 4;
  const surface = (pct: number) => `color-mix(in srgb, ${picked.swatch} ${pct}%, ${base})`;

  root.setAttribute('data-profile-theme', picked.id);
  root.style.setProperty('--orange', picked.swatch);
  root.style.setProperty('--orange-hover', shade(picked.swatch, dark ? 0.12 : -0.14));
  root.style.setProperty('--orange-active', shade(picked.swatch, dark ? 0.06 : -0.24));
  root.style.setProperty(
    '--orange-tint',
    dark ? `color-mix(in srgb, ${picked.swatch} 22%, #000)` : `color-mix(in srgb, ${picked.swatch} 12%, #fff)`,
  );

  // text on top of the accent, inverted when the accent is pale
  root.style.setProperty('--on-accent', inkOn(picked.swatch));

  // surfaces: the page, cards, inputs, all pulled toward the theme colour
  root.style.setProperty('--bg', surface(mixPct));
  root.style.setProperty('--panel', surface(mixPct * 2));
  root.style.setProperty('--panel-grey', surface(mixPct * 2.6));
  root.style.setProperty('--field', surface(mixPct * 1.5));
  root.style.setProperty('--selection', `color-mix(in srgb, ${picked.swatch} 28%, ${base})`);

  // and the ink, so a very pale theme is still readable
  if (luminance(picked.swatch) > 0.82) {
    root.style.setProperty('--text', dark ? '#f2f2f2' : '#121212');
  }
}

/* -------------------------------------------------------------------------- */
/* First paint                                                                */
/* -------------------------------------------------------------------------- */

/** Where the last known tint for a person is kept, so a refresh can start in it. */
const CACHE_KEY = 'jacos:theme-cache';

/**
 * Remember a tint so the *next* load can paint it before React exists.
 * Keyed by whoever owns the colours (`__mine` for your own account), so
 * switching accounts never wears the other person's colour.
 */
function cacheTheme(scope: string, theme: ProfileTheme | null, custom: string | null): void {
  try {
    if (!theme) return;
    else localStorage.setItem(`${CACHE_KEY}:${scope}`, JSON.stringify({ theme, custom }));
  } catch {
    /* private mode — the tint simply arrives a moment later */
  }
}

function readCachedTheme(scope: string): { theme: ProfileTheme; custom: string | null } | null {
  try {
    const raw = localStorage.getItem(`${CACHE_KEY}:${scope}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { theme?: unknown; custom?: unknown };
    if (!isProfileTheme(parsed.theme)) return null;
    return { theme: parsed.theme, custom: typeof parsed.custom === 'string' ? parsed.custom : null };
  } catch {
    return null;
  }
}

/**
 * Paint the app in the theme this browser last saw — synchronously, before the
 * first frame. A refresh therefore never shows the default colours first.
 */
export function paintStoredTheme(username?: string | null): void {
  const cached = readCachedTheme(username ? `user:${username.toLowerCase()}` : 'mine');
  if (!cached) return;
  /*
   * Restoring the cache is not proof of anything — it is last visit's colours.
   * If the hold was on, it stays on: only a real profile (or leaving the hold)
   * settles what the app wears.
   */
  const held = cachedPaintOnly;
  applyProfileTheme(cached.theme, cached.custom);
  cachedPaintOnly = held;
}

/**
 * Visiting a profile: paint the colour that profile had last time before its
 * row is fetched, so a profile does not flash the visitor's colours first.
 * The fetch corrects it if the owner changed their theme since.
 */
export function paintStoredProfileTheme(username: string): void {
  paintStoredTheme(username);
}

/** The account's tint changed: repaint, and remember it for the next boot. */
export function rememberOwnTheme(theme: ProfileTheme | null, custom?: string | null): void {
  cacheTheme('mine', theme, custom ?? null);
}

/**
 * Hold the app back until the theme is on the root.
 *
 * `data-booting` hides the shell for the handful of milliseconds before the
 * first paint; `revealApp` removes it. If anything goes wrong the CSS fallback
 * reveals it anyway (see styles: the attribute is time-limited by an animation),
 * so this can never leave a blank page.
 */
export function revealApp(): void {
  const root = document.documentElement;
  root.removeAttribute('data-booting');
}
