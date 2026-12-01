"""
Builds OpenPixel Sans and OpenPixel Serif from the glyph bitmaps raster.py traced and OpenPixel cleaned up.

Per family (32 pixels to the em) there are two styles:
- Regular: the letters. Pixels are traced into clean outlines (outer contours clockwise, counters cut out), so the
  font renders pixel for pixel at font sizes that are whole multiples of the grid.
- Border: a colour font (COLR/CPAL v0), like the pixel icons: the letter in the text colour, with a one-pixel border
  around it (palette colour, black by default). Letters are 2 pixels wider so borders never cover a neighbour. Apps
  without colour fonts draw letter and border together in one colour.

Writes TTF (Font Book, Windows, Linux) and WOFF2 (the web) to web/public/fonts, plus the glyph data the page draws
with and a zip of everything with the license.

    python3 scripts/fonts/build.py
"""

import json
import shutil
import unicodedata
import zipfile
from pathlib import Path

import numpy as np
from fontTools.colorLib.builder import buildCOLR, buildCPAL
from fontTools.fontBuilder import FontBuilder
from fontTools.misc.timeTools import timestampFromString
from fontTools.pens.ttGlyphPen import TTGlyphPen

HERE = Path(__file__).parent
OUT = HERE / "out"
PUBLIC = HERE.parent.parent / "public" / "fonts"
UPM = 1024
VERSION = "1.000"
CREATED = timestampFromString("Tue Dec 01 00:00:00 2026")  # fixed, so rebuilding gives the same files

FAMILIES = {"sans": "OpenPixel Sans", "serif": "OpenPixel Serif"}
GRIDS = [32]

COPYRIGHT = (
    "Copyright 2023 Vercel, in collaboration with basement.studio (Geist). "
    "Copyright 2026 OpenPixel contributors (pixel version)."
)
DESCRIPTION = (
    "A pixel font traced from {source} onto a {grid}-pixel em, cleaned up in OpenPixel. A Modified Version of "
    "Geist under the SIL Open Font License 1.1."
)
LICENSE_URL = "https://openfontlicense.org"
VENDOR_URL = "https://openpixel.dev/fonts"
OFL = (HERE / "OFL.txt").read_text()


def contours(mask):
    """
    The outline of the lit pixels of `mask` (rows top-down), in pixel units with y up and the bottom row at 0:
    outer contours clockwise, holes counter-clockwise, straight runs merged into one segment.
    """
    H, W = mask.shape
    p = np.pad(mask, 1)
    edges = {}
    for r, c in zip(*np.nonzero(mask)):
        y = H - 1 - r  # bottom of this pixel, y up
        x = c
        P = (r + 1, c + 1)
        if not p[P[0] - 1, P[1]]:  # top
            edges.setdefault((x, y + 1), []).append((x + 1, y + 1))
        if not p[P[0], P[1] + 1]:  # right
            edges.setdefault((x + 1, y + 1), []).append((x + 1, y))
        if not p[P[0] + 1, P[1]]:  # bottom
            edges.setdefault((x + 1, y), []).append((x, y))
        if not p[P[0], P[1] - 1]:  # left
            edges.setdefault((x, y), []).append((x, y + 1))

    def turn(d_in, d_out):
        # Cross product sign: negative is a right turn (clockwise). Prefer right turns so pixels that only touch at a
        # corner stay separate contours.
        return d_in[0] * d_out[1] - d_in[1] * d_out[0]

    loops = []
    while edges:
        start = next(iter(edges))
        pts = [start]
        cur = start
        prev_dir = None
        while True:
            outs = edges[cur]
            if prev_dir is None or len(outs) == 1:
                nxt = outs[0]
            else:
                nxt = min(outs, key=lambda q: turn(prev_dir, (q[0] - cur[0], q[1] - cur[1])))
            outs.remove(nxt)
            if not outs:
                del edges[cur]
            prev_dir = (nxt[0] - cur[0], nxt[1] - cur[1])
            cur = nxt
            if cur == start:
                break
            pts.append(cur)
        # Drop points in the middle of straight runs.
        n = len(pts)
        keep = []
        for i in range(n):
            a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
            if (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) != 0:
                keep.append(b)
        loops.append(keep)
    return loops


def bitmap(g):
    return np.array([[c == "1" for c in r] for r in g["rows"]], dtype=bool) if g["rows"] else np.zeros((0, 0), bool)


