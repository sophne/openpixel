"""
Turns Geist Sans and Geist Serif into pixel fonts: OpenPixel Sans and OpenPixel Serif.

Each glyph is traced from Geist's outlines onto a pixel grid where one em is `G` pixels (32), so the fonts render
pixel for pixel at font sizes that are whole multiples of G. To keep the letters even:
- the baseline, x-height, cap height, ascender and descender each land on a pixel boundary (the outline is stretched
  between those heights, never by more than half a pixel);
- every glyph is shifted sideways by the fraction of a pixel that gives the sharpest edges;
- a pixel is on when it is at least half covered, and thin strokes (the serif's hairlines) keep at least one pixel
  per row and column they cross, so they never break up.

Writes, per family and grid: scripts/fonts/out/<family>-<G>.json (the glyph bitmaps) and an OpenPixel file with one
layer per character, where they are reviewed and cleaned up before build.py makes the font files.

    python3 scripts/fonts/raster.py trace <path to the npm package "geist" (1.9.2)>
    (open out/openpixel/*.openpixel in OpenPixel, run pixel_perfect on the layers in out/*.corners.json, save)
    python3 scripts/fonts/raster.py readback

Geist is © 2023 Vercel, in collaboration with basement.studio, under the SIL Open Font License 1.1; OpenPixel Sans
and Serif are Modified Versions under the same license.
"""

import base64
import json
import sys
import zlib
from pathlib import Path

import numpy as np
from fontTools.pens.basePen import BasePen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont
from PIL import Image

HERE = Path(__file__).parent
OUT = HERE / "out"
SS = 8  # supersamples per pixel, each way

FAMILIES = {
    "sans": ("OpenPixel Sans", "geist-sans/Geist-Regular.ttf"),
    "serif": ("OpenPixel Serif", "geist-serif/GeistSerif-Regular.woff2"),
}
GRIDS = [32]

# Printable ASCII, Latin-1 letters and signs, and the punctuation people type most.
CHARS = (
    [chr(c) for c in range(0x20, 0x7F)]
    + [chr(c) for c in range(0xA0, 0x100)]
    + list("–—‘’‚“”„•…€™−")
)


class FlatPen(BasePen):
    """Collects each contour as a list of points, with curves cut into short straight pieces."""

    def __init__(self, glyphset, steps=12):
        super().__init__(glyphset)
        self.contours, self.cur, self.steps = [], [], steps

    def _moveTo(self, p):
        self.cur = [p]

    def _lineTo(self, p):
        self.cur.append(p)

    def _curveToOne(self, p1, p2, p3):
        p0 = self.cur[-1]
        for i in range(1, self.steps + 1):
            t = i / self.steps
            u = 1 - t
            self.cur.append(
                (
                    u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                    u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
                )
            )

    def _qCurveToOne(self, p1, p2):
        p0 = self.cur[-1]
        for i in range(1, self.steps + 1):
            t = i / self.steps
            u = 1 - t
            self.cur.append((u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]))

    def _closePath(self):
        if len(self.cur) > 2:
            self.contours.append(self.cur)
        self.cur = []

    _endPath = _closePath


def fill_nonzero(contours, w, h):
    """A w×h mask of the samples inside the contours by the nonzero rule (row 0 at the top)."""
    edges = []
    for c in contours:
        for (x0, y0), (x1, y1) in zip(c, c[1:] + c[:1]):
            if y0 != y1:
                edges.append((x0, y0, x1, y1))
    mask = np.zeros((h, w), dtype=bool)
    if not edges:
        return mask
    e = np.array(edges, dtype=np.float64)
    x0, y0, x1, y1 = e.T
    up = y1 > y0
    ylo, yhi = np.minimum(y0, y1), np.maximum(y0, y1)
    xs = np.arange(w) + 0.5
    for row in range(h):
        y = row + 0.5
        hit = (ylo <= y) & (y < yhi)
        if not hit.any():
            continue
        t = (y - y0[hit]) / (y1[hit] - y0[hit])
        xi = x0[hit] + t * (x1[hit] - x0[hit])
        d = np.where(up[hit], 1, -1)
        order = np.argsort(xi)
        xi, d = xi[order], d[order]
        wind = np.cumsum(d)
        # Between crossing k and k+1 the winding number is wind[k].
        idx = np.searchsorted(xi, xs, side="right") - 1
        inside = np.zeros(w, dtype=bool)
        ok = idx >= 0
        inside[ok] = wind[idx[ok]] != 0
        mask[row] = inside
    return mask


