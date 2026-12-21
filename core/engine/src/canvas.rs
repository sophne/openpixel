//! Canvas files: several 2D sheets on one board, sharing one palette (like the frames of a design tool).
//!
//! The sheets live inside the document (`Document::canvas`), so undo, batches and saving cover them with no extra
//! work: the document's own layers, frames and cels are the active sheet, and every tool that draws acts on it.
//! A `sheet` argument on any tool makes that sheet active for the one call; `set_active sheet=` (or a click in
//! the editor) switches for good. Switching is not an undo step: undo brings back the sheet the change was made on.
use std::sync::Arc;

use serde_json::json;

use crate::args::Args;
use crate::engine::Engine;
use crate::formats::image_files;
use crate::io::{self, paths};
use crate::model::{Canvas, Document, Rgba, Sheet};
use crate::palettes;
use crate::render::Picture;
use crate::{obj, Json, JsonMap, PcError, ToolOutput};

/// Tools that read `sheet` themselves; for every other tool it picks the sheet the call acts on.
pub const SHEET_TOOLS: [&str; 7] = ["set_active", "set_sheet", "delete_sheet", "duplicate_sheet", "move_sheet", "render_canvas", "export_canvas"];

/// Tools a canvas refuses: its sheets are flat pictures.
const NOT_ON_A_CANVAS: [&str; 1] = ["extrude_to_3d"];

/// FNV-1a (64 bits) of a sheet's size and composite, as hex: the editor keeps the pictures it already has.
pub fn fnv_hash(w: i64, h: i64, data: &[u8]) -> String {
    let mut x: u64 = 0xcbf2_9ce4_8422_2325;
    let mut eat = |b: u8| {
        x ^= b as u64;
        x = x.wrapping_mul(0x0000_0100_0000_01b3);
    };
    for b in w.to_le_bytes().iter().chain(h.to_le_bytes().iter()) {
        eat(*b);
    }
    for &b in data {
        eat(b);
    }
    format!("{x:016x}")
}

/// A sheet's pixels at 1:1: image rows top first (the document's y grows up), palette colours, index 0 clear.
pub fn sheet_picture(d: &Document, frame: usize) -> Result<Picture, PcError> {
    let (w, h) = (d.sx(), d.sy());
    let mut pic = Picture::clear(w, h)?;
    let g = d.composite(frame.min(d.frames.len().saturating_sub(1)));
    for row in 0..h {
        for x in 0..w {
            let v = g[d.index(x, h - 1 - row, 0)];
            if v != 0 {
                pic.set_pixel((row * w + x) as usize, d.color(v));
            }
        }
    }
    Ok(pic)
}

impl Engine {
    /// True for a canvas file (several sheets).
    pub fn is_canvas(&self) -> bool {
        self.doc.is_canvas()
    }

    fn canvas(&self) -> Result<&Canvas, PcError> {
        self.doc.canvas.as_deref().ok_or_else(|| PcError::invalid("this file is not a canvas (new_canvas makes one)"))
    }

    /// A sheet named by index or by name.
    pub(crate) fn sheet_index(&self, v: Option<&Json>) -> Result<usize, PcError> {
        let c = self.canvas()?;
        match v {
            None => Ok(c.active),
            Some(Json::String(name)) => c
                .sheets
                .iter()
                .position(|s| s.name.eq_ignore_ascii_case(name))
                .ok_or_else(|| PcError::invalid(format!("no sheet called {name}; sheets: {}", c.sheets.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(", ")))),
            Some(v) => {
                let i = crate::args::exact_int(v).ok_or_else(|| PcError::invalid("sheet must be an index or a name"))?;
                if i < 0 || i as usize >= c.sheets.len() {
                    return Err(PcError::invalid(format!("sheet must be 0-{}", c.sheets.len() - 1)));
                }
                Ok(i as usize)
            }
        }
    }

