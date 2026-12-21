//! Shared editing. While a document is shared it also lives in a Yjs document (yrs), a CRDT: edits several people
//! (and their agents) make at the same time merge, every copy ends the same, and undo takes back only your own
//! changes. The core never touches the network: the host sends `take_updates()` to the others and hands their
//! updates to `apply_update`.
//!
//! Layout of the shared document. Every part is a root type, so two people never create the same part twice (a
//! nested map made by two people at once would keep only one of them):
//! - `meta` map: `name`, `canvas` (true for a canvas file)
//! - `palette` array: colours as 0xRRGGBBAA numbers, in order; the document's palette is the first 256
//! - `sheets` array: sheet ids in order (a document that is not a canvas has one sheet, `MAIN_SHEET`)
//! - `s:<sheet>` map: `name`, `x`, `y`, `sx`, `sy`, `sz`
//! - `l:<sheet>` and `f:<sheet>` arrays: layer and frame ids in order
//! - `lp:<layer>` map: `name`, `visible`, `locked`; `fp:<frame>` map: `duration`
//! - `px:<layer>:<frame>` map: one entry per changed cell, key = hex of x | y << 8 | z << 16, value = its colour (null
//!   = empty), over `base`: the whole cel compressed (version, size, colour table, deflated cells). Small edits write
//!   cells; large ones (a new or resized cel, a fill) write a new `base` and drop the cells
//!
//! An update that arrives before earlier ones from the same person waits (bounded) until they arrive: yrs 0.28 can
//! otherwise lose it. Relays should still pass each person's updates on in the order they were sent.
//!
//! Cells hold colours, not palette indexes, so two people adding colours at once never repaint each other's
//! pixels. Everything read from the shared document is untrusted (it may come from anyone in the room): it is
//! bounded and checked the way files are.
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use yrs::branch::BranchID;
use yrs::undo::Options as UndoOptions;
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Any, Array, ArrayRef, Doc, Map, MapRef, Origin, Out, ReadTxn, StateVector, Transact, TransactionMut, UndoManager, Update};

use crate::model::{Canvas, Document, Frame, Grid, Layer, Rgba, Sheet};
use crate::PcError;

/// The id of the one sheet of a document that is not a canvas.
pub const MAIN_SHEET: u64 = 0;

/// Longest name kept from the shared document.
const MAX_NAME: usize = 1000;

/// Most updates held back at once (see `Collab::apply`), by count and by bytes.
const MAX_HELD: usize = 4096;
const MAX_HELD_BYTES: usize = 64 << 20;

const LOCAL: &str = "openpixel:local";
const REMOTE: &str = "openpixel:remote";
const INIT: &str = "openpixel:init";

fn id_text(id: u64) -> String {
    crate::formats::native_file::id_text(id)
}

fn parse_id(t: &str) -> Option<u64> {
    if t.len() != 16 || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u64::from_str_radix(t, 16).ok()
}

fn rgba_u32(c: Rgba) -> u32 {
    (c.r as u32) << 24 | (c.g as u32) << 16 | (c.b as u32) << 8 | c.a as u32
}

fn u32_rgba(v: u32) -> Rgba {
    Rgba::new((v >> 24) as u8, (v >> 16) as u8, (v >> 8) as u8, v as u8)
}

fn cell_key(x: i64, y: i64, z: i64) -> String {
    format!("{:x}", x | y << 8 | z << 16)
}

fn parse_cell_key(k: &str) -> Option<(i64, i64, i64)> {
    if k.is_empty() || k.len() > 6 {
        return None;
    }
    let v = i64::from_str_radix(k, 16).ok()?;
    Some((v & 255, (v >> 8) & 255, (v >> 16) & 255))
}

// MARK: - reading values

fn as_int(v: Option<Out>) -> Option<i64> {
    match v? {
        Out::Any(Any::Number(n)) => n.as_i64(),
        _ => None,
    }
}

fn as_text(v: Option<Out>) -> Option<String> {
    match v? {
        Out::Any(Any::String(s)) => Some(s.chars().take(MAX_NAME).collect()),
        _ => None,
    }
}

fn as_bool(v: Option<Out>) -> Option<bool> {
    match v? {
        Out::Any(Any::Bool(b)) => Some(b),
        _ => None,
    }
}

fn colour_value(v: &Out) -> Option<u32> {
    match v {
        Out::Any(Any::Number(n)) => n.as_i64().and_then(|i| u32::try_from(i).ok()),
        _ => None,
    }
}

fn int_any(v: i64) -> Any {
    Any::from(v)
}

// MARK: - ids

/// Makes ids for new sheets, layers and frames: unique per person (the client id is random) and never a repeat.
#[derive(Debug, Clone)]
pub(crate) struct IdGen {
    client: u64,
    counter: u64,
}