def zone_map(anchors_u, anchors_px, overshoot):
    """
    Font units → pixels, linear between the snapped heights (and beyond them at the plain scale). Round letters reach
    a little past those heights (overshoot); within `overshoot` units the outline is held to the height itself, so an
    "o" sits on the baseline instead of poking a single pixel below it.
    """
    au, ap = np.array(anchors_u, float), np.array(anchors_px, float)
    s = (ap[-1] - ap[0]) / (au[-1] - au[0])
    base = list(au).index(0)

    def held(y):
        # Below the baseline and above the x-height and cap height: the outer side of each line round letters cross.
        for i, a in enumerate(au):
            if i == base and a - overshoot <= y < a:
                return a
            if i > base and a < y <= a + overshoot:
                return a
        return y

    def f(y):
        y = held(y)
        if y <= au[0]:
            return ap[0] + (y - au[0]) * s
        if y >= au[-1]:
            return ap[-1] + (y - au[-1]) * s
        return float(np.interp(y, au, ap))

    return f


def keep_thin(on, cov):
    """
    Dropout control: a stroke thinner than a pixel that crosses a row or column but turned no pixel on gets its
    strongest one, so hairlines never break. Not along the edge of a thick stroke, where it would only add a bump:
    a pixel whose on neighbour sits inside a solid area (three or more neighbours of its own) is left off.
    """
    H, W = on.shape
    p = np.pad(on, 1)
    n4 = p[:-2, 1:-1].astype(int) + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]

    def bumps_solid(y, x):
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            yy, xx = y + dy, x + dx
            if 0 <= yy < H and 0 <= xx < W and on[yy, xx] and n4[yy, xx] >= 3:
                return True
        return False

    out = on.copy()
    for transposed in (False, True):
        c = cov.T if transposed else cov
        g = on.T if transposed else on
        for r in range(c.shape[0]):
            row = c[r]
            x, n = 0, len(row)
            while x < n:
                if row[x] > 0.08:
                    s = x
                    while x < n and row[x] > 0.08:
                        x += 1
                    if not g[r, s:x].any() and row[s:x].sum() >= 0.32:
                        k = s + int(np.argmax(row[s:x]))
                        y, xx = (k, r) if transposed else (r, k)
                        if not bumps_solid(y, xx):
                            out[y, xx] = True
                else:
                    x += 1
    return out


