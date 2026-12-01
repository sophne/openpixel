"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { trackEvent } from "@/lib/consent";
import { save } from "@/lib/pixel-icon-render";

/** How a picture reached a tool. */
export type FileSource = "picker" | "drop" | "paste";

/**
 * Takes pictures from a file picker, a drop on `dropProps`' element, or a paste anywhere on the page. Files never
 * leave the browser. Render `input` once; `open()` shows the picker.
 */
export function useImageFiles({
  accept,
  multiple = false,
  onFiles,
}: {
  accept: string;
  multiple?: boolean;
  onFiles: (files: File[], source: FileSource) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const take = (list: FileList | null | undefined, source: FileSource) => {
    const files = [...(list ?? [])].filter(
      (f) => f.type.startsWith("image/") || /\.(png|gif|jpe?g|webp|bmp)$/i.test(f.name),
    );
    if (files.length) onFiles(multiple ? files : files.slice(0, 1), source);
  };
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      take(e.clipboardData?.files, "paste");
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });
  return {
    over,
    open: () => ref.current?.click(),
    dropProps: {
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        setOver(true);
      },
      // Leaving for a child of the drop area is not leaving it.
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setOver(false);
        take(e.dataTransfer.files, "drop");
      },
    },
    input: (
      <input
        ref={ref}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          take(e.target.files, "picker");
          e.target.value = "";
        }}
      />
    ),
  };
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
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}>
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
  compact = false,
  onSaved,
}: {
  tool: string;
  make: () => string | Promise<string>;
  file: string;
  problem?: string | null;
  /** A secondary button with a one-line note, for a tool's side panel. */
  compact?: boolean;
  /** Counts the save the tool's own way, in place of the shared tool_open_in_app event. */
  onSaved?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={`tool-open${compact ? " compact" : ""}`}>
      <button
        type="button"
        className={compact ? "button" : "button primary"}
        disabled={Boolean(problem) || busy}
        onClick={async () => {
          setBusy(true);
          try {
            save(await make(), `${file}.openpixel`, "application/x-openpixel");
            if (onSaved) onSaved();
            else trackEvent("tool_open_in_app", { tool });
          } finally {
            setBusy(false);
          }
        }}
      >
        Open in OpenPixel
      </button>
      <p className="tool-note">
        {problem ??
          (compact ? (
            <>
              Opens in the <Link href="/downloads">free app</Link>, ready to edit.
            </>
          ) : (
            <>
              Saves an <code>.openpixel</code> file that opens in the app, ready to edit or hand to an agent. No app
              yet? <Link href="/downloads">Get OpenPixel free</Link> for Mac, Windows or Linux.
            </>
          ))}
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
  className = "button",
  onSaved,
}: {
  tool: string;
  format: string;
  label: string;
  make: () => Blob | string | Promise<Blob | string>;
  file: string;
  type?: string;
  className?: string;
  /** Counts the save the tool's own way, in place of the shared tool_download event. */
  onSaved?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          save(await make(), file, type);
          if (onSaved) onSaved();
          else trackEvent("tool_download", { tool, format });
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