fn mix(mut z: u64) -> u64 {
    z = z.wrapping_add(0x9E37_79B9_7F4A_7C15);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

impl IdGen {
    pub(crate) fn new(client: u64) -> Self {
        IdGen { client, counter: 0 }
    }

    fn fresh(&mut self, taken: &HashSet<u64>) -> u64 {
        loop {
            self.counter += 1;
            let id = mix(self.client ^ mix(self.counter));
            if id != MAIN_SHEET && !taken.contains(&id) {
                return id;
            }
        }
    }
}

/// Gives every sheet, layer and frame an id, and a new one to a copy that took its original's id with it
/// (duplicate_layer, duplicate_sheet). The first in list order keeps a shared id.
pub(crate) fn assign_ids(doc: &mut Document, gen: &mut IdGen) {
    fn fix(ids: Vec<&mut Option<u64>>, gen: &mut IdGen) {
        let mut taken: HashSet<u64> = ids.iter().filter_map(|i| **i).collect();
        let mut seen: HashSet<u64> = HashSet::new();
        for id in ids {
            match *id {
                Some(v) if v != MAIN_SHEET && seen.insert(v) => {}
                _ => {
                    let v = gen.fresh(&taken);
                    taken.insert(v);
                    seen.insert(v);
                    *id = Some(v);
                }
            }
        }
    }
    let needs = |doc: &Document| {
        let mut sheets = HashSet::new();
        let mut layers = HashSet::new();
        let mut frames = HashSet::new();
        let mut ok = doc.layers.iter().all(|l| l.id.is_some_and(|i| layers.insert(i)))
            && doc.frames.iter().all(|f| f.id.is_some_and(|i| frames.insert(i)));
        if let Some(c) = &doc.canvas {
            for s in &c.sheets {
                ok &= s.id.is_some_and(|i| i != MAIN_SHEET && sheets.insert(i));
                if let Some(d) = &s.doc {
                    ok &= d.layers.iter().all(|l| l.id.is_some_and(|i| layers.insert(i)))
                        && d.frames.iter().all(|f| f.id.is_some_and(|i| frames.insert(i)));
                }
            }
        }
        !ok
    };
    if !needs(doc) {
        return;
    }
    // In the canvas's sheet order (the open sheet's parts are at the top level), so the first of two copies keeps
    // the shared id whichever sheet is open.
    let Document { layers, frames, canvas, .. } = doc;
    let mut open: Option<(Vec<&mut Option<u64>>, Vec<&mut Option<u64>>)> =
        Some((layers.iter_mut().map(|l| &mut l.id).collect(), frames.iter_mut().map(|f| &mut f.id).collect()));
    let mut sheet_ids: Vec<&mut Option<u64>> = Vec::new();
    let mut layer_ids: Vec<&mut Option<u64>> = Vec::new();
    let mut frame_ids: Vec<&mut Option<u64>> = Vec::new();
    if let Some(c) = canvas.as_mut() {
        for s in Arc::make_mut(c).sheets.iter_mut() {
            sheet_ids.push(&mut s.id);
            match s.doc.as_mut() {
                Some(d) => {
                    layer_ids.extend(d.layers.iter_mut().map(|l| &mut l.id));
                    frame_ids.extend(d.frames.iter_mut().map(|f| &mut f.id));
                }
                None => {
                    if let Some((l, f)) = open.take() {
                        layer_ids.extend(l);
                        frame_ids.extend(f);
                    }
                }
            }
        }
    }
    if let Some((l, f)) = open {
        layer_ids.extend(l);
        frame_ids.extend(f);
    }
    fix(sheet_ids, gen);
    fix(layer_ids, gen);
    fix(frame_ids, gen);
}

// MARK: - the document as plain parts

/// One sheet (or the whole of a document that is not a canvas), independent of which sheet is open.
#[derive(Debug, Clone, PartialEq)]
pub struct SheetSnap {
    pub id: u64,
    pub name: String,
    pub x: i64,
    pub y: i64,
    pub size: (i64, i64, i64),
    pub layers: Vec<Layer>,
    pub frames: Vec<Frame>,
    pub cels: Vec<Vec<Grid>>,
}

/// The shared part of a document: what everyone in a room sees the same. Which sheet, layer and frame each
/// person has open is not part of it.
#[derive(Debug, Clone, PartialEq)]
pub struct Snap {
    pub name: String,
    pub canvas: bool,
    pub palette: Vec<Rgba>,
    pub sheets: Vec<SheetSnap>,
}

impl SheetSnap {
    fn layer(&self, id: u64) -> Option<usize> {
        self.layers.iter().position(|l| l.id == Some(id))
    }
    fn frame(&self, id: u64) -> Option<usize> {
        self.frames.iter().position(|f| f.id == Some(id))
    }
}

impl Snap {
    /// The parts of a document whose ids are all set (see `assign_ids`).
    pub fn of(doc: &Document) -> Snap {
        let sheet = |d: &Document, id: u64, name: String, x: i64, y: i64| SheetSnap {
            id,
            name,
            x,
            y,
            size: (d.sx(), d.sy(), d.sz()),
            layers: d.layers.clone(),
            frames: d.frames.clone(),
            cels: d.cels.clone(),
        };
        let sheets = match &doc.canvas {
            None => vec![sheet(doc, MAIN_SHEET, String::new(), 0, 0)],
            Some(c) => c
                .sheets
                .iter()
                .map(|s| sheet(s.doc.as_ref().unwrap_or(doc), s.id.unwrap_or(MAIN_SHEET), s.name.clone(), s.x, s.y))
                .collect(),
        };
        Snap { name: doc.name.clone(), canvas: doc.canvas.is_some(), palette: doc.palette.clone(), sheets }
    }

    /// The document these parts make, with sheet `active` open (by id; else the sheet at `fallback`, or the first).
    pub(crate) fn build(&self, active: Option<u64>, fallback: usize) -> Document {
        let content = |s: &SheetSnap, name: String, palette: Vec<Rgba>| {
            Document::from_parts(name, s.size, palette, s.layers.clone(), s.frames.clone(), s.cels.clone())
        };
        if !self.canvas {
            return content(&self.sheets[0], self.name.clone(), self.palette.clone());
        }
        let n = self.sheets.len();
        let open = active.and_then(|id| self.sheets.iter().position(|s| s.id == id)).unwrap_or(fallback.min(n - 1));
        let sheets: Vec<Sheet> = self
            .sheets
            .iter()
            .enumerate()
            .map(|(i, s)| Sheet {
                name: s.name.clone(),
                x: s.x,
                y: s.y,
                doc: if i == open { None } else { Some(content(s, String::new(), Vec::new())) },
                id: Some(s.id),
            })
            .collect();
        let mut doc = content(&self.sheets[open], self.name.clone(), self.palette.clone());
        doc.canvas = Some(Arc::new(Canvas { sheets, active: open }));
        doc
    }
}

// MARK: - reading the shared document

/// Palette lookups for cells read from the shared document: a colour in the palette gets its first index (never
/// 0, which is "empty"); any other colour the nearest one.
struct ColourIndex {
    palette: Vec<Rgba>,
    exact: HashMap<u32, u8>,
    near: HashMap<u32, u8>,
}

impl ColourIndex {
    fn new(palette: &[Rgba]) -> Self {
        let mut exact = HashMap::new();
        for (i, c) in palette.iter().enumerate().skip(1) {
            exact.entry(rgba_u32(*c)).or_insert(i as u8);
        }
        ColourIndex { palette: palette.to_vec(), exact, near: HashMap::new() }
    }

    fn index(&mut self, v: u32) -> u8 {
        if let Some(&i) = self.exact.get(&v) {
            return i;
        }
        if let Some(&i) = self.near.get(&v) {
            return i;
        }
        let c = u32_rgba(v);
        let best = self
            .palette
            .iter()
            .enumerate()
            .skip(1)
            .min_by_key(|(_, p)| {
                let da = c.a as i64 - p.a as i64;
                c.distance(p) + 2 * da * da
            })
            .map_or(0, |(i, _)| i as u8);
        self.near.insert(v, best);
        best
    }
}

fn read_ids<T: ReadTxn>(txn: &T, name: &str) -> Vec<u64> {
    let Some(arr) = txn.get_array(name) else { return Vec::new() };
    let mut seen = HashSet::new();
    arr.iter(txn)
        .filter_map(|v| match v {
            Out::Any(Any::String(s)) => parse_id(&s),
            _ => None,
        })
        .filter(|id| seen.insert(*id))
        .collect()
}

fn read_palette<T: ReadTxn>(txn: &T) -> Vec<Rgba> {
    let mut p: Vec<Rgba> = match txn.get_array("palette") {
        Some(arr) => arr.iter(txn).filter_map(|v| colour_value(&v)).take(Document::MAX_COLORS).map(u32_rgba).collect(),
        None => Vec::new(),
    };
    if p.is_empty() {
        p.push(Rgba::new(0, 0, 0, 0));
    }
    p
}

fn map_get<T: ReadTxn>(txn: &T, m: &Option<MapRef>, key: &str) -> Option<Out> {
    m.as_ref()?.get(txn, key)
}

/// The shared document's parts. Cels are reused from `prev` when nothing about them changed (`touched`: the root
/// types changed since `prev`; None: anything may have).
fn read_snap<T: ReadTxn>(txn: &T, prev: &Snap, touched: Option<&HashSet<Arc<str>>>) -> Snap {
    let meta = txn.get_map("meta");
    let name = as_text(map_get(txn, &meta, "name")).unwrap_or_else(|| "Untitled".into());
    let canvas = as_bool(map_get(txn, &meta, "canvas")).unwrap_or(false);
    let palette = read_palette(txn);
    // Any palette change can change which index a colour gets, so every cel is read again.
    let palette_same = palette == prev.palette;
    let mut colours = ColourIndex::new(&palette);
    // Indexes whose colour comes earlier in the palette too: a cel that uses one reads differently (cells take the
    // first index of their colour), so it can't be reused from a local snapshot.
    let mut later_copy = [false; 256];
    for (i, c) in palette.iter().enumerate().skip(1) {
        later_copy[i] = palette[1..i].contains(c);
    }
    let any_copy = later_copy.contains(&true);

    let mut sheet_ids = if canvas { read_ids(txn, "sheets") } else { vec![MAIN_SHEET] };
    sheet_ids.retain(|&id| !canvas || id != MAIN_SHEET);
    sheet_ids.truncate(Canvas::MAX_SHEETS);
    if sheet_ids.is_empty() {
        // Everyone deleted the last sheets at once: every copy shows the same empty stand-in.
        sheet_ids.push(MAIN_SHEET);
    }

    let mut used_layers: HashSet<u64> = HashSet::new();
    let mut used_frames: HashSet<u64> = HashSet::new();
    let mut cells: u64 = 0;
    let mut sheets: Vec<SheetSnap> = Vec::new();
    for sid in sheet_ids {
        let props = txn.get_map(format!("s:{}", id_text(sid)));
        let dim = |k: &str, default: i64| as_int(map_get(txn, &props, k)).unwrap_or(default).clamp(1, Document::MAX_SIZE);
        let size = (dim("sx", 16), dim("sy", 16), if canvas { 1 } else { dim("sz", 1) });
        let at = |k: &str| as_int(map_get(txn, &props, k)).unwrap_or(0).clamp(-1_000_000, 1_000_000);
        let sheet_name = as_text(map_get(txn, &props, "name")).unwrap_or_default();
        let count = (size.0 * size.1 * size.2) as u64;

        let mut layer_ids: Vec<u64> = read_ids(txn, &format!("l:{}", id_text(sid)));
        layer_ids.retain(|id| used_layers.insert(*id));
        layer_ids.truncate(Document::MAX_LAYERS);
        if layer_ids.is_empty() {
            layer_ids.push(mix(sid ^ 0x4c41_5945_5200_0001));
        }
        let mut frame_ids: Vec<u64> = read_ids(txn, &format!("f:{}", id_text(sid)));
        frame_ids.retain(|id| used_frames.insert(*id));
        frame_ids.truncate(Document::MAX_FRAMES);
        if frame_ids.is_empty() {
            frame_ids.push(mix(sid ^ 0x4652_414d_4500_0001));
        }
        // Every layer × frame is a full grid in memory: the same bound as for files.
        while layer_ids.len() as u64 * frame_ids.len() as u64 * count + cells > Document::MAX_CELLS as u64 {
            if frame_ids.len() > 1 {
                frame_ids.pop();
            } else if layer_ids.len() > 1 {
                layer_ids.pop();
            } else {
                break;
            }
        }
        cells += layer_ids.len() as u64 * frame_ids.len() as u64 * count;

        let layers: Vec<Layer> = layer_ids
            .iter()
            .enumerate()
            .map(|(i, &lid)| {
                let p = txn.get_map(format!("lp:{}", id_text(lid)));
                Layer {
                    name: as_text(map_get(txn, &p, "name")).unwrap_or_else(|| format!("Layer {}", i + 1)),
                    visible: as_bool(map_get(txn, &p, "visible")).unwrap_or(true),
                    locked: as_bool(map_get(txn, &p, "locked")).unwrap_or(false),
                    id: Some(lid),
                }
            })
            .collect();
        let frames: Vec<Frame> = frame_ids
            .iter()
            .map(|&fid| {
                let p = txn.get_map(format!("fp:{}", id_text(fid)));
                Frame { duration: as_int(map_get(txn, &p, "duration")).unwrap_or(100).clamp(1, 600_000), id: Some(fid) }
            })
            .collect();

        let old = prev.sheets.iter().find(|s| s.id == sid && s.size == size);
        let cels: Vec<Vec<Grid>> = layer_ids
            .iter()
            .map(|&lid| {
                frame_ids
                    .iter()
                    .map(|&fid| {
                        let root: Arc<str> = format!("px:{}:{}", id_text(lid), id_text(fid)).into();
                        let reusable = palette_same && touched.is_some_and(|t| !t.contains(&root));
                        if reusable {
                            if let Some(g) = old.and_then(|o| Some(o.cels[o.layer(lid)?][o.frame(fid)?].clone())) {
                                if !any_copy || !g.data().iter().any(|&v| later_copy[v as usize]) {
                                    return g;
                                }
                            }
                        }
                        read_cel(txn, &root, size, &mut colours)
                    })
                    .collect()
            })
            .collect();
        sheets.push(SheetSnap { id: sid, name: sheet_name, x: at("x"), y: at("y"), size, layers, frames, cels });
    }
    Snap { name, canvas, palette, sheets }
}

/// A cel: its base (all its cells at once, see `encode_base`), then the cells set one by one since, each a colour
/// or Null for empty.
fn read_cel<T: ReadTxn>(txn: &T, root: &str, size: (i64, i64, i64), colours: &mut ColourIndex) -> Grid {
    let (sx, sy, sz) = size;
    let mut data = vec![0u8; (sx * sy * sz) as usize];
    let Some(m) = txn.get_map(root) else { return Grid::from_data(data) };
    if let Some(Out::Any(Any::Buffer(b))) = m.get(txn, BASE) {
        decode_base(&b, size, colours, &mut data);
    }
    for (k, v) in m.iter(txn) {
        let Some((x, y, z)) = parse_cell_key(k) else { continue };
        let c = match v {
            Out::Any(Any::Null) => 0,
            v => match colour_value(&v) {
                Some(c) => colours.index(c),
                None => continue,
            },
        };
        if x < sx && y < sy && z < sz {
            data[((y * sz + z) * sx + x) as usize] = c;
        }
    }
    Grid::from_data(data)
}

/// The key of a cel's base in its map (not a cell key: those are hex).
const BASE: &str = "base";

/// A cel's cells in one value: version 1, its size (3 × u16), its colours (u8 count, then 0xRRGGBBAA u32 each),
/// then for each cell (in the engine's order) 0 for empty or 1 + its colour's place, compressed (raw DEFLATE).
fn encode_base(side: &CelSide) -> Vec<u8> {
    let mut table: Vec<u32> = Vec::new();
    let mut place: HashMap<u32, u8> = HashMap::new();
    let cells: Vec<u8> = side
        .grid
        .data()
        .iter()
        .map(|&i| match side.colours[i as usize] {
            None => 0,
            Some(c) => *place.entry(c).or_insert_with(|| {
                table.push(c);
                table.len() as u8
            }),
        })
        .collect();
    let mut out = vec![1u8];
    for d in [side.size.0, side.size.1, side.size.2] {
        out.extend((d as u16).to_le_bytes());
    }
    out.push(table.len() as u8);
    for c in &table {
        out.extend(c.to_le_bytes());
    }
    let mut enc = flate2::write::DeflateEncoder::new(out, flate2::Compression::new(6));
    std::io::Write::write_all(&mut enc, &cells).expect("writes to memory");
    enc.finish().expect("writes to memory")
}

/// Reads a base into `data` (a cel of `size`); cells outside `size` are dropped. A damaged base is ignored.
fn decode_base(b: &[u8], size: (i64, i64, i64), colours: &mut ColourIndex, data: &mut [u8]) {
    use std::io::Read;
    if b.len() < 8 || b[0] != 1 {
        return;
    }
    let dim = |at: usize| u16::from_le_bytes([b[at], b[at + 1]]) as i64;
    let (bx, by, bz) = (dim(1), dim(3), dim(5));
    if !(1..=Document::MAX_SIZE).contains(&bx) || !(1..=Document::MAX_SIZE).contains(&by) || !(1..=Document::MAX_SIZE).contains(&bz) {
        return;
    }
    let n = b[7] as usize;
    let start = 8 + 4 * n;
    if b.len() < start {
        return;
    }
    let table: Vec<u8> = (0..n).map(|k| colours.index(u32::from_le_bytes(b[8 + 4 * k..12 + 4 * k].try_into().expect("4 bytes")))).collect();
    let count = (bx * by * bz) as usize;
    let mut cells = Vec::with_capacity(count);
    let read = flate2::read::DeflateDecoder::new(&b[start..]).take(count as u64).read_to_end(&mut cells);
    if read.is_err() || cells.len() != count {
        return;
    }
    let (sx, sy, sz) = size;
    for z in 0..bz.min(sz) {
        for y in 0..by.min(sy) {
            for x in 0..bx.min(sx) {
                let v = cells[((y * bz + z) * bx + x) as usize] as usize;
                data[((y * sz + z) * sx + x) as usize] = if v == 0 { 0 } else { table.get(v - 1).copied().unwrap_or(0) };
            }
        }
    }
}

// MARK: - writing local changes

/// One change to write, worked out before the transaction opens (root types can't be made inside one).
enum Op {
    Set(Arc<str>, &'static str, Any),
    Clear(Arc<str>),
    List(Arc<str>, Vec<u64>, Vec<u64>),
    Palette(Vec<u32>, Vec<u32>),
    Cel { root: Arc<str>, old: Option<CelSide>, new: CelSide, compatible: bool },
}

struct CelSide {
    grid: Grid,
    size: (i64, i64, i64),
    colours: Arc<Vec<Option<u32>>>,
}

fn root(prefix: &str, id: u64) -> Arc<str> {
    format!("{prefix}:{}", id_text(id)).into()
}

/// Whether a root type of the shared document is an array (true) or a map (false); None for names it never has.
fn root_kind(name: &str) -> Option<bool> {
    match name {
        "palette" | "sheets" => Some(true),
        "meta" => Some(false),
        _ if name.starts_with("l:") || name.starts_with("f:") => Some(true),
        _ if name.starts_with("s:") || name.starts_with("lp:") || name.starts_with("fp:") || name.starts_with("px:") => Some(false),
        _ => None,
    }
}

fn px_root(layer: u64, frame: u64) -> Arc<str> {
    format!("px:{}:{}", id_text(layer), id_text(frame)).into()
}

/// What makes `base` into `new`.
fn diff(base: &Snap, new: &Snap) -> Vec<Op> {
    let meta: Arc<str> = "meta".into();
    let mut ops = Vec::new();
    if base.name != new.name {
        ops.push(Op::Set(meta.clone(), "name", Any::from(new.name.as_str())));
    }
    if base.canvas != new.canvas {
        ops.push(Op::Set(meta, "canvas", Any::Bool(new.canvas)));
    }
    let colours = |p: &[Rgba]| -> Arc<Vec<Option<u32>>> {
        Arc::new((0..256).map(|i| if i == 0 { None } else { p.get(i).map(|c| rgba_u32(*c)) }).collect())
    };
    let (old_colours, new_colours) = (colours(&base.palette), colours(&new.palette));
    // Same index, same colour: cells whose index didn't change needn't be compared by colour.
    let compatible = base.palette.len() <= new.palette.len() && new.palette.starts_with(&base.palette);
    if base.palette != new.palette {
        ops.push(Op::Palette(base.palette.iter().map(|c| rgba_u32(*c)).collect(), new.palette.iter().map(|c| rgba_u32(*c)).collect()));
    }
    let ids = |s: &Snap| s.sheets.iter().map(|s| s.id).collect::<Vec<_>>();
    if new.canvas && ids(base) != ids(new) {
        ops.push(Op::List("sheets".into(), ids(base), ids(new)));
    }
    for s in &new.sheets {
        let b = base.sheets.iter().find(|b| b.id == s.id);
        let props = root("s", s.id);
        let fields: [(&'static str, Any, bool); 6] = [
            ("name", Any::from(s.name.as_str()), b.is_some_and(|b| b.name == s.name)),
            ("x", int_any(s.x), b.is_some_and(|b| b.x == s.x)),
            ("y", int_any(s.y), b.is_some_and(|b| b.y == s.y)),
            ("sx", int_any(s.size.0), b.is_some_and(|b| b.size.0 == s.size.0)),
            ("sy", int_any(s.size.1), b.is_some_and(|b| b.size.1 == s.size.1)),
            ("sz", int_any(s.size.2), b.is_some_and(|b| b.size.2 == s.size.2)),
        ];
        for (k, v, same) in fields {
            if !same {
                ops.push(Op::Set(props.clone(), k, v));
            }
        }
        let layer_ids: Vec<u64> = s.layers.iter().filter_map(|l| l.id).collect();
        let frame_ids: Vec<u64> = s.frames.iter().filter_map(|f| f.id).collect();
        let base_layers: Vec<u64> = b.map(|b| b.layers.iter().filter_map(|l| l.id).collect()).unwrap_or_default();
        let base_frames: Vec<u64> = b.map(|b| b.frames.iter().filter_map(|f| f.id).collect()).unwrap_or_default();
        if b.is_none() || base_layers != layer_ids {
            ops.push(Op::List(root("l", s.id), base_layers.clone(), layer_ids.clone()));
        }
        if b.is_none() || base_frames != frame_ids {
            ops.push(Op::List(root("f", s.id), base_frames.clone(), frame_ids.clone()));
        }
        for l in &s.layers {
            let lid = l.id.expect("ids are assigned before diffing");
            let bl = b.and_then(|b| b.layer(lid)).map(|i| &b.expect("found in b").layers[i]);
            let p = root("lp", lid);
            if bl.is_none_or(|bl| bl.name != l.name) {
                ops.push(Op::Set(p.clone(), "name", Any::from(l.name.as_str())));
            }
            if bl.is_none_or(|bl| bl.visible != l.visible) {
                ops.push(Op::Set(p.clone(), "visible", Any::Bool(l.visible)));
            }
            if bl.is_none_or(|bl| bl.locked != l.locked) {
                ops.push(Op::Set(p, "locked", Any::Bool(l.locked)));
            }
        }
        for f in &s.frames {
            let fid = f.id.expect("ids are assigned before diffing");
            let bf = b.and_then(|b| b.frame(fid)).map(|i| &b.expect("found in b").frames[i]);
            if bf.is_none_or(|bf| bf.duration != f.duration) {
                ops.push(Op::Set(root("fp", fid), "duration", int_any(f.duration)));
            }
        }
        for (li, l) in s.layers.iter().enumerate() {
            for (fi, f) in s.frames.iter().enumerate() {
                let (lid, fid) = (l.id.expect("assigned"), f.id.expect("assigned"));
                let old = b.and_then(|b| Some((b, b.layer(lid)?, b.frame(fid)?))).map(|(b, bl, bf)| CelSide {
                    grid: b.cels[bl][bf].clone(),
                    size: b.size,
                    colours: old_colours.clone(),
                });
                let grid = &s.cels[li][fi];
                if let Some(o) = &old {
                    if compatible && o.size == s.size && o.grid.same(grid) {
                        continue;
                    }
                }
                let new = CelSide { grid: grid.clone(), size: s.size, colours: new_colours.clone() };
                ops.push(Op::Cel { root: px_root(lid, fid), old, new, compatible });
            }
        }
    }
    // Pixels of removed layers, frames and sheets are cleared (their maps can't be removed): an undo puts them back.
    // Not those of a layer and frame still somewhere in the document.
    let mut kept: HashSet<(u64, u64)> = HashSet::new();
    for s in &new.sheets {
        for l in &s.layers {
            for f in &s.frames {
                kept.insert((l.id.expect("assigned"), f.id.expect("assigned")));
            }
        }
    }
    for b in &base.sheets {
        for l in &b.layers {
            for f in &b.frames {
                let pair = (l.id.expect("assigned"), f.id.expect("assigned"));
                if !kept.contains(&pair) {
                    ops.push(Op::Clear(px_root(pair.0, pair.1)));
                }
            }
        }
    }
    ops
}

fn op_root(op: &Op) -> (&Arc<str>, bool) {
    match op {
        Op::Set(r, ..) | Op::Clear(r) | Op::Cel { root: r, .. } => (r, false),
        Op::List(r, ..) => (r, true),
        Op::Palette(..) => unreachable!("handled apart"),
    }
}

/// Makes the list `arr` hold `new` (its last state seen here was `base`), changing as little as possible, so
/// layers someone else added or removed at the same time stay added or removed.
fn sync_list(txn: &mut TransactionMut, arr: &ArrayRef, base: &[u64], new: &[u64]) {
    let read = |txn: &TransactionMut| -> Vec<Option<u64>> {
        arr.iter(txn)
            .map(|v| match v {
                Out::Any(Any::String(s)) => parse_id(&s),
                _ => None,
            })
            .collect()
    };
    let wanted: HashSet<u64> = new.iter().copied().collect();
    let gone: HashSet<u64> = base.iter().copied().filter(|id| !wanted.contains(id)).collect();
    let items = read(txn);
    for (i, id) in items.iter().enumerate().rev() {
        if id.is_some_and(|id| gone.contains(&id)) {
            arr.remove(txn, i as u32);
        }
    }
    // What the list shows now, of the ids wanted.
    let visible = |items: &[Option<u64>]| -> Vec<u64> {
        let mut seen = HashSet::new();
        items.iter().filter_map(|v| *v).filter(|id| wanted.contains(id) && seen.insert(*id)).collect()
    };
    let now = visible(&read(txn));
    if now == new {
        return;
    }
    let mut it = new.iter();
    let in_order = now.iter().all(|id| it.any(|n| n == id));
    if in_order {
        for (k, id) in new.iter().enumerate() {
            let items = read(txn);
            if items.contains(&Some(*id)) {
                continue;
            }
            let at = if k == 0 { 0 } else { items.iter().position(|v| *v == Some(new[k - 1])).map_or(items.len(), |p| p + 1) };
            arr.insert(txn, at as u32, Any::from(id_text(*id)));
        }
        return;
    }
    // A move: write the list again (dropping first occurrences others re-inserted is left to readers, who keep
    // the first copy of each id).
    let len = arr.len(txn);
    arr.remove_range(txn, 0, len);
    for (i, id) in new.iter().enumerate() {
        arr.insert(txn, i as u32, Any::from(id_text(*id)));
    }
}

fn sync_palette(txn: &mut TransactionMut, arr: &ArrayRef, base: &[u32], new: &[u32]) {
    if new.starts_with(base) {
        for c in &new[base.len()..] {
            arr.push_back(txn, int_any(*c as i64));
        }
        return;
    }
    let len = arr.len(txn);
    arr.remove_range(txn, 0, len);
    for (i, c) in new.iter().enumerate() {
        arr.insert(txn, i as u32, int_any(*c as i64));
    }
}

fn write_cel(txn: &mut TransactionMut, map: &MapRef, old: Option<CelSide>, new: CelSide, compatible: bool) {
    let colour = |side: &CelSide, i: usize| side.colours[side.grid.data()[i] as usize];
    let (sx, sz) = (new.size.0, new.size.2);
    let count = new.grid.data().len();
    let mut changes: Vec<(usize, Option<u32>)> = Vec::new();
    let mut whole = true;
    if let Some(old) = old.filter(|o| o.size == new.size) {
        let (a, b) = (old.grid.data(), new.grid.data());
        for i in 0..count {
            if compatible && a[i] == b[i] {
                continue;
            }
            let (ca, cb) = (colour(&old, i), colour(&new, i));
            if ca != cb {
                changes.push((i, cb));
            }
        }
        // Small edits go cell by cell, so they merge with what others change at the same time; a change to most
        // of the cel (a flip, a style) writes a new base, which costs far less.
        whole = changes.len() > (count / 8).max(64);
    }
    if !whole {
        let has_base = map.get(txn, BASE).is_some();
        for (i, c) in changes {
            let i = i as i64;
            let key = cell_key(i % sx, i / (sx * sz), (i / sx) % sz);
            match c {
                Some(c) => {
                    map.insert(txn, key, int_any(c as i64));
                }
                None if has_base => {
                    map.insert(txn, key, Any::Null);
                }
                None => {
                    map.remove(txn, &key);
                }
            }
        }
        return;
    }
    // A new cel, one whose size changed or most of one: a new base, and the cells seen here set one by one go
    // (cells someone else sets at the same time stay, over the base).
    let keys: Vec<String> = map.keys(txn).filter(|k| *k != BASE).map(String::from).collect();
    for k in keys {
        map.remove(txn, &k);
    }
    if new.grid.data().iter().any(|&v| new.colours[v as usize].is_some()) {
        map.insert(txn, BASE, Any::Buffer(encode_base(&new).into()));
    } else if map.get(txn, BASE).is_some() {
        map.remove(txn, BASE);
    }
}

// MARK: - the shared document

/// A shared document: its Yjs copy, the parts last seen in it, the updates to send, and per-person undo.
pub struct Collab {
    /// Dropped before `doc`: it unsubscribes from it.
    undo: UndoManager,
    doc: Doc,
    base: Snap,
    ids: IdGen,
    /// Updates made here (edits, undo, redo) waiting to be sent.
    outbox: Arc<Mutex<Vec<Vec<u8>>>>,
    /// Root types changed by the transactions since this was last emptied.
    touched: Arc<Mutex<HashSet<Arc<str>>>>,
    scoped: HashSet<Arc<str>>,
    /// Root types known here as maps or arrays. yrs reports no changes in a root someone else made until it is
    /// typed here, so each is typed as soon as it arrives.
    typed: HashSet<Arc<str>>,
    undo_labels: Vec<String>,
    /// Updates that arrived before others they follow (see `apply`), and their size in bytes.
    held: Vec<Vec<u8>>,
    held_bytes: usize,
    redo_labels: Vec<String>,
}

impl Collab {
    /// Shares `doc` (ids are given to its sheets, layers and frames; `doc` may change to what the shared copy
    /// holds, e.g. palette duplicates merged), or joins a room whose state is `state` (then `doc` becomes it).
    /// `client` must be unique in the room: a random number below 2^53.
    pub(crate) fn new(client: u64, doc: &mut Document, state: Option<&[u8]>) -> Result<Collab, PcError> {
        if client == 0 || client >= 1 << 53 {
            return Err(PcError::invalid("the client id must be a number from 1 to 2^53 - 1"));
        }
        let guid: Arc<str> = format!("openpixel-{client:x}").into();
        let ydoc = Doc::with_options(yrs::Options::with_guid_and_client_id(guid, yrs::block::ClientID::new(client)));
        let outbox: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let touched: Arc<Mutex<HashSet<Arc<str>>>> = Arc::default();
        {
            let out = outbox.clone();
            ydoc.observe_update_v2("openpixel:outbox", move |txn, e| {
                let skip = txn.origin().is_some_and(|o| *o == Origin::from(REMOTE) || *o == Origin::from(INIT));
                if !skip {
                    out.lock().expect("not poisoned").push(e.update.clone());
                }
            })
            .map_err(|_| PcError::invalid("the shared document is busy"))?;
            let t = touched.clone();
            ydoc.observe_after_transaction("openpixel:touched", move |txn| {
                let mut t = t.lock().expect("not poisoned");
                for b in txn.changed_parent_types() {
                    if let BranchID::Root(name) = b.id() {
                        t.insert(name);
                    }
                }
            })
            .map_err(|_| PcError::invalid("the shared document is busy"))?;
        }
        let mut options: UndoOptions<()> = UndoOptions {
            // Every edit is its own undo step: never merged with the one before.
            capture_timeout_millis: 0,
            tracked_origins: HashSet::new(),
            capture_transaction: None,
            timestamp: Arc::new(|| 0u64),
            init_undo_stack: Vec::new(),
            init_redo_stack: Vec::new(),
        };
        options.tracked_origins.insert(Origin::from(LOCAL));
        let undo = UndoManager::with_options(options);
        let empty = Snap { name: String::new(), canvas: false, palette: Vec::new(), sheets: Vec::new() };
        let mut c = Collab {
            undo,
            doc: ydoc,
            base: empty,
            ids: IdGen::new(client),
            outbox,
            touched,
            scoped: HashSet::new(),
            typed: HashSet::new(),
            undo_labels: Vec::new(),
            held: Vec::new(),
            held_bytes: 0,
            redo_labels: Vec::new(),
        };
        // The undo manager watches the document from its first root on.
        c.scope(&["meta".into()]);
        match state {
            Some(bytes) => {
                c.apply(bytes, INIT)?;
                let snap = {
                    let txn = c.doc.transact();
                    read_snap(&txn, &c.base, None)
                };
                c.base = snap;
                *doc = c.base.build(None, 0);
            }
            None => {
                assign_ids(doc, &mut c.ids);
                let new = Snap::of(doc);
                let base = c.base.clone();
                c.write(&base, &new, INIT);
                let snap = {
                    let txn = c.doc.transact();
                    read_snap(&txn, &new, None)
                };
                if snap != new {
                    *doc = snap.build(doc.canvas.as_ref().and_then(|cv| cv.sheets[cv.active].id), doc.active_sheet());
                }
                c.base = snap;
            }
        }
        c.touched.lock().expect("not poisoned").clear();
        c.outbox.lock().expect("not poisoned").clear();
        Ok(c)
    }

    /// Adds root types to what undo watches, making them if needed (never inside a transaction).
    fn scope(&mut self, names: &[Arc<str>]) {
        for n in names {
            if self.scoped.contains(n) {
                continue;
            }
            self.typed.insert(n.clone());
            if root_kind(n) == Some(true) {
                let a = self.doc.get_or_insert_array(n.clone());
                self.undo.expand_scope(&self.doc, &a);
            } else {
                let m = self.doc.get_or_insert_map(n.clone());
                self.undo.expand_scope(&self.doc, &m);
            }
            self.scoped.insert(n.clone());
        }
    }

    /// Writes what makes `base` into `new`, in one transaction.
    fn write(&mut self, base: &Snap, new: &Snap, origin: &str) {
        let ops = diff(base, new);
        if ops.is_empty() {
            return;
        }
        let mut names: Vec<Arc<str>> = Vec::new();
        for op in &ops {
            match op {
                Op::Palette(..) => names.push("palette".into()),
                _ => names.push(op_root(op).0.clone()),
            }
        }
        names.sort();
        names.dedup();
        self.scope(&names);
        let maps: HashMap<Arc<str>, MapRef> = names
            .iter()
            .filter(|n| root_kind(n) != Some(true))
            .map(|n| (n.clone(), self.doc.get_or_insert_map(n.clone())))
            .collect();
        let arrays: HashMap<Arc<str>, ArrayRef> = names
            .iter()
            .filter(|n| root_kind(n) == Some(true))
            .map(|n| (n.clone(), self.doc.get_or_insert_array(n.clone())))
            .collect();
        let mut txn = self.doc.transact_mut_with(origin);
        for op in ops {
            match op {
                Op::Set(r, k, v) => {
                    maps[&r].insert(&mut txn, k, v);
                }
                Op::Clear(r) => maps[&r].clear(&mut txn),
                Op::List(r, b, n) => sync_list(&mut txn, &arrays[&r], &b, &n),
                Op::Palette(b, n) => sync_palette(&mut txn, &arrays["palette"], &b, &n),
                Op::Cel { root, old, new, compatible } => write_cel(&mut txn, &maps[&root], old, new, compatible),
            }
        }
    }

    /// Applies an update, or holds it while it starts past what this copy has of someone (their earlier changes
    /// haven't arrived yet): yrs 0.28 can then lose track of it and never apply it, even once the rest arrives.
    /// Held updates are tried again after each one applied.
    fn apply(&mut self, bytes: &[u8], origin: &str) -> Result<(), PcError> {
        let update = Update::decode_v2(bytes).map_err(|_| PcError::invalid("the shared update is damaged"))?;
        if self.ahead(&update) {
            self.hold(bytes);
            return Ok(());
        }
        {
            let mut txn = self.doc.transact_mut_with(origin);
            txn.apply_update(update).map_err(|_| PcError::invalid("the shared update could not be applied"))?;
        }
        loop {
            let ready = self.held.iter().position(|b| Update::decode_v2(b).is_ok_and(|u| !self.ahead(&u)));
            let Some(i) = ready else { break };
            let bytes = self.held.remove(i);
            self.held_bytes -= bytes.len();
            if let Ok(u) = Update::decode_v2(&bytes) {
                let mut txn = self.doc.transact_mut_with(origin);
                let _ = txn.apply_update(u);
            }
        }
        self.type_new_roots();
        Ok(())
    }

    /// True when `update` starts past what this copy has of one of its authors.
    fn ahead(&self, update: &Update) -> bool {
        let have = self.doc.transact().state_vector();
        update.state_vector_lower().iter().any(|(client, &clock)| clock > have.get(client))
    }

    fn hold(&mut self, bytes: &[u8]) {
        // Bounded: past it the oldest go (the host's next sync with the room brings them again).
        while !self.held.is_empty() && (self.held.len() >= MAX_HELD || self.held_bytes + bytes.len() > MAX_HELD_BYTES) {
            let gone = self.held.remove(0);
            self.held_bytes -= gone.len();
        }
        self.held_bytes += bytes.len();
        self.held.push(bytes.to_vec());
    }

    /// Types the root types that arrived untyped, and counts them as changed (their changes went unreported).
    fn type_new_roots(&mut self) {
        let new: Vec<Arc<str>> = {
            let txn = self.doc.transact();
            txn.root_refs().map(|(n, _)| n).filter(|n| !self.typed.contains(*n)).map(Arc::from).collect()
        };
        if new.is_empty() {
            return;
        }
        for n in &new {
            match root_kind(n) {
                Some(true) => {
                    self.doc.get_or_insert_array(n.clone());
                }
                Some(false) => {
                    self.doc.get_or_insert_map(n.clone());
                }
                None => {}
            }
            self.typed.insert(n.clone());
        }
        self.touched.lock().expect("not poisoned").extend(new);
    }

    fn take_touched(&mut self) -> HashSet<Arc<str>> {
        std::mem::take(&mut *self.touched.lock().expect("not poisoned"))
    }

    /// Records a local edit: `doc` is the document after it. Ids are given to new sheets, layers and frames. Returns
    /// the document as everyone will see it when that differs from `doc` (a palette over 256 colours after a
    /// colour someone else added at the same time, or duplicate colours merged).
    pub(crate) fn commit(&mut self, doc: &mut Document, label: &str) -> Option<Snap> {
        assign_ids(doc, &mut self.ids);
        let new = Snap::of(doc);
        if new == self.base {
            return None;
        }
        let before = self.undo.undo_stack().len();
        let base = std::mem::replace(&mut self.base, new.clone());
        self.take_touched();
        self.write(&base, &new, LOCAL);
        let touched = self.take_touched();
        if self.undo.undo_stack().len() > before {
            self.undo_labels.push(label.to_string());
            self.redo_labels.clear();
        }
        self.trim_labels();
        // Cels made with another palette can read differently now (a colour that had left the palette shows as
        // the nearest one, and comes back exactly when the colour does): after a palette change all are read.
        let seen = {
            let txn = self.doc.transact();
            read_snap(&txn, &new, (base.palette == new.palette).then_some(&touched))
        };
        if seen == new {
            return None;
        }
        self.base = seen.clone();
        Some(seen)
    }

    /// Applies an update from someone else. Returns the document's new parts when they changed.
    pub(crate) fn receive(&mut self, update: &[u8]) -> Result<Option<Snap>, PcError> {
        self.take_touched();
        self.apply(update, REMOTE)?;
        self.refresh()
    }

    fn refresh(&mut self) -> Result<Option<Snap>, PcError> {
        let touched = self.take_touched();
        if touched.is_empty() {
            return Ok(None);
        }
        let snap = {
            let txn = self.doc.transact();
            read_snap(&txn, &self.base, Some(&touched))
        };
        if snap == self.base {
            return Ok(None);
        }
        self.base = snap.clone();
        Ok(Some(snap))
    }

    fn trim_labels(&mut self) {
        let (u, r) = (self.undo.undo_stack().len(), self.undo.redo_stack().len());
        while self.undo_labels.len() < u {
            self.undo_labels.insert(0, "Edit".into());
        }
        while self.redo_labels.len() < r {
            self.redo_labels.insert(0, "Edit".into());
        }
        let (ul, rl) = (self.undo_labels.len(), self.redo_labels.len());
        self.undo_labels.drain(..ul - u);
        self.redo_labels.drain(..rl - r);
    }

    /// Takes back your own last change (not other people's). Returns its label and the new parts, or None when
    /// there is nothing to undo.
    pub(crate) fn undo(&mut self) -> Option<(String, Option<Snap>)> {
        self.take_touched();
        if !self.undo.undo_blocking() {
            return None;
        }
        let label = self.undo_labels.pop().unwrap_or_else(|| "Edit".into());
        self.redo_labels.push(label.clone());
        self.trim_labels();
        Some((label, self.refresh().ok().flatten()))
    }

    /// Makes your last undone change again.
    pub(crate) fn redo(&mut self) -> Option<(String, Option<Snap>)> {
        self.take_touched();
        if !self.undo.redo_blocking() {
            return None;
        }
        let label = self.redo_labels.pop().unwrap_or_else(|| "Edit".into());
        self.undo_labels.push(label.clone());
        self.trim_labels();
        Some((label, self.refresh().ok().flatten()))
    }

    pub(crate) fn undo_labels(&self) -> &[String] {
        &self.undo_labels
    }
    pub(crate) fn redo_labels(&self) -> &[String] {
        &self.redo_labels
    }

    /// Updates made here since the last call, to send to everyone else.
    pub(crate) fn take_updates(&mut self) -> Vec<Vec<u8>> {
        std::mem::take(&mut *self.outbox.lock().expect("not poisoned"))
    }

    /// The whole shared document as one update (v2).
    pub(crate) fn encode_state(&self) -> Vec<u8> {
        self.doc.transact().encode_state_as_update_v2(&StateVector::default())
    }

    /// What this copy has seen (a state vector, v1 encoding as y-protocols' sync step 1 sends it).
    pub(crate) fn encode_state_vector(&self) -> Vec<u8> {
        self.doc.transact().state_vector().encode_v1()
    }

    /// What someone who has seen `state_vector` is missing (v2 update), for y-protocols' sync step 2.
    pub(crate) fn encode_diff(&self, state_vector: &[u8]) -> Result<Vec<u8>, PcError> {
        let sv = StateVector::decode_v1(state_vector).map_err(|_| PcError::invalid("the state vector is damaged"))?;
        Ok(self.doc.transact().encode_state_as_update_v2(&sv))
    }
}