    /// Before a tool runs: refuses what a canvas can't do, and makes the `sheet` it names active for the call.
    /// Returns what to put back afterwards (sheet, layer, frame).
    pub(crate) fn enter_sheet(&mut self, name: &str, a: &Args) -> Result<Option<(usize, usize, usize)>, PcError> {
        if self.is_canvas() && NOT_ON_A_CANVAS.contains(&name) {
            return Err(PcError::invalid(format!("{name} works on a sprite or model, not on a canvas of sheets")));
        }
        if SHEET_TOOLS.contains(&name) || !a.has("sheet") {
            return Ok(None);
        }
        let i = self.sheet_index(a.get("sheet"))?;
        let back = (self.doc.active_sheet(), self.active_layer, self.active_frame);
        if !self.doc.activate_sheet(i) {
            return Ok(None);
        }
        self.active_layer = if back.0 == i { back.1 } else { 0 };
        self.active_frame = 0;
        Ok(Some(back))
    }

    /// After the tool: the sheet that was active before goes back (if the file is still that canvas).
    pub(crate) fn leave_sheet(&mut self, back: (usize, usize, usize)) {
        if back.0 < self.doc.sheet_count() && self.doc.activate_sheet(back.0) {
            self.active_layer = back.1.min(self.doc.layers.len().saturating_sub(1));
            self.active_frame = back.2.min(self.doc.frames.len().saturating_sub(1));
        }
    }

    /// Makes sheet `i` the one being edited, for good (not an undo step).
    pub(crate) fn select_sheet(&mut self, i: usize) -> bool {
        if !self.doc.activate_sheet(i) {
            return false;
        }
        self.active_layer = 0;
        self.active_frame = 0;
        self.revision += 1;
        self.changed("set_active");
        true
    }

    /// Where a new sheet goes: right of the rightmost one, top-aligned with the active sheet.
    fn next_spot(&self) -> (i64, i64) {
        let Some(c) = self.doc.canvas.as_deref() else { return (0, 0) };
        let mut right = i64::MIN;
        for s in &c.sheets {
            let w = s.doc.as_ref().map_or(self.doc.sx(), Document::sx);
            right = right.max(s.x + w);
        }
        (right + Canvas::GAP, c.sheets[c.active].y)
    }

    /// Sheet size from arguments, defaulting to the active sheet's.
    fn sheet_size(&self, a: &Args) -> Result<(i64, i64), PcError> {
        let (w, h) = (a.int_or("width", self.doc.sx()), a.int_or("height", self.doc.sy()));
        Document::check_size(w, h, 1)?;
        Ok((w, h))
    }

