"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActionButton, ColorField, Switch } from "@/components/IconLibrary";
import PixelText from "@/components/PixelText";
import { Seg } from "@/components/tools/ToolBits";
import { copyText } from "@/lib/copy";
import { trackEvent } from "@/lib/consent";
import { save } from "@/lib/pixel-icon-render";
import {
  CHAR_SETS,
  FAMILY_NAME,
  GRID,
  characters,
  codepoint,
  compose,
  fontFile,
  setOf,
  textPaths,
  toSvg,
  type CharSet,
  type Family,
  type FontData,
  type Fonts,
  type Masks,
  type TextPaths,
} from "@/lib/pixel-font";

/**
 * The pixel font library, laid out like the icon library: the customizer and the character sets at the side, a
 * sample you type at the top, then every character; one opens in the drawer to copy or download. Colours change
 * through the pixel icons' CSS variables, so recolouring every tile is one style change and no redraw.
 *
 * Events: pixel_font_download (ttf, zip, png, svg, openpixel) and pixel_font_copy (character, svg).
 */

type Style = { family: Family; color: string; outline: string; border: boolean; size: number };

const DEFAULT: Style = { family: "sans", color: "#ffffff", outline: "#000000", border: true, size: 64 };
const SIZES = [32, 64, 96, 128, 160, 192, 224, 256];
const COLORS = ["#ffffff", "#ff4a1c", "#ffc425", "#3ddc84", "#4cc9f0", "#b388ff"];
const SAMPLE = "The quick brown fox jumps over the lazy dog";

const props = (s: Style) => ({ family: s.family, style: s.border ? "border" : "regular", size: String(s.size) });

/** The current choices in the address, so a link opens the same view. */
function writeUrl(family: Family, set: CharSet | null, char: string | null) {
  const p = new URLSearchParams();
  if (family !== "sans") p.set("family", family);
  if (set) p.set("set", set);
  if (char) p.set("char", char);
  const s = p.toString();
  window.history.replaceState(null, "", s ? `?${s}` : window.location.pathname);
}

async function pngBlob(m: Masks, style: Style, scale: number): Promise<Blob> {
  const c = document.createElement("canvas");
  c.width = m.W * scale;
  c.height = m.H * scale;
  const ctx = c.getContext("2d")!;
  const paint = (mask: Uint8Array, color: string) => {
    ctx.fillStyle = color;
    for (let y = 0; y < m.H; y++)
      for (let x = 0; x < m.W; x++) if (mask[y * m.W + x]) ctx.fillRect(x * scale, y * scale, scale, scale);
  };
  if (style.border) paint(m.ring, style.outline);
  paint(m.fill, style.color);
  return new Promise((r, no) => c.toBlob((b) => (b ? r(b) : no(new Error("no PNG"))), "image/png"));
}

function Customizer({ style, set }: { style: Style; set: (s: Partial<Style>) => void }) {
  const changed = JSON.stringify(style) !== JSON.stringify(DEFAULT);
  const [folded, setFolded] = useState(true);
  return (
    <section className="il-card il-custom" aria-labelledby="fl-custom" data-folded={folded ? "" : undefined}>
      <div className="il-card-head">
        <h2 id="fl-custom">
          <button type="button" className="il-fold" aria-expanded={!folded} onClick={() => setFolded((f) => !f)}>
            Customizer
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <span className="il-fold-label">Customizer</span>
        </h2>
        <button
          type="button"
          className="il-reset"
          onClick={() => set(DEFAULT)}
          disabled={!changed}
          aria-label="Reset the customizer"
        >
          Reset
        </button>
      </div>

      <div className="il-custom-body">
        <div className="fl-family">
          <Seg<Family>
            label="Font"
            value={style.family}
            onChange={(family) => set({ family })}
            options={[
              { id: "sans", label: "Sans" },
              { id: "serif", label: "Serif" },
            ]}
          />
        </div>
        <div className="il-field">
          <span className="il-label">Color</span>
          <ColorField label="Letters" value={style.color} onChange={(color) => set({ color })} />
        </div>
        <div className="il-swatches" role="group" aria-label="Letter colour presets">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className="il-swatch"
              style={{ background: c }}
              aria-label={`Letter colour ${c}`}
              aria-pressed={style.color === c}
              onClick={() => set({ color: c })}
            />
          ))}
        </div>
        <div className="il-field">
          <span className="il-label">Border</span>
          <ColorField
            label="Border"
            value={style.outline}
            disabled={!style.border}
            onChange={(outline) => set({ outline })}
          />
          <Switch on={style.border} label="Show the border" onChange={(border) => set({ border })} />
        </div>
        <div className="il-field il-size">
          <label className="il-label" htmlFor="fl-size">
            Size
          </label>
          <output htmlFor="fl-size">
            {style.size}px <span>{style.size / GRID}×</span>
          </output>
          <input
            id="fl-size"
            type="range"
            min={0}
            max={SIZES.length - 1}
            step={1}
            value={Math.max(0, SIZES.indexOf(style.size))}
            aria-valuetext={`${style.size} pixels`}
            onChange={(e) => set({ size: SIZES[Number(e.target.value)] })}
          />
        </div>
      </div>
    </section>
  );
}

