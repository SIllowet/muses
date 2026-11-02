import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { RangeSlider } from "@/components/motion/range-slider";
import {
  ACCENT_PRESETS,
  MAX_BACKGROUND_BYTES,
  getBackgroundObjectUrl,
  removeBackgroundImage,
  resetCustomTheme,
  setBackgroundImage,
  updateCustomTheme,
  useCustomTheme,
  useHasBackground,
} from "../settings/customTheme";

const SWATCH =
  "size-8 shrink-0 rounded-full transition-transform active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card";

const GHOST_BUTTON =
  "rounded-full bg-background/50 px-3.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

/**
 * Personal look, under the palette picker on Settings → Appearance.
 *
 * Everything here is optional and additive: a colour left on "Palette default" falls through
 * to whatever the chosen palette says, so this never fights the palette picker above it.
 */
export function CustomizePanel() {
  const theme = useCustomTheme();
  const hasBackground = useHasBackground();
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const previewUrl = hasBackground ? getBackgroundObjectUrl() : null;
  const hasAnyCustomisation = Boolean(theme.accent || theme.surface || hasBackground);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await setBackgroundImage(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not use that file.");
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-6 pt-2">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground">Make it yours</h3>
          <p className="text-xs text-muted-foreground">
            Pick your own colours and a background. Anything you leave alone follows the palette.
          </p>
        </div>
        <button
          type="button"
          className={cn(GHOST_BUTTON, "shrink-0")}
          disabled={!hasAnyCustomisation}
          onClick={() => {
            setError(null);
            void resetCustomTheme();
          }}
        >
          Reset
        </button>
      </div>

      {/* Accent ------------------------------------------------------------------------- */}
      <div className="flex flex-col gap-2.5" role="group" aria-labelledby="custom-accent-title">
        <div className="flex items-baseline justify-between gap-3">
          <span id="custom-accent-title" className="text-sm font-medium text-foreground">
            Accent colour
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {theme.accent ? theme.accent.toUpperCase() : "Palette default"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            aria-label="Use the palette's accent"
            aria-pressed={!theme.accent}
            onClick={() => updateCustomTheme({ accent: null })}
            className={cn(
              SWATCH,
              "grid place-items-center bg-background/60 text-xs font-semibold text-muted-foreground",
              !theme.accent && "ring-2 ring-primary ring-offset-2 ring-offset-card",
            )}
          >
            Auto
          </button>
          {ACCENT_PRESETS.map((preset) => {
            const isActive = theme.accent === preset.value;
            return (
              <button
                key={preset.value}
                type="button"
                aria-label={preset.label}
                aria-pressed={isActive}
                title={preset.label}
                onClick={() => updateCustomTheme({ accent: preset.value })}
                className={cn(SWATCH, isActive && "ring-2 ring-foreground ring-offset-2 ring-offset-card")}
                style={{ background: preset.value }}
              />
            );
          })}
          <label
            className={cn(
              SWATCH,
              "relative grid cursor-pointer place-items-center overflow-hidden bg-[conic-gradient(from_0deg,#e58a9f,#f0c86f,#8fbf9f,#7fb4e6,#b79af2,#e58a9f)]",
              theme.accent && !ACCENT_PRESETS.some((p) => p.value === theme.accent) &&
                "ring-2 ring-foreground ring-offset-2 ring-offset-card",
            )}
            title="Any colour"
          >
            <span className="sr-only">Pick any accent colour</span>
            <input
              type="color"
              value={theme.accent ?? "#d7b46a"}
              onChange={(event) => updateCustomTheme({ accent: event.target.value })}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
          </label>
        </div>
      </div>

      {/* Surface ------------------------------------------------------------------------ */}
      <div className="flex flex-col gap-2.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium text-foreground">Surface colour</span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {theme.surface ? theme.surface.toUpperCase() : "Palette default"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative flex cursor-pointer items-center gap-2.5 rounded-full bg-background/50 py-1.5 pl-1.5 pr-3.5 text-sm font-medium text-foreground transition-colors hover:bg-background focus-within:ring-2 focus-within:ring-ring">
            <span
              className="size-6 rounded-full ring-1 ring-foreground/15"
              style={{ background: theme.surface ?? "var(--color-background)" }}
              aria-hidden="true"
            />
            Choose colour
            <input
              type="color"
              value={theme.surface ?? "#1b1813"}
              onChange={(event) => updateCustomTheme({ surface: event.target.value })}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              aria-label="Surface colour"
            />
          </label>
          {theme.surface && (
            <button type="button" className={GHOST_BUTTON} onClick={() => updateCustomTheme({ surface: null })}>
              Use palette default
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Sets the window and its cards. Dark mode keeps it dark and light mode keeps it pale, so text stays readable.
        </p>
      </div>

      {/* Background --------------------------------------------------------------------- */}
      <div className="flex flex-col gap-3">
        <span className="text-sm font-medium text-foreground">Background image</span>
        <div className="flex items-center gap-4">
          <div
            className="grid h-16 w-28 shrink-0 place-items-center overflow-hidden rounded-xl bg-background/50 text-xs text-muted-foreground"
            aria-hidden="true"
          >
            {previewUrl ? (
              <img src={previewUrl} alt="" className="size-full object-cover" />
            ) : (
              "None"
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={GHOST_BUTTON} disabled={busy} onClick={() => fileInput.current?.click()}>
              {busy ? "Loading..." : hasBackground ? "Change image" : "Choose image or GIF"}
            </button>
            {hasBackground && (
              <button type="button" className={GHOST_BUTTON} onClick={() => void removeBackgroundImage()}>
                Remove
              </button>
            )}
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/apng"
              className="hidden"
              onChange={(event) => void pickFile(event.target.files?.[0])}
            />
          </div>
        </div>
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            PNG, JPG, WebP or an animated GIF, up to {MAX_BACKGROUND_BYTES / 1048576} MB. Large GIFs use more memory, and
            Potato PC mode turns the background off.
          </p>
        )}

        <fieldset
          disabled={!hasBackground}
          className={cn("flex flex-col gap-4 border-0 p-0 transition-opacity", !hasBackground && "opacity-45")}
        >
          <SliderRow
            label="Darken"
            valueLabel={`${theme.backgroundDim}%`}
            value={theme.backgroundDim}
            min={0}
            max={90}
            onChange={(backgroundDim) => updateCustomTheme({ backgroundDim })}
          />
          <SliderRow
            label="Blur"
            valueLabel={`${theme.backgroundBlur}px`}
            value={theme.backgroundBlur}
            min={0}
            max={30}
            onChange={(backgroundBlur) => updateCustomTheme({ backgroundBlur })}
          />
          <SliderRow
            label="Content panel"
            valueLabel={`${theme.panelOpacity}%`}
            value={theme.panelOpacity}
            min={40}
            max={100}
            onChange={(panelOpacity) => updateCustomTheme({ panelOpacity })}
          />
        </fieldset>
      </div>
    </div>
  );
}

function SliderRow({
  label,
  valueLabel,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  valueLabel: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_3rem] items-center gap-3">
      <span className="text-sm text-foreground">{label}</span>
      <RangeSlider
        value={value}
        min={min}
        max={max}
        step={1}
        showTicks={false}
        onValueChange={onChange}
        aria-label={label}
      />
      <span className="text-right text-xs tabular-nums text-muted-foreground">{valueLabel}</span>
    </div>
  );
}