    /// What get_model_info adds for a canvas.
    pub(crate) fn canvas_info(&self) -> Option<JsonMap> {
        let c = self.doc.canvas.as_deref()?;
        let (mut x0, mut y0, mut x1, mut y1) = (i64::MAX, i64::MAX, i64::MIN, i64::MIN);
        let sheets: Vec<Json> = c
            .sheets
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let d = s.doc.as_ref().unwrap_or(&self.doc);
                x0 = x0.min(s.x);
                y0 = y0.min(s.y);
                x1 = x1.max(s.x + d.sx());
                y1 = y1.max(s.y + d.sy());
                json!({"index": i, "name": s.name, "x": s.x, "y": s.y, "size": [d.sx(), d.sy()], "layers": d.layers.len(), "frames": d.frames.len()})
            })
            .collect();
        Some(obj(json!({
            "sheets": sheets, "active_sheet": c.active, "sheet_name": c.sheets[c.active].name,
            "bounds": {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0},
        })))
    }

    /// What ui_state adds for a canvas: every sheet's place and a hash of its picture, and the pictures (palette
    /// indexes in the document's storage order, base64) of the other sheets the editor does not have yet.
    pub(crate) fn canvas_ui(&self, known: &[String]) -> Option<JsonMap> {
        use base64::Engine as _;
        let c = self.doc.canvas.as_deref()?;
        let mut composites = JsonMap::new();
        let mut sheets: Vec<Json> = Vec::new();
        for (i, s) in c.sheets.iter().enumerate() {
            let d = s.doc.as_ref().unwrap_or(&self.doc);
            let g = d.composite(0);
            let hash = fnv_hash(d.sx(), d.sy(), &g);
            if i != c.active && !known.contains(&hash) && !composites.contains_key(&hash) {
                composites.insert(hash.clone(), json!(base64::engine::general_purpose::STANDARD.encode(&g)));
            }
            sheets.push(json!({"index": i, "name": s.name, "x": s.x, "y": s.y, "w": d.sx(), "h": d.sy(), "hash": hash}));
        }
        Some(obj(json!({"active": c.active, "sheets": sheets, "composites": composites})))
    }

    /// The whole board as one picture: every sheet at its place, `padding` pixels around, then scaled.
    fn canvas_picture(&self, a: &Args) -> Result<Picture, PcError> {
        let c = self.canvas()?;
        let frame = a.int_or("frame", 0).max(0) as usize;
        let scale = a.int_or("scale", 1).clamp(1, 32);
        let pad = a.int_or("padding", 0).clamp(0, 256);
        let bg = match a.string("background") {
            None | Some("transparent") => Rgba::new(0, 0, 0, 0),
            Some(h) => Rgba::parse(h).ok_or_else(|| PcError::invalid("background must be a hex colour or transparent"))?,
        };
        let (mut x0, mut y0, mut x1, mut y1) = (i64::MAX, i64::MAX, i64::MIN, i64::MIN);
        let mut pics: Vec<(i64, i64, Picture)> = Vec::new();
        for i in 0..c.sheets.len() {
            let d = self.doc.sheet_doc(i).expect("a sheet of this canvas");
            let s = &c.sheets[i];
            x0 = x0.min(s.x);
            y0 = y0.min(s.y);
            x1 = x1.max(s.x + d.sx());
            y1 = y1.max(s.y + d.sy());
            pics.push((s.x, s.y, sheet_picture(&d, frame)?));
        }
        let (w, h) = (x1 - x0 + 2 * pad, y1 - y0 + 2 * pad);
        if w * scale > 16_384 || h * scale > 16_384 {
            return Err(PcError::invalid(format!("the canvas would be {}×{} pixels: use a smaller scale", w * scale, h * scale)));
        }
        let mut out = Picture::new(w, h, bg)?;
        for (x, y, p) in &pics {
            out.blit(p, x - x0 + pad, y - y0 + pad);
        }
        Ok(if scale > 1 { out.resized_nearest((w * scale) as usize, (h * scale) as usize) } else { out })
    }

    /// The canvas tools. None for any other tool name.
    pub(crate) fn run_canvas(&mut self, name: &str, a: &Args) -> Option<Result<ToolOutput, PcError>> {
        Some(match name {
            "new_canvas" => self.new_canvas(a),
            "add_sheet" => self.add_sheet(a),
            "duplicate_sheet" => self.duplicate_sheet(a),
            "delete_sheet" => self.delete_sheet(a),
            "set_sheet" => self.set_sheet(a),
            "move_sheet" => self.move_sheet(a),
            "render_canvas" => self.canvas_picture(a).map(|pic| {
                let json = obj(json!({"width": pic.width, "height": pic.height, "sheets": self.doc.sheet_count()}));
                ToolOutput::with_images(json, vec![image_files::png(&pic)])
            }),
            "export_canvas" => self.export_canvas(a),
            _ => return None,
        })
    }

    fn new_canvas(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let (w, h) = (a.int_or("width", 32), a.int_or("height", 32));
        Document::check_size(w, h, 1)?;
        let count = a.int_or("sheets", 1).clamp(1, 16) as usize;
        let preset = a.string("palette").unwrap_or("db32");
        let Some(mut pal) = palettes::named(preset) else {
            return Err(PcError::invalid(format!("unknown palette {}; use {}", preset, palettes::names().join(", "))));
        };
        if let Some(locked) = self.style.as_ref().and_then(|s| s.palette.clone()) {
            pal = locked;
        }
        let name = a.string("name").unwrap_or("Untitled").to_string();
        let out = self.edit_bypassing_lock("New canvas", move |_, d| {
            *d = Document::new(name, w, h, 1, Some(pal));
            let sheets = (0..count)
                .map(|i| Sheet {
                    name: format!("Sheet {}", i + 1),
                    x: i as i64 * (w + Canvas::GAP),
                    y: 0,
                    doc: if i == 0 { None } else { Some(Document::new("", w, h, 1, Some(Vec::new()))) },
                    id: None,
                })
                .collect();
            d.canvas = Some(Arc::new(Canvas { sheets, active: 0 }));
            Ok(JsonMap::new())
        })?;
        self.active_layer = 0;
        self.active_frame = 0;
        self.path = None;
        self.dirty = false;
        self.changed("new_canvas");
        let mut info = self.info();
        for (k, v) in out.json {
            info.entry(k).or_insert(v);
        }
        Ok(ToolOutput::new(info))
    }

    fn add_sheet(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let c = self.canvas()?;
        if c.sheets.len() >= Canvas::MAX_SHEETS {
            return Err(PcError::invalid(format!("a canvas holds at most {} sheets", Canvas::MAX_SHEETS)));
        }
        let (w, h) = self.sheet_size(a)?;
        let spot = self.next_spot();
        let (x, y) = (a.int_or("x", spot.0), a.int_or("y", spot.1));
        let name = a.string("name").map(String::from).unwrap_or_else(|| format!("Sheet {}", c.sheets.len() + 1));
        let mut index = 0;
        let out = self.edit("Add sheet", |_, d| {
            let c = Arc::make_mut(d.canvas.as_mut().expect("a canvas"));
            c.sheets.push(Sheet { name, x, y, doc: Some(Document::new("", w, h, 1, Some(Vec::new()))), id: None });
            index = c.sheets.len() - 1;
            d.activate_sheet(index);
            Ok(JsonMap::new())
        })?;
        self.active_layer = 0;
        self.active_frame = 0;
        Ok(self.sheet_answer(index, out))
    }

    fn duplicate_sheet(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let from = self.sheet_index(a.get("sheet"))?;
        let c = self.canvas()?;
        if c.sheets.len() >= Canvas::MAX_SHEETS {
            return Err(PcError::invalid(format!("a canvas holds at most {} sheets", Canvas::MAX_SHEETS)));
        }
        let src = self.doc.sheet_doc(from).expect("a sheet").into_owned();
        let s = &c.sheets[from];
        let (x, y) = (a.int_or("x", s.x + src.sx() + Canvas::GAP), a.int_or("y", s.y));
        let name = a.string("name").map(String::from).unwrap_or_else(|| format!("{} copy", s.name));
        let mut index = 0;
        let out = self.edit("Duplicate sheet", |_, d| {
            let mut copy = src;
            copy.name = String::new();
            copy.palette = Vec::new();
            copy.canvas = None;
            let c = Arc::make_mut(d.canvas.as_mut().expect("a canvas"));
            index = from + 1;
            c.sheets.insert(index, Sheet { name, x, y, doc: Some(copy), id: None });
            if c.active >= index {
                c.active += 1;
            }
            d.activate_sheet(index);
            Ok(JsonMap::new())
        })?;
        self.active_layer = 0;
        self.active_frame = 0;
        Ok(self.sheet_answer(index, out))
    }

    fn delete_sheet(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let i = self.sheet_index(a.get("sheet"))?;
        let c = self.canvas()?;
        if c.sheets.len() <= 1 {
            return Err(PcError::invalid("a canvas keeps at least one sheet"));
        }
        let name = c.sheets[i].name.clone();
        let out = self.edit("Delete sheet", |_, d| {
            if d.active_sheet() == i {
                d.activate_sheet(if i == 0 { 1 } else { i - 1 });
            }
            let c = Arc::make_mut(d.canvas.as_mut().expect("a canvas"));
            c.sheets.remove(i);
            if c.active > i {
                c.active -= 1;
            }
            Ok(obj(json!({"deleted": name})))
        })?;
        self.active_layer = self.active_layer.min(self.doc.layers.len().saturating_sub(1));
        self.active_frame = self.active_frame.min(self.doc.frames.len().saturating_sub(1));
        let active = self.doc.active_sheet();
        Ok(self.sheet_answer(active, out))
    }

    fn set_sheet(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let i = self.sheet_index(a.get("sheet"))?;
        if a.has("active") || (!a.has("name") && !a.has("x") && !a.has("y")) {
            return Err(PcError::invalid("give name, x or y (set_active sheet=… switches sheets)"));
        }
        let name = match a.string("name").map(str::trim) {
            Some("") => return Err(PcError::invalid("a sheet needs a name")),
            Some(n) => Some(n.chars().take(80).collect::<String>()),
            None => None,
        };
        let clamp = |v: i64| v.clamp(-1_000_000, 1_000_000);
        let (x, y) = (a.int("x").map(clamp), a.int("y").map(clamp));
        let label = if name.is_some() { "Rename sheet" } else { "Move sheet" };
        let out = self.edit(label, |_, d| {
            let s = &mut Arc::make_mut(d.canvas.as_mut().expect("a canvas")).sheets[i];
            if let Some(n) = name {
                s.name = n;
            }
            s.x = x.unwrap_or(s.x);
            s.y = y.unwrap_or(s.y);
            Ok(JsonMap::new())
        })?;
        Ok(self.sheet_answer(i, out))
    }

    fn move_sheet(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let from = self.sheet_index(a.get("sheet"))?;
        let n = self.canvas()?.sheets.len();
        let to = a.req("to")?;
        if to < 0 || to as usize >= n {
            return Err(PcError::invalid(format!("to must be 0-{}", n - 1)));
        }
        let to = to as usize;
        let out = self.edit("Reorder sheets", |_, d| {
            let c = Arc::make_mut(d.canvas.as_mut().expect("a canvas"));
            let was = c.active;
            let s = c.sheets.remove(from);
            c.sheets.insert(to, s);
            // The active sheet keeps being the active one wherever it went.
            c.active = if was == from {
                to
            } else {
                let mut i = was;
                if from < i {
                    i -= 1;
                }
                if to <= i {
                    i += 1;
                }
                i
            };
            Ok(JsonMap::new())
        })?;
        Ok(self.sheet_answer(to, out))
    }

    fn export_canvas(&mut self, a: &Args) -> Result<ToolOutput, PcError> {
        let c = self.canvas()?;
        let mut u = self.file_path(a.req_string("path")?);
        if paths::extension(&u).to_lowercase() != "png" {
            u = paths::append_extension(&u, "png");
        }
        io::create_parent(self.io.as_ref(), &u)?;
        if !a.bool("each", false) {
            let pic = self.canvas_picture(a)?;
            io::write_file(self.io.as_ref(), &u, &image_files::png(&pic))?;
            return Ok(ToolOutput::new(obj(json!({"path": u, "width": pic.width, "height": pic.height}))));
        }
        // One PNG per sheet: <name>-<sheet>.png beside the path given.
        let scale = a.int_or("scale", 1).clamp(1, 32);
        let frame = a.int_or("frame", 0).max(0) as usize;
        let stem = paths::without_extension(&u).to_string();
        let mut files: Vec<String> = Vec::new();
        let mut used: Vec<String> = Vec::new();
        for i in 0..c.sheets.len() {
            let mut part: String = c.sheets[i].name.chars().map(|ch| if ch.is_alphanumeric() || ch == '-' || ch == '_' { ch } else { '-' }).collect();
            part = part.trim_matches('-').to_string();
            if part.is_empty() || used.contains(&part) {
                part = format!("{}{}", if part.is_empty() { "sheet-" } else { "" }, if part.is_empty() { (i + 1).to_string() } else { format!("{part}-{}", i + 1) });
            }
            used.push(part.clone());
            let d = self.doc.sheet_doc(i).expect("a sheet");
            let mut pic = sheet_picture(&d, frame)?;
            if scale > 1 {
                pic = pic.resized_nearest(pic.width * scale as usize, pic.height * scale as usize);
            }
            let file = format!("{stem}-{part}.png");
            io::write_file(self.io.as_ref(), &file, &image_files::png(&pic))?;
            files.push(file);
        }
        Ok(ToolOutput::new(obj(json!({"files": files}))))
    }

    /// The answer of a sheet tool: the sheet it is about, and the canvas as it now is.
    fn sheet_answer(&self, index: usize, out: ToolOutput) -> ToolOutput {
        let mut json = self.canvas_info().unwrap_or_default();
        json.insert("sheet".into(), json!(index));
        for (k, v) in out.json {
            json.entry(k).or_insert(v);
        }
        ToolOutput::new(json)
    }
}