def grow(mask):
    """The pixels around `mask` (up, down, left and right), with the canvas one pixel bigger on every side."""
    p = np.pad(mask, 1)
    near = np.zeros_like(p)
    near[1:, :] |= p[:-1, :]
    near[:-1, :] |= p[1:, :]
    near[:, 1:] |= p[:, :-1]
    near[:, :-1] |= p[:, 1:]
    return p, near & ~p


def draw(mask, x0, y0, unit):
    """A TrueType glyph of the lit pixels, its bottom-left pixel at (x0, y0) pixels from the origin."""
    pen = TTGlyphPen(None)
    for loop in contours(mask):
        pen.moveTo(((loop[0][0] + x0) * unit, (loop[0][1] + y0) * unit))
        for pt in loop[1:]:
            pen.lineTo(((pt[0] + x0) * unit, (pt[1] + y0) * unit))
        pen.closePath()
    return pen.glyph()


def notdef(unit, data):
    pen = TTGlyphPen(None)
    w, h = data["grid"] // 2, round(data["grid"] * 0.7)
    for (x0, y0, x1, y1), cw in (((1, 0, w - 1, h), True), ((2, 1, w - 2, h - 1), False)):
        pts = [(x0, y0), (x0, y1), (x1, y1), (x1, y0)]
        if not cw:
            pts = pts[::-1]
        pen.moveTo((pts[0][0] * unit, pts[0][1] * unit))
        for p in pts[1:]:
            pen.lineTo((p[0] * unit, p[1] * unit))
        pen.closePath()
    return pen.glyph(), w * unit


def build(data, key, border):
    G = data["grid"]
    unit = UPM // G
    family = data["family"]
    style = "Border" if border else "Regular"
    ps = f"{data['family'].replace(' ', '')}-{style}"
    pad = 1 if border else 0

    order = [".notdef"]
    cmap, glyf, hmtx, layers = {}, {}, {}, {}
    nd, ndw = notdef(unit, data)
    glyf[".notdef"], hmtx[".notdef"] = nd, (ndw, 0)
    top = bottom = 0
    for ch, g in data["glyphs"].items():
        name = "space" if ch == " " else f"uni{ord(ch):04X}"
        if ch == " ":
            cmap[0xA0] = "space"
            continue
        order.append(name)
        cmap[ord(ch)] = name
        adv = (g["adv"] + 2 * pad) * unit
        m = bitmap(g)
        if not m.size:
            glyf[name] = TTGlyphPen(None).glyph()
            hmtx[name] = (adv, 0)
            continue
        h = m.shape[0]
        x0, y0 = g["x"] + pad, g["y"] - h  # bottom-left pixel of the bitmap
        if border:
            fill, ring = grow(m)
            base = fill | ring
            glyf[name] = draw(base, x0 - 1, y0 - 1, unit)
            for part, mask in (("border", ring), ("fill", fill)):
                glyf[f"{name}.{part}"] = draw(mask, x0 - 1, y0 - 1, unit)
                hmtx[f"{name}.{part}"] = (adv, (x0 - 1) * unit)
            # Border first, in palette colour 0; the letter over it in the text colour (0xFFFF).
            layers[name] = [(f"{name}.border", 0), (f"{name}.fill", 0xFFFF)]
            top, bottom = max(top, y0 + h + 1), min(bottom, y0 - 1)
        else:
            glyf[name] = draw(m, x0, y0, unit)
            top, bottom = max(top, y0 + h), min(bottom, y0)
        hmtx[name] = (adv, (x0 - (1 if border else 0)) * unit)
    if border:
        order += [f"{n}.{p}" for n in list(layers) for p in ("border", "fill")]

    fb = FontBuilder(UPM, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyf)
    # Left side bearings follow from the outlines.
    fb.setupHorizontalMetrics({n: (hmtx[n][0], glyf[n].xMin if hasattr(glyf[n], "xMin") else 0) for n in order})
    asc, desc = (data["ascent"] + pad) * unit, (data["descent"] + pad) * unit
    fb.setupHorizontalHeader(ascent=asc, descent=-desc, lineGap=0)
    source = "Geist Serif" if key == "serif" else "Geist Sans"
    fb.setupNameTable(
        {
            "copyright": COPYRIGHT,
            "familyName": f"{family} {style}" if border else family,
            "styleName": "Regular",
            "uniqueFontIdentifier": f"{VERSION};OPNX;{ps}",
            "fullName": f"{family} {style}",
            "version": f"Version {VERSION}",
            "psName": ps,
            "manufacturer": "OpenPixel",
            "designer": "Vercel and basement.studio (Geist); traced to pixels with OpenPixel",
            "description": DESCRIPTION.format(source=source, grid=G),
            "vendorURL": VENDOR_URL,
            "licenseDescription": "This Font Software is licensed under the SIL Open Font License, Version 1.1.",
            "licenseInfoURL": LICENSE_URL,
            "typographicFamily": family,
            "typographicSubfamily": style,
        }
    )
    fb.setupOS2(
        version=4,
        sTypoAscender=asc,
        sTypoDescender=-desc,
        sTypoLineGap=0,
        usWinAscent=max(asc, top * unit),
        usWinDescent=max(desc, -bottom * unit),
        sxHeight=0,
        sCapHeight=0,
        achVendID="OPNX",
        fsType=0,  # installable: the OFL allows embedding
        fsSelection=0x40 | 0x80,  # REGULAR | USE_TYPO_METRICS
        usWeightClass=400,
    )
    fb.setupPost(isFixedPitch=0)
    fb.setupHead(unitsPerEm=UPM, fontRevision=float(VERSION), created=CREATED, modified=CREATED)
    if border:
        fb.font["COLR"] = buildCOLR(layers, version=0)
        fb.font["CPAL"] = buildCPAL([[(0.0, 0.0, 0.0, 1.0)]])
    return fb.font, ps


