import { useSyncExternalStore } from "react";
import { getAppSetting, setAppSetting } from "../../internal/appSettings";

/**
 * Personal look, layered on top of the palette (palette.ts) and the light/dark mode (theme.ts).
 *
 * Nothing here replaces either of those: each field is optional, and an unset field leaves the
 * palette's own value alone. That is what makes "Reset" safe and "System" theme keep working —
 * the palette still decides every colour the user has not chosen.
 *
 * Three things are customised:
 *  - the accent (buttons, focus ring, highlights),
 *  - the surface colour (window chrome and the cards that sit on it, derived from one pick),
 *  - a background image or GIF behind the whole window.
 *
 * Colours are written to <html> as plain custom properties and switched on by data attributes;
 * src/ui/styles/customTheme.css maps them onto the theme tokens. The image is a Blob in
 * IndexedDB — a GIF is routinely several megabytes, far past what the settings file should carry.
 */
export interface CustomThemeSettings {
  /** Hex, or null to use the palette's accent. */
  accent: string | null;
  /** Hex, or null to use the palette's surfaces. */
  surface: string | null;
  /** 0-90: how much of the surface colour is laid over the image so text stays readable. */
  backgroundDim: number;
  /** 0-30px. */
  backgroundBlur: number;
  /** 40-100: opacity of the content panel over the image. */
  panelOpacity: number;
}

export const DEFAULT_CUSTOM_THEME: CustomThemeSettings = {
  accent: null,
  surface: null,
  backgroundDim: 55,
  backgroundBlur: 0,
  panelOpacity: 78,
};

/** A short, curated set — enough to start from without becoming a second palette picker. */
export const ACCENT_PRESETS: Array<{ label: string; value: string }> = [
  { label: "Lyre gold", value: "#d7b46a" },
  { label: "Periwinkle", value: "#93a8d6" },
  { label: "Rose", value: "#e58a9f" },
  { label: "Sage", value: "#8fbf9f" },
  { label: "Coral", value: "#f0825f" },
  { label: "Orchid", value: "#b79af2" },
];

const STORAGE_KEY = "muses.customTheme.v1";
const DB_NAME = "muses-theme";
const STORE_NAME = "files";
const BACKGROUND_KEY = "background";

/** Past this a GIF stalls decoding and costs hundreds of MB of RAM, so it is refused. */
export const MAX_BACKGROUND_BYTES = 40 * 1024 * 1024;

const HEX = /^#[0-9a-f]{6}$/i;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function normalize(raw: unknown): CustomThemeSettings {
  const source = (raw && typeof raw === "object" ? raw : {}) as Partial<CustomThemeSettings>;
  const number = (value: unknown, fallback: number, lo: number, hi: number) =>
    typeof value === "number" && Number.isFinite(value) ? clamp(Math.round(value), lo, hi) : fallback;
  return {
    accent: typeof source.accent === "string" && HEX.test(source.accent) ? source.accent.toLowerCase() : null,
    surface: typeof source.surface === "string" && HEX.test(source.surface) ? source.surface.toLowerCase() : null,
    backgroundDim: number(source.backgroundDim, DEFAULT_CUSTOM_THEME.backgroundDim, 0, 90),
    backgroundBlur: number(source.backgroundBlur, DEFAULT_CUSTOM_THEME.backgroundBlur, 0, 30),
    panelOpacity: number(source.panelOpacity, DEFAULT_CUSTOM_THEME.panelOpacity, 40, 100),
  };
}