/** One character in the grid. Memoised, so picking one re-renders two tiles rather than all of them. */
const Tile = memo(function Tile({
  ch,
  paths,
  scale,
  pressed,
  onPick,
}: {
  ch: string;
  paths: TextPaths;
  scale: number;
  pressed: boolean;
  onPick: (ch: string) => void;
}) {
  return (
    <button
      type="button"
      className="il-tile fl-tile"
      aria-pressed={pressed}
      aria-label={`${ch} ${codepoint(ch)}`}
      onClick={() => onPick(ch)}
    >
      <PixelText paths={paths} scale={scale} />
      <span className="il-name" aria-hidden="true">
        {codepoint(ch)}
      </span>
    </button>
  );
});

function Detail({
  ch,
  font,
  style,
  onClose,
  onSet,
}: {
  ch: string | null;
  font: FontData | null;
  style: Style;
  onClose: () => void;
  onSet: (id: CharSet) => void;
}) {
  // Keep showing the last character while the drawer slides away.
  const [last, setLast] = useState<string | null>(ch);
  if (ch && ch !== last) setLast(ch);
  const shown = ch ?? last;
  const scale = style.size / GRID;
  const masks = useMemo(() => (font && shown ? compose(font, shown, style.border) : null), [font, shown, style.border]);
  const paths = useMemo(() => (font && shown ? textPaths(font, shown) : null), [font, shown]);
  const set = shown ? CHAR_SETS.find((s) => s.id === setOf(shown)) : null;
  const ev = (name: string, format: string) => () =>
    shown && trackEvent(name, { char: codepoint(shown), format, ...props(style) });

  return (
    <aside
      className="il-drawer"
      data-open={ch ? "" : undefined}
      aria-hidden={ch ? undefined : true}
      inert={!ch}
      aria-label={shown ? `${shown} in ${FAMILY_NAME[style.family]}` : undefined}
    >
      {shown && paths && masks ? (
        <div className="il-drawer-inner">
          <div className="il-preview fl-preview">
            <PixelText
              paths={paths}
              scale={Math.max(1, Math.min(4, Math.floor(160 / paths.h)))}
              label={`${shown}, ${FAMILY_NAME[style.family]}`}
            />
          </div>
          <div className="il-info">
            <h2>
              {shown} <span className="fl-cp">{codepoint(shown)}</span>
            </h2>
            <div className="il-cats">
              {set ? (
                <button type="button" className="il-tag" onClick={() => onSet(set.id)}>
                  {set.title}
                </button>
              ) : null}
            </div>
            <p className="il-tags">{font?.names?.[shown]}</p>
          </div>
          <div className="il-actions">
            <div className="il-group">
              <span>Copy</span>
              <ActionButton
                label="Character"
                name="Copy the character"
                action={() => copyText(shown)}
                onDone={ev("pixel_font_copy", "character")}
              />
              <ActionButton
                label="SVG"
                name="Copy SVG"
                action={() => copyText(toSvg(masks, style.color, style.border ? style.outline : null, scale))}
                onDone={ev("pixel_font_copy", "svg")}
              />
            </div>
            <div className="il-group">
              <span>Download</span>
              <ActionButton
                label="SVG"
                name="Download SVG"
                done="Saved"
                action={() =>
                  save(
                    toSvg(masks, style.color, style.border ? style.outline : null, scale),
                    `${codepoint(shown)}.svg`,
                    "image/svg+xml",
                  )
                }
                onDone={ev("pixel_font_download", "svg")}
              />
              <ActionButton
                label={`PNG ${style.size}px`}
                name={`Download PNG, ${style.size} pixels to the em`}
                done="Saved"
                action={async () => save(await pngBlob(masks, style, scale), `${codepoint(shown)}.png`)}
                onDone={ev("pixel_font_download", "png")}
              />
            </div>
          </div>
          <button type="button" className="il-close" onClick={onClose} aria-label="Close">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      ) : null}
    </aside>
  );
}

