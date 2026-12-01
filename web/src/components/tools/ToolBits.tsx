"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { trackEvent } from "@/lib/consent";
import { save } from "@/lib/pixel-icon-render";

/**
 * Where visitors give a tool their files: click to choose, drop them on it, or paste a picture. Files never leave
 * the browser.
 */
export function Dropzone({
  accept,
  multiple = false,
  label,
  hint,
  onFiles,
  example,
}: {
  accept: string;
  multiple?: boolean;
  label: string;
  hint: string;
  onFiles: (files: File[]) => void;
  /** A button that loads a sample, so people can see the tool work before they have a file at hand. */
  example?: { label: string; load: () => void };
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const id = useId();
  const take = (list: FileList | null | undefined) => {
    const files = [...(list ?? [])].filter((f) => f.type.startsWith("image/") || /\.(png|gif|jpe?g|webp|bmp)$/i.test(f.name));
    if (files.length) onFiles(multiple ? files : files.slice(0, 1));
  };
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      take(e.clipboardData?.files);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });
  return (
    <div
      className={`tool-drop${over ? " over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files);
      }}
    >
      <input
        ref={input}
        id={id}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
      <label htmlFor={id} className="button primary">
        {label}
      </label>
      <p>{hint}</p>
      {example ? (
        <button type="button" className="tool-link" onClick={example.load}>
          {example.label}
        </button>
      ) : null}
    </div>
  );
}

/** A picture shown at the largest whole-number zoom that fits its box (at least 1), crisp, on a checkerboard. */
export function Preview({ image, max = 420, label }: { image: ImageData | null; max?: number; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const zoom = image ? Math.max(1, Math.floor(max / Math.max(image.width, image.height))) : 1;
  const big = image ? Math.max(image.width, image.height) > max : false;
  useEffect(() => {
    const c = ref.current;
    if (!c || !image) return;
    c.width = image.width;
    c.height = image.height;
    c.getContext("2d")!.putImageData(image, 0, 0);
  }, [image]);
  if (!image) return <div className="tool-preview empty" />;
  const scale = big ? max / Math.max(image.width, image.height) : zoom;
  return (
    <figure className="tool-preview">
      <div className="tool-checker">
        <canvas
          ref={ref}
          role="img"
          aria-label={label}
          className="pixel"
          style={{ width: Math.round(image.width * scale), height: Math.round(image.height * scale) }}
        />
      </div>
      <figcaption>
        {image.width} × {image.height} px{big ? "" : zoom > 1 ? ` · shown at ${zoom}×` : ""}
      </figcaption>
    </figure>
  );
}

/** A labelled control row. */
export function Field({ label, children, note }: { label: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="tool-field">
      <span className="tool-label">{label}</span>
      <div className="tool-control">{children}</div>
      {note ? <p className="tool-note">{note}</p> : null}
    </div>
  );
}

export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="seg tool-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Saves the result as an .openpixel file: the app opens it ready to edit (the installers register the file type).
 * With a `problem` (too big for the app, say) the button is off and the reason shows instead.
 */
export function OpenInOpenPixel({
  tool,
  make,
  file,
  problem,
}: {
  tool: string;
  make: () => string | Promise<string>;
  file: string;
  problem?: string | null;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="tool-open">
      <button
        type="button"
        className="button primary"
        disabled={Boolean(problem) || busy}
        onClick={async () => {
          setBusy(true);
          try {
            save(await make(), `${file}.openpixel`, "application/x-openpixel");
            trackEvent("tool_open_in_app", { tool });
          } finally {
            setBusy(false);
          }
        }}
      >
        Open in OpenPixel
      </button>
      <p className="tool-note">
        {problem ?? (
          <>
            Saves an <code>.openpixel</code> file that opens in the app, ready to edit or hand to an agent. No app yet?{" "}
            <Link href="/downloads">Get OpenPixel free</Link> for Mac, Windows or Linux.
          </>
        )}
      </p>
    </div>
  );
}

/** A plain download button for a result, counted per tool and format. */
export function SaveButton({
  tool,
  format,
  label,
  make,
  file,
  type,
}: {
  tool: string;
  format: string;
  label: string;
  make: () => Blob | string | Promise<Blob | string>;
  file: string;
  type?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          save(await make(), file, type);
          trackEvent("tool_download", { tool, format });
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </button>
  );
}

/** Runs heavy work after the browser has painted, so sliders stay smooth. */
export function useLater<T>(work: () => T | null, deps: unknown[]): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      try {
        const v = work();
        if (live) setValue(v);
      } catch (e) {
        console.error(e);
        if (live) setValue(null);
      }
    }, 30);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}