/* ---------------------------------------------------------------- colour maths -------- */

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  return [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

const NEAR_BLACK: Rgb = [20, 18, 15];
const WHITE: Rgb = [255, 255, 255];

/** Text colour that stays readable on `bg`: whichever of near-black and white contrasts more. */
function readableOn(bg: Rgb): string {
  const L = luminance(bg);
  const withWhite = 1.05 / (L + 0.05);
  const withDark = (L + 0.05) / (luminance(NEAR_BLACK) + 0.05);
  return rgbToHex(withDark >= withWhite ? NEAR_BLACK : WHITE);
}

function applyColours(settings: CustomThemeSettings): void {
  const root = document.documentElement;
  const style = root.style;

  if (settings.accent) {
    const dark = hexToRgb(settings.accent);
    /* On a light surface a pale accent has no contrast, so light mode uses a deepened copy. */
    const light = mix(dark, [0, 0, 0], luminance(dark) > 0.3 ? 0.42 : 0.12);
    style.setProperty("--custom-accent", rgbToHex(dark));
    style.setProperty("--custom-accent-fg", readableOn(dark));
    style.setProperty("--custom-accent-light", rgbToHex(light));
    style.setProperty("--custom-accent-light-fg", readableOn(light));
    root.setAttribute("data-custom-accent", "");
  } else {
    root.removeAttribute("data-custom-accent");
    for (const name of ["", "-fg", "-light", "-light-fg"]) style.removeProperty(`--custom-accent${name}`);
  }

  if (settings.surface) {
    const base = hexToRgb(settings.surface);
    const [h, s, l] = rgbToHsl(base);
    /*
     * Dark mode honours the pick but is held dark: the palette's text is near-white, and a
     * mid-tone surface would quietly fail contrast everywhere at once. Light mode keeps the hue
     * and drops to a pale tint for the same reason in reverse.
     */
    const dBg = hslToRgb(h, Math.min(s, 0.6), clamp(l, 0.04, 0.2));
    const dCard = mix(dBg, WHITE, 0.09);
    const dPopover = mix(dBg, WHITE, 0.05);
    const dMuted = mix(dBg, WHITE, 0.075);
    const lBg = hslToRgb(h, Math.min(s, 0.45) * 0.55, 0.95);
    const lMuted = hslToRgb(h, Math.min(s, 0.45) * 0.55, 0.9);
    const tokens: Record<string, string> = {
      "--cs-d-bg": rgbToHex(dBg),
      "--cs-d-card": rgbToHex(dCard),
      "--cs-d-popover": rgbToHex(dPopover),
      "--cs-d-muted": rgbToHex(dMuted),
      "--cs-l-bg": rgbToHex(lBg),
      "--cs-l-card": "#ffffff",
      "--cs-l-muted": rgbToHex(lMuted),
    };
    for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
    root.setAttribute("data-custom-surface", "");
  } else {
    root.removeAttribute("data-custom-surface");
    for (const name of ["d-bg", "d-card", "d-popover", "d-muted", "l-bg", "l-card", "l-muted"]) {
      style.removeProperty(`--cs-${name}`);
    }
  }

  style.setProperty("--custom-bg-dim", String(settings.backgroundDim));
  style.setProperty("--custom-bg-blur", `${settings.backgroundBlur}px`);
  style.setProperty("--custom-panel-opacity", String(settings.panelOpacity));
}

/* ------------------------------------------------------------- background image ------ */

let objectUrl: string | null = null;
let hasBackground = false;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function dbRun<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

function showBackground(blob: Blob | null): void {
  const root = document.documentElement;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  if (blob) {
    objectUrl = URL.createObjectURL(blob);
    root.style.setProperty("--custom-bg-image", `url("${objectUrl}")`);
    root.setAttribute("data-custom-bg", "");
  } else {
    root.style.removeProperty("--custom-bg-image");
    root.removeAttribute("data-custom-bg");
  }
  hasBackground = Boolean(blob);
}

/** Only the main window paints the image; the mini player keeps its own transparent surface. */
let paintBackground = true;

async function loadBackground(): Promise<void> {
  if (!paintBackground) return;
  try {
    const blob = await dbRun<Blob | undefined>("readonly", (store) => store.get(BACKGROUND_KEY));
    showBackground(blob ?? null);
  } catch {
    showBackground(null);
  }
  emit();
}

export async function setBackgroundImage(file: File): Promise<void> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image or GIF file.");
  if (file.size > MAX_BACKGROUND_BYTES) {
    throw new Error(`That file is ${(file.size / 1048576).toFixed(0)} MB. Backgrounds can be up to ${MAX_BACKGROUND_BYTES / 1048576} MB.`);
  }
  await dbRun("readwrite", (store) => store.put(file, BACKGROUND_KEY));
  showBackground(file);
  // Other windows (the mini player) have nothing to repaint, but this nudges any listener.
  localStorage.setItem(`${STORAGE_KEY}.bg`, String(Date.now()));
  emit();
}

export async function removeBackgroundImage(): Promise<void> {
  try {
    await dbRun("readwrite", (store) => store.delete(BACKGROUND_KEY));
  } catch {
    // Nothing stored is the state we wanted anyway.
  }
  showBackground(null);
  localStorage.setItem(`${STORAGE_KEY}.bg`, String(Date.now()));
  emit();
}

export function getBackgroundObjectUrl(): string | null {
  return objectUrl;
}

/* ---------------------------------------------------------------- store ------------- */

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cached: CustomThemeSettings = DEFAULT_CUSTOM_THEME;

function emit(): void {
  for (const listener of listeners) listener();
}

export function readCustomTheme(): CustomThemeSettings {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Falls through to defaults.
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    cached = raw ? normalize(JSON.parse(raw)) : DEFAULT_CUSTOM_THEME;
  } catch {
    cached = DEFAULT_CUSTOM_THEME;
  }
  return cached;
}

/** Before React mounts, next to applyPalette, so the first paint already has the user's look. */
export function applyCustomTheme(options: { background?: boolean } = {}): void {
  paintBackground = options.background ?? true;
  applyColours(readCustomTheme());
  void loadBackground();
}

export function updateCustomTheme(patch: Partial<CustomThemeSettings>): void {
  const next = normalize({ ...readCustomTheme(), ...patch });
  const serialised = JSON.stringify(next);
  try {
    localStorage.setItem(STORAGE_KEY, serialised);
  } catch {
    // The durable write below still keeps it.
  }
  applyColours(next);
  void setAppSetting(STORAGE_KEY, next);
  emit();
}

export async function resetCustomTheme(): Promise<void> {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Same as above.
  }
  applyColours(DEFAULT_CUSTOM_THEME);
  void setAppSetting(STORAGE_KEY, DEFAULT_CUSTOM_THEME);
  await removeBackgroundImage();
}

export async function hydrateCustomTheme(): Promise<void> {
  const stored = await getAppSetting<unknown>(STORAGE_KEY);
  if (stored && !localStorage.getItem(STORAGE_KEY)) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalize(stored)));
    } catch {
      // The apply below still uses the durable value.
    }
  }
  applyColours(readCustomTheme());
  emit();
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== `${STORAGE_KEY}.bg`) return;
    applyColours(readCustomTheme());
    if (event.key === `${STORAGE_KEY}.bg`) void loadBackground();
    callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

export function useCustomTheme(): CustomThemeSettings {
  return useSyncExternalStore(subscribe, readCustomTheme, () => DEFAULT_CUSTOM_THEME);
}

/** Re-renders when a background is added or removed, which the settings object does not carry. */
export function useHasBackground(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hasBackground,
    () => false,
  );
}