export default function FontLibrary() {
  const [fonts, setFonts] = useState<Fonts | null>(null);
  const [failed, setFailed] = useState(false);
  const [style, setStyle] = useState<Style>(DEFAULT);
  const [set, setSet] = useState<CharSet | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [sample, setSample] = useState(SAMPLE);

  // The view in the address (?family=serif&set=upper&char=A), read once.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const family = p.get("family") === "serif" ? "serif" : "sans";
    const s = CHAR_SETS.find((c) => c.id === p.get("set"))?.id ?? null;
    /* eslint-disable react-hooks/set-state-in-effect -- the address is only known in the browser */
    setStyle((st) => ({ ...st, family }));
    setSet(s);
    setSelected(p.get("char"));
    /* eslint-enable react-hooks/set-state-in-effect */
    fetch("/fonts/glyphs.json")
      .then((r) => r.json())
      .then(setFonts)
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    writeUrl(style.family, set, selected);
  }, [style.family, set, selected]);

  const font = fonts?.[style.family] ?? null;
  const scale = style.size / GRID;
  const all = useMemo(() => (font ? characters(font) : []), [font]);
  const counts = useMemo(
    () => Object.fromEntries(CHAR_SETS.map((s) => [s.id, all.filter((c) => setOf(c) === s.id).length])),
    [all],
  );
  const shown = useMemo(() => (set ? all.filter((c) => setOf(c) === set) : all), [all, set]);
  const tiles = useMemo(
    () => (font ? new Map(all.map((c) => [c, textPaths(font, c)])) : new Map<string, TextPaths>()),
    [font, all],
  );
  const lineH = font ? font.ascent + font.descent + 2 : 43;

  // The sample at the chosen size, or the largest whole-number size that fits its card.
  const sampleBox = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = sampleBox.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setRoom(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const samplePaths = useMemo(() => (font ? textPaths(font, sample || " ") : null), [font, sample]);
  const sampleScale = samplePaths && room ? Math.max(1, Math.min(scale, Math.floor(room / samplePaths.w))) : scale;
  const sampleMasks = useMemo(
    () => (font ? compose(font, sample || " ", style.border) : null),
    [font, sample, style.border],
  );

  const update = (s: Partial<Style>) => setStyle((st) => ({ ...st, ...s }));

  // Like the icon library: opening a character and choosing a set count at once; the customizer and the sample count
  // once they settle (dragging a colour picker would otherwise send dozens). The sample's text is never sent, only
  // its length: people type names and other things of their own there.
  const selectedNow = useRef(selected);
  useEffect(() => {
    selectedNow.current = selected;
  }, [selected]);
  const familyNow = useRef(style.family);
  useEffect(() => {
    familyNow.current = style.family;
  }, [style.family]);
  const pick = useCallback((ch: string) => {
    const open = selectedNow.current !== ch;
    if (open) trackEvent("pixel_font_open", { char: codepoint(ch), set: setOf(ch), family: familyNow.current });
    setSelected(open ? ch : null);
  }, []);
  const pickSet = (id: CharSet | null, from = "sidebar") => {
    if (id !== set) trackEvent("pixel_font_set_select", { set: id ?? "all", location: from, family: style.family });
    setSet(id);
  };

  const styleSeen = useRef<string | null>(null);
  useEffect(() => {
    if (!fonts) return;
    const key = JSON.stringify(style);
    if (styleSeen.current === null) {
      styleSeen.current = key; // the starting look (from the address) is not a change
      return;
    }
    if (key === styleSeen.current) return;
    const t = window.setTimeout(() => {
      styleSeen.current = key;
      trackEvent("pixel_font_customize", {
        ...props(style),
        color: style.color,
        custom_style:
          style.color !== DEFAULT.color || style.outline !== DEFAULT.outline || !style.border ? "yes" : "no",
      });
    }, 1000);
    return () => window.clearTimeout(t);
  }, [style, fonts]);

  const sampleSeen = useRef(SAMPLE);
  useEffect(() => {
    const text = sample.trim();
    if (!fonts || text.length < 2 || text === sampleSeen.current) return;
    const t = window.setTimeout(() => {
      sampleSeen.current = text;
      trackEvent("pixel_font_sample", { chars: String(text.length), family: style.family });
    }, 1500);
    return () => window.clearTimeout(t);
  }, [sample, fonts, style.family]);
  const current = selected && font?.glyphs[selected] ? selected : null;
  const setTitle = CHAR_SETS.find((s) => s.id === set)?.title;
  const file = fontFile(style.family, style.border);

  const vars = {
    "--pi-stroke": style.color,
    "--pi-outline": style.outline,
    "--pi-size": `${lineH * scale}px`,
  } as React.CSSProperties;

  return (
    <div
      className="il fl wrap-wide"
      style={vars}
      data-pi-border={style.border ? undefined : "off"}
      data-drawer={current ? "open" : undefined}
    >
      <aside className="il-side">
        <Customizer style={style} set={update} />
        <nav className="il-card il-categories" aria-label="Character sets">
          <h2>Characters</h2>
          <ul>
            <li>
              <button type="button" aria-current={set === null ? "true" : undefined} onClick={() => pickSet(null)}>
                All characters <span>{all.length || ""}</span>
              </button>
            </li>
            {CHAR_SETS.map((s) => (
              <li key={s.id}>
                <button type="button" aria-current={set === s.id ? "true" : undefined} onClick={() => pickSet(s.id)}>
                  {s.title} <span>{counts[s.id] || ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <section className="il-main" aria-label="Characters">
        <div className="il-bar">
          <label className="x-search il-search">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 7V4h16v3" />
              <path d="M9 20h6" />
              <path d="M12 4v16" />
            </svg>
            <input
              type="text"
              placeholder="Type a sample"
              aria-label="Sample text"
              autoComplete="off"
              spellCheck={false}
              maxLength={200}
              value={sample}
              onChange={(e) => setSample(e.target.value)}
            />
          </label>
          <a
            className="button fl-get"
            href={`/fonts/${file}.ttf`}
            download
            onClick={() => trackEvent("pixel_font_download", { format: "ttf", ...props(style) })}
          >
            Download {FAMILY_NAME[style.family]}
            {style.border ? " Border" : ""}
          </a>
        </div>

        <div className="il-card fl-sample">
          <div className="fl-sample-art pi-canvas" ref={sampleBox}>
            {samplePaths ? (
              <PixelText paths={samplePaths} scale={sampleScale} label={sample} />
            ) : (
              <span className="fl-wait">Loading the fonts…</span>
            )}
          </div>
          <div className="fl-sample-bar">
            <span>
              {FAMILY_NAME[style.family]}
              {style.border ? " Border" : ""} · {style.size}px
              {sampleScale < scale ? ` · shown at ${sampleScale * GRID}px to fit` : ""}
            </span>
            {sampleMasks ? (
              <span className="fl-sample-actions">
                <ActionButton
                  label="Copy SVG"
                  name="Copy the sample as SVG"
                  action={() => copyText(toSvg(sampleMasks, style.color, style.border ? style.outline : null, scale))}
                  onDone={() => trackEvent("pixel_font_copy", { format: "svg", char: "sample", ...props(style) })}
                />
                <ActionButton
                  label={`PNG ${style.size}px`}
                  name="Download the sample as PNG"
                  done="Saved"
                  action={async () =>
                    save(await pngBlob(sampleMasks, style, scale), `${file.toLowerCase()}-sample.png`)
                  }
                  onDone={() => trackEvent("pixel_font_download", { format: "png", char: "sample", ...props(style) })}
                />
              </span>
            ) : null}
          </div>
        </div>

        <p className="il-count" aria-live="polite">
          {font ? (
            <>
              {shown.length} characters{setTitle ? <> in {setTitle}</> : null}
              {setTitle ? (
                <button type="button" className="il-clear" onClick={() => pickSet(null, "clear")}>
                  Show all characters
                </button>
              ) : null}
            </>
          ) : failed ? (
            "The fonts didn't load. Reload the page to try again."
          ) : (
            "Loading the characters…"
          )}
        </p>

        <div className="il-grid" aria-busy={!font}>
          <div className="il-grid-rows">
            {shown.map((ch) => (
              <Tile key={ch} ch={ch} paths={tiles.get(ch)!} scale={scale} pressed={ch === current} onPick={pick} />
            ))}
          </div>
        </div>
      </section>

      <Detail
        ch={current}
        font={font}
        style={style}
        onClose={() => setSelected(null)}
        onSet={(id) => {
          pickSet(id, "character_details");
          setSelected(null);
        }}
      />
    </div>
  );
}