def mirrored(mask, tolerance=0.004):
    """Whether what is lit reads the same flipped left to right (a share `tolerance` of it may differ)."""
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return False
    m = mask[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return (m != m[:, ::-1]).sum() <= tolerance * m.sum()


def trace(font, G):
    gs = font.getGlyphSet()
    cmap = font.getBestCmap()
    upm = font["head"].unitsPerEm
    s = G / upm

    def bounds(ch):
        bp = BoundsPen(gs)
        gs[cmap[ord(ch)]].draw(bp)
        return bp.bounds

    # The heights to snap: descender, baseline, x-height, cap height, ascender.
    heights = sorted({bounds("p")[1], 0, bounds("x")[3], bounds("H")[3], bounds("d")[3]})
    snapped = [round(v * s) for v in heights]
    # Geist's round letters overshoot by about 12 units; hold up to 20.
    ymap = zone_map(heights, snapped, 20)

    glyphs = {}
    for ch in CHARS:
        gname = cmap.get(ord(ch))
        if gname is None:
            continue
        adv = font["hmtx"][gname][0]
        pen = FlatPen(gs)
        gs[gname].draw(pen)
        advance = max(1, round(adv * s)) if ch.strip() or ch == " " else round(adv * s)
        if not pen.contours:
            glyphs[ch] = {"adv": advance, "x": 0, "y": 0, "rows": []}
            continue
        pts = [(x * s, ymap(y)) for c in pen.contours for (x, y) in c]
        xmin = int(np.floor(min(p[0] for p in pts))) - 1
        xmax = int(np.ceil(max(p[0] for p in pts))) + 2
        ytop = int(np.ceil(max(p[1] for p in pts))) + 1
        ybot = int(np.floor(min(p[1] for p in pts))) - 1
        W, H = xmax - xmin, ytop - ybot
        # Sideways, the sharpest of eight phases; a letter whose outline is mirror-symmetric (A, H, O, V, o, v …) keeps
        # its symmetry instead.
        # A mirror-symmetric outline only gives mirror-symmetric pixels when its middle sits exactly on a pixel edge
        # or a pixel centre, so those two phases are tried first.
        mid = (min(p[0] for p in pts) + max(p[0] for p in pts)) / 2
        exact = [(-mid) % 1, (0.5 - mid) % 1]

        def attempt(dx):
            contours = [[((x * s - xmin + dx) * SS, (ytop - ymap(y)) * SS) for (x, y) in c] for c in pen.contours]
            m = fill_nonzero(contours, W * SS, H * SS)
            cov = m.reshape(H, SS, W, SS).mean(axis=(1, 3))
            return m, np.abs(cov - 0.5).sum(), keep_thin(cov >= 0.5, cov)

        sym = [t for t in map(attempt, exact) if mirrored(t[0]) and mirrored(t[2], 0)]
        if sym:
            on = max(sym, key=lambda t: t[1])[2]
        else:
            on = max((attempt(dx) for dx in (0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875)), key=lambda t: t[1])[2]
        ys, xs = np.nonzero(on)
        if len(xs) == 0:
            glyphs[ch] = {"adv": advance, "x": 0, "y": 0, "rows": []}
            continue
        x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        rows = ["".join("1" if v else "0" for v in on[r, x0:x1]) for r in range(y0, y1)]
        # x: the bitmap's left edge from the glyph's origin; y: its top row above the baseline.
        glyphs[ch] = {"adv": advance, "x": int(xmin + x0), "y": int(ytop - y0), "rows": rows}
    return glyphs, {"ascent": round(font["hhea"].ascent * s), "descent": round(-font["hhea"].descent * s)}


def layout(glyphs):
    """One cell big enough for every glyph, the baseline and the origin at the same place in all of them."""
    inked = [g for g in glyphs.values() if g["rows"]]
    left = min(g["x"] for g in inked)
    right = max(g["x"] + len(g["rows"][0]) for g in inked)
    top = max(g["y"] for g in inked)
    bottom = min(g["y"] - len(g["rows"]) for g in inked)
    return {"w": right - left + 4, "h": top - bottom + 4, "ox": 2 - left, "oy": 2 + top}


def layer_name(ch):
    return f"{'space' if ch == ' ' else 'nbsp' if ch == chr(0xA0) else ch} U+{ord(ch):04X}"


def write_openpixel(data, path):
    """
    The font as an OpenPixel file: one layer per character, named after it, all on the same baseline in one
    glyph-sized canvas, so each can be shown alone, checked and touched up. Only "A" starts visible.
    """
    lay = data["sheet"]
    W, H = lay["w"], lay["h"]
    layers, cels = [], []
    for i, (ch, g) in enumerate(data["glyphs"].items()):
        grid = np.zeros((H, W), dtype=np.uint8)  # rows top-down here; the file stores them bottom-up
        for r, line in enumerate(g["rows"]):
            for c, v in enumerate(line):
                if v == "1":
                    grid[lay["oy"] - g["y"] + r, lay["ox"] + g["x"] + c] = 2
        layers.append({"locked": False, "name": layer_name(ch), "visible": ch == "A"})
        raw = zlib.compressobj(9, zlib.DEFLATED, -15)
        packed = raw.compress(grid[::-1].tobytes()) + raw.flush()
        cels.append({"data": base64.b64encode(packed).decode(), "encoding": "zlib-base64", "frame": 0, "layer": i})
    doc = {
        "cels": cels,
        "format": "openpixel",
        "frames": [{"duration": 100}],
        "layers": layers,
        "name": data["family"] + f" {data['grid']}",
        "palette": ["transparent", "#000000", "#ffffff"],
        "size": [W, H, 1],
        "version": 1,
    }
    path.write_text(json.dumps(doc))


def read_openpixel(data, path):
    """The glyphs back from the OpenPixel file after cleanup: whatever each character's layer has lit."""
    doc = json.loads(path.read_text())
    lay = data["sheet"]
    W, H, _ = doc["size"]
    by_name = {l["name"]: i for i, l in enumerate(doc["layers"])}
    cel_of = {c["layer"]: c for c in doc["cels"] if c["frame"] == 0}
    changed = 0
    for ch, g in data["glyphs"].items():
        cel = cel_of.get(by_name[layer_name(ch)])
        grid = np.zeros((H, W), bool)
        if cel:
            raw = zlib.decompress(base64.b64decode(cel["data"]), -15)
            grid = np.frombuffer(raw, dtype=np.uint8).reshape(H, W)[::-1] > 0
        ys, xs = np.nonzero(grid)
        if len(xs) == 0:
            new = {"adv": g["adv"], "x": 0, "y": 0, "rows": []}
        else:
            x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            rows = ["".join("1" if v else "0" for v in grid[r, x0:x1]) for r in range(y0, y1)]
            new = {"adv": g["adv"], "x": int(x0 - lay["ox"]), "y": int(lay["oy"] - y0), "rows": rows}
        changed += new != g
        data["glyphs"][ch] = new
    return changed


def l_corners(g):
    """
    Whether a glyph has a doubled corner in a 1-pixel line (an L step: a pixel whose only neighbours are one above or
    below and one beside, with the diagonal between them empty, all three in thin lines). That is what OpenPixel's
    pixel_perfect removes; thick strokes and box corners are left alone.
    """
    if not g["rows"]:
        return False
    a = np.array([[c == "1" for c in r] for r in g["rows"]])
    p = np.pad(a, 1)
    n4 = p[:-2, 1:-1].astype(int) + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]
    q = np.pad(n4, 1)
    for y, x in zip(*np.nonzero(a & (n4 == 2))):
        Y, X = y + 1, x + 1
        for dy, dx in ((-1, -1), (-1, 1), (1, -1), (1, 1)):
            if p[Y + dy, X] and p[Y, X + dx] and not p[Y + dy, X + dx] and q[Y + dy, X] <= 2 and q[Y, X + dx] <= 2:
                return True
    return False