def main():
    PUBLIC.mkdir(parents=True, exist_ok=True)
    built = []
    glyph_data = {}
    for key, family in FAMILIES.items():
        for G in GRIDS:
            data = json.loads((OUT / f"{key}-{G}.json").read_text())
            glyph_data[key] = {
                "family": data["family"],
                "grid": G,
                "ascent": data["ascent"],
                "descent": data["descent"],
                "glyphs": data["glyphs"],
                "names": {ch: unicodedata.name(ch, "").title() for ch in data["glyphs"]},
            }
            for border in (False, True):
                font, ps = build(data, key, border)
                ttf = PUBLIC / f"{ps}.ttf"
                font.save(ttf)
                font.flavor = "woff2"
                font.save(PUBLIC / f"{ps}.woff2")
                built.append(ttf)
                print(ps, ttf.stat().st_size, "bytes")
    # The OpenPixel files, one layer per character, to download and edit in the app.
    for f in (OUT / "openpixel").glob("*.openpixel"):
        shutil.copy(f, PUBLIC / f.name.replace(" 32", "").replace(" ", ""))
    # The glyph bitmaps for the page, which draws text pixel for pixel in any colour.
    (PUBLIC / "glyphs.json").write_text(json.dumps(glyph_data, separators=(",", ":"), ensure_ascii=False))
    with zipfile.ZipFile(PUBLIC / "openpixel-fonts.zip", "w", zipfile.ZIP_DEFLATED) as z:
        for ttf in built:
            z.write(ttf, f"OpenPixel Fonts/{ttf.name}")
        z.writestr("OpenPixel Fonts/OFL.txt", OFL)
        z.writestr(
            "OpenPixel Fonts/README.txt",
            "OpenPixel Sans and OpenPixel Serif: pixel fonts traced from Geist Sans and Geist Serif.\n\n"
            "Both are drawn on a 32-pixel em. Use them at font sizes that are whole multiples of 32 (32, 64, 96 px …) "
            "and every pixel stays square and sharp.\n\n"
            "Regular: the letters. Border: a colour font with a one-pixel black border around letters in your text "
            "colour; apps without colour-font support draw letter and border in one colour.\n\n"
            "Install: macOS, double-click a .ttf and choose Install (Font Book). Windows, right-click → Install. "
            "Linux, copy the .ttf files to ~/.local/share/fonts and run fc-cache -f.\n\n"
            f"{COPYRIGHT}\nLicensed under the SIL Open Font License 1.1 (OFL.txt).\n",
        )
    print("zip", (PUBLIC / "openpixel-fonts.zip").stat().st_size, "bytes")


if __name__ == "__main__":
    main()