def main():
    """
    trace <geist package>: trace the fonts and write one OpenPixel file per font (out/openpixel), to clean up there.
    readback: take the glyphs back from those files.
    """
    cmd = sys.argv[1]
    OUT.mkdir(exist_ok=True)
    files = OUT / "openpixel"
    files.mkdir(exist_ok=True)
    if cmd == "trace":
        pkg = Path(sys.argv[2]) / "dist" / "fonts"
        for key, (name, file) in FAMILIES.items():
            font = TTFont(pkg / file)
            for G in GRIDS:
                glyphs, metrics = trace(font, G)
                data = {"family": name, "grid": G, **metrics, "sheet": layout(glyphs), "glyphs": glyphs}
                (OUT / f"{key}-{G}.json").write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
                write_openpixel(data, files / f"{name} {G}.openpixel")
                corners = [layer_name(ch) for ch, g in glyphs.items() if l_corners(g)]
                (OUT / f"{key}-{G}.corners.json").write_text(json.dumps(corners, ensure_ascii=False))
                print(f"{name} {G}: {len(glyphs)} glyphs, {len(corners)} with L steps for pixel_perfect")
    elif cmd == "readback":
        for key, (name, _) in FAMILIES.items():
            for G in GRIDS:
                path = OUT / f"{key}-{G}.json"
                data = json.loads(path.read_text())
                n = read_openpixel(data, files / f"{name} {G}.openpixel")
                path.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
                print(f"{name} {G}: {n} glyphs changed in OpenPixel")


if __name__ == "__main__":
    main()
