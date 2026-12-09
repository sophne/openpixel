//! Shared editing: engines that edit one document at the same time, with their updates delivered late, out of
//! order and more than once, must all end with the same document; undo must take back only your own changes.
//!
//! For hunting a failure: COLLAB_SEEDS=n runs n random seeds (default 20), COLLAB_SEED=k only seed k, COLLAB_PRINT
//! prints every edit, COLLAB_LOG also settles after every round, COLLAB_CHECK compares each engine with its shared
//! copy after every update.
use openpixel_core::collab::Snap;
use openpixel_core::{Engine, Json};
use serde_json::json;

/// A small deterministic random source (no dependency, same run every time).
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len() as u64) as usize]
    }
}

fn run(e: &mut Engine, tool: &str, args: Json) -> bool {
    e.execute(tool, args.as_object().expect("arguments are an object"), "agent").is_ok()
}

/// A room: engines plus, for each, the updates on their way to it.
struct Room {
    engines: Vec<Engine>,
    inbox: Vec<Vec<Vec<u8>>>,
}

impl Room {
    /// `n` engines sharing the document `setup` makes in the first one.
    fn new(n: usize, setup: impl FnOnce(&mut Engine)) -> Room {
        let mut first = Engine::new();
        setup(&mut first);
        first.share(1, None).expect("shares");
        let state = first.encode_state();
        let mut engines = vec![first];
        for i in 1..n {
            let mut e = Engine::new();
            e.share(i as u64 + 1, Some(&state)).expect("joins");
            engines.push(e);
        }
        Room { inbox: vec![Vec::new(); n], engines }
    }

    /// Sends what engine `i` made to everyone else.
    fn send(&mut self, i: usize) {
        let updates = self.engines[i].take_updates();
        for (j, inbox) in self.inbox.iter_mut().enumerate() {
            if j != i {
                inbox.extend(updates.iter().cloned());
            }
        }
    }

    /// Delivers some waiting updates to engine `i`, in a shuffled order, some twice.
    fn deliver_some(&mut self, i: usize, rng: &mut Rng, all: bool) {
        let mut waiting = std::mem::take(&mut self.inbox[i]);
        let mut keep = Vec::new();
        let mut now = Vec::new();
        for u in waiting.drain(..) {
            if all || rng.below(3) > 0 {
                if rng.below(5) == 0 {
                    now.push(u.clone());
                }
                now.push(u);
            } else {
                keep.push(u);
            }
        }
        for k in (1..now.len()).rev() {
            let j = rng.below(k as u64 + 1) as usize;
            now.swap(k, j);
        }
        for u in now {
            self.engines[i].apply_update(&u).expect("a sound update applies");
            check_fresh(&self.engines[i], &format!("engine {i} after an update of {} bytes", u.len()));
        }
        self.inbox[i] = keep;
        // Applying never sends anything.
        assert!(self.engines[i].take_updates().is_empty());
    }

    fn settle(&mut self, rng: &mut Rng) {
        for i in 0..self.engines.len() {
            self.send(i);
        }
        for i in 0..self.engines.len() {
            self.deliver_some(i, rng, true);
        }
    }

    fn snaps(&self) -> Vec<Snap> {
        self.engines.iter().map(|e| Snap::of(e.doc())).collect()
    }

    fn assert_same(&self, what: &str) {
        let snaps = self.snaps();
        // Each engine shows exactly what its shared copy holds (read afresh).
        for (i, e) in self.engines.iter().enumerate() {
            let mut fresh = Engine::new();
            fresh.share(1_000_000 + i as u64, Some(&e.encode_state())).expect("joins");
            let f = Snap::of(fresh.doc());
            assert!(f == snaps[i], "{what}: engine {i} shows something else than its shared copy: {}", difference(&f, &snaps[i]));
        }
        for (i, s) in snaps.iter().enumerate().skip(1) {
            assert!(*s == snaps[0], "{what}: engine {i} differs from engine 0: {}", difference(&snaps[0], s));
        }
        let states: Vec<Vec<u8>> = self.engines.iter().map(|e| e.encode_state_vector()).collect();
        assert!(states.iter().all(|s| *s == states[0]) || snaps.len() == 1, "{what}: state vectors differ");
    }
}

/// With COLLAB_CHECK set: the engine shows exactly what its shared copy holds.
fn check_fresh(e: &Engine, what: &str) {
    if std::env::var("COLLAB_CHECK").is_err() {
        return;
    }
    let mut fresh = Engine::new();
    fresh.share(7_777_777, Some(&e.encode_state())).expect("joins");
    let (f, s) = (Snap::of(fresh.doc()), Snap::of(e.doc()));
    assert!(f == s, "{what}: stale: {}", difference(&f, &s));
}

/// The first part where two documents differ, for failure messages.
fn difference(a: &Snap, b: &Snap) -> String {
    if a.name != b.name || a.canvas != b.canvas {
        return format!("name/kind {:?}/{} vs {:?}/{}", a.name, a.canvas, b.name, b.canvas);
    }
    if a.palette != b.palette {
        let hex = |p: &[openpixel_core::Rgba]| p.iter().map(|c| c.hex()).collect::<Vec<_>>().join(",");
        return format!("palette\n {}\n {}", hex(&a.palette), hex(&b.palette));
    }
    let ids = |s: &Snap| s.sheets.iter().map(|s| s.id).collect::<Vec<_>>();
    if ids(a) != ids(b) {
        return format!("sheets {:x?} vs {:x?}", ids(a), ids(b));
    }
    for (x, y) in a.sheets.iter().zip(&b.sheets) {
        if (&x.name, x.x, x.y, x.size) != (&y.name, y.x, y.y, y.size) {
            return format!("sheet {:x} props", x.id);
        }
        if x.layers != y.layers {
            return format!("layers {:?} vs {:?}", x.layers, y.layers);
        }
        if x.frames != y.frames {
            return format!("frames {:?} vs {:?}", x.frames, y.frames);
        }
        for (li, (ca, cb)) in x.cels.iter().zip(&y.cels).enumerate() {
            for (fi, (ga, gb)) in ca.iter().zip(cb).enumerate() {
                if ga != gb {
                    let at = ga.data().iter().zip(gb.data()).position(|(p, q)| p != q);
                    let v = at.map(|k| (ga.data()[k], gb.data()[k]));
                    return format!("cel {li}/{fi} of sheet {:x}, first at {at:?}, values {v:?}, palette {:?}", x.id, a.palette.iter().map(|c| c.hex()).collect::<Vec<_>>());
                }
            }
        }
    }
    "nothing?".into()
}

const COLOURS: [&str; 8] = ["#ff004d", "#29adff", "#00e436", "#ffec27", "#ab5236", "#7e2553", "#ffa300", "#c2c3c7"];

/// One random edit (most of them pixels, some structure, palette, undo and view changes).
fn random_edit(e: &mut Engine, rng: &mut Rng, canvas: bool, model: bool) -> String {
    let (sx, sy) = (e.doc().sx(), e.doc().sy());
    let x = rng.below(sx as u64) as i64;
    let y = rng.below(sy as u64) as i64;
    let colour = *rng.pick(&COLOURS);
    let layers = e.doc().layers.len() as u64;
    let frames = e.doc().frames.len() as u64;
    let sheets = e.doc().canvas.as_ref().map_or(1, |c| c.sheets.len()) as u64;
    let z = if model { rng.below(e.doc().sz() as u64) as i64 } else { 0 };
    let (tool, args) = match rng.below(if canvas { 30 } else { 24 }) {
        0..=4 if model => ("set_voxels", json!({"voxels": [[x, y, z]], "color": colour})),
        0..=4 => ("set_pixels", json!({"pixels": [[x, y, colour]]})),
        5 => ("fill_box", json!({"from": [x, y, z], "to": [(x + 3).min(sx - 1), (y + 2).min(sy - 1), z], "color": colour})),
        6 => ("erase_voxels", json!({"voxels": [[x, sy - 1 - y, z]]})),
        7 => ("add_layer", json!({})),
        8 if layers > 1 => ("delete_layer", json!({"layer": rng.below(layers)})),
        9 => ("move_layer", json!({"layer": rng.below(layers), "to": rng.below(layers)})),
        10 => ("set_layer", json!({"layer": rng.below(layers), "name": format!("L{}", rng.below(100)), "visible": rng.below(2) == 0})),
        11 => ("add_frame", json!({})),
        12 if frames > 1 => ("delete_frame", json!({"frame": rng.below(frames)})),
        13 => ("set_frame_duration", json!({"duration_ms": 50 + rng.below(200)})),
        14 => ("add_colors", json!({"colors": [format!("#{:06x}", rng.below(0xffffff))]})),
        15 => ("undo", json!({})),
        16 => ("redo", json!({})),
        17 => ("set_active", json!({"layer": rng.below(layers), "frame": rng.below(frames)})),
        18 => ("duplicate_layer", json!({})),
        19 => ("transform", json!({"op": "flip", "axis": "x"})),
        20 => ("transform", json!({"op": "move", "dx": 1, "dy": 0, "dz": 0, "wrap": true})),
        21 => ("resize_model", json!({"size_x": sx + rng.below(3) as i64 - 1, "size_y": sy, "size_z": e.doc().sz()})),
        22 => ("set_palette_color", json!({"index": 1 + rng.below(4), "color": colour})),
        24 => ("add_sheet", json!({"width": 4 + rng.below(6), "height": 4 + rng.below(6)})),
        25 => ("set_active", json!({"sheet": rng.below(sheets)})),
        26 => ("duplicate_sheet", json!({})),
        27 if sheets > 1 => ("delete_sheet", json!({})),
        28 => ("move_sheet", json!({"sheet": rng.below(sheets), "to": rng.below(sheets)})),
        29 => ("set_sheet", json!({"name": format!("S{}", rng.below(100)), "x": rng.below(40), "y": rng.below(40)})),
        _ => ("set_pixels", json!({"pixels": [[x, y, colour]]})),
    };
    let ok = run(e, tool, args.clone());
    format!("{tool} {args} {}", if ok { "" } else { "(refused)" })
}

fn fuzz(n: usize, rounds: usize, seed: u64, canvas: bool) {
    fuzz_kind(n, rounds, seed, canvas, false);
}

fn fuzz_kind(n: usize, rounds: usize, seed: u64, canvas: bool, model: bool) {
    let mut rng = Rng(seed);
    let mut room = Room::new(n, |e| {
        if canvas {
            run(e, "new_canvas", json!({"name": "Town", "width": 8, "height": 6, "sheets": 2, "palette": "pico8"}));
        } else if model {
            run(e, "new_model", json!({"size_x": 8, "size_y": 8, "size_z": 8}));
        } else {
            run(e, "new_sprite", json!({"width": 12, "height": 10}));
        }
    });
    room.assert_same("after joining");
    for round in 0..rounds {
        for i in 0..n {
            for _ in 0..1 + rng.below(3) {
                let what = random_edit(&mut room.engines[i], &mut rng, canvas, model);
                if std::env::var("COLLAB_LOG").is_ok() || std::env::var("COLLAB_PRINT").is_ok() {
                    eprintln!("round {round} engine {i}: {what}");
                }
                check_fresh(&room.engines[i], &format!("round {round} engine {i} after {what}"));
            }
            room.send(i);
        }
        for i in 0..n {
            if rng.below(2) == 0 {
                room.deliver_some(i, &mut rng, false);
            }
        }
        if round % 10 == 9 || std::env::var("COLLAB_LOG").is_ok() {
            room.settle(&mut rng);
            room.assert_same(&format!("seed {seed}, round {round}"));
        }
    }
    room.settle(&mut rng);
    room.assert_same(&format!("seed {seed}, at the end"));
    // A late joiner gets the same document from the state.
    let state = room.engines[0].encode_state();
    let mut late = Engine::new();
    late.share(999, Some(&state)).expect("joins");
    assert!(Snap::of(late.doc()) == Snap::of(room.engines[0].doc()), "a late joiner sees the same document");
}

#[test]
fn two_engines_converge() {
    for seed in 1..6 {
        fuzz(2, 40, seed * 7919, false);
    }
}

#[test]
fn three_engines_converge() {
    for seed in 1..4 {
        fuzz(3, 30, seed * 104_729, false);
    }
}

#[test]
fn ten_engines_converge() {
    fuzz(10, 12, 424_242, false);
}

#[test]
fn models_converge() {
    for seed in 1..4 {
        fuzz_kind(3, 30, seed * 65_537, false, true);
    }
}

#[test]
fn many_seeds_converge() {
    let seeds: u64 = std::env::var("COLLAB_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(20);
    let only: Option<u64> = std::env::var("COLLAB_SEED").ok().and_then(|s| s.parse().ok());
    for seed in (1..=seeds).filter(|s| only.is_none_or(|o| o == *s)) {
        fuzz(2 + (seed % 3) as usize, 25, seed * 2_654_435_761 + 1, seed % 2 == 0);
    }
}

#[test]
fn canvases_converge() {
    for seed in 1..4 {
        fuzz(3, 30, seed * 31_337, true);
    }
}

fn pixel(e: &Engine, x: i64, row: i64) -> Option<String> {
    let d = e.doc();
    let i = d.get(0, 0, x, d.sy() - 1 - row, 0);
    (i != 0).then(|| d.palette[i as usize].hex())
}

#[test]
fn undo_takes_back_only_your_own_changes() {
    let mut rng = Rng(5);
    let mut room = Room::new(2, |e| {
        run(e, "new_sprite", json!({"width": 8, "height": 8}));
    });
    run(&mut room.engines[0], "set_pixels", json!({"pixels": [[1, 1, "#ff004d"]]}));
    run(&mut room.engines[1], "set_pixels", json!({"pixels": [[2, 2, "#29adff"]]}));
    room.settle(&mut rng);
    // B paints over A's pixel after A drew it.
    run(&mut room.engines[1], "set_pixels", json!({"pixels": [[3, 3, "#00e436"]]}));
    room.settle(&mut rng);
    assert_eq!(room.engines[0].undo_steps().0, 1);
    assert!(run(&mut room.engines[0], "undo", json!({})));
    room.settle(&mut rng);
    room.assert_same("after A's undo");
    for e in &room.engines {
        assert_eq!(pixel(e, 1, 1), None, "A's pixel is undone");
        assert_eq!(pixel(e, 2, 2).as_deref(), Some("#29adff"), "B's pixel stays");
        assert_eq!(pixel(e, 3, 3).as_deref(), Some("#00e436"), "B's later pixel stays");
    }
    // Undo doesn't overwrite what someone else changed since: B repaints A's cell, then A undoes its own edit.
    run(&mut room.engines[0], "set_pixels", json!({"pixels": [[5, 5, "#ffec27"]]}));
    room.settle(&mut rng);
    run(&mut room.engines[1], "set_pixels", json!({"pixels": [[5, 5, "#7e2553"]]}));
    room.settle(&mut rng);
    run(&mut room.engines[0], "undo", json!({}));
    room.settle(&mut rng);
    room.assert_same("after the second undo");
    assert_eq!(pixel(&room.engines[0], 5, 5).as_deref(), Some("#7e2553"), "B's newer colour survives A's undo");
    // Redo brings A's own change back.
    assert!(run(&mut room.engines[0], "redo", json!({})));
    room.settle(&mut rng);
    room.assert_same("after redo");
}

#[test]
fn colours_added_at_once_keep_both() {
    let mut rng = Rng(9);
    let mut room = Room::new(2, |e| {
        run(e, "new_sprite", json!({"width": 8, "height": 8, "palette": "pico8"}));
    });
    run(&mut room.engines[0], "set_pixels", json!({"pixels": [[0, 0, "#123456"]]}));
    run(&mut room.engines[1], "set_pixels", json!({"pixels": [[1, 0, "#654321"]]}));
    room.settle(&mut rng);
    room.assert_same("after both added a colour");
    for e in &room.engines {
        assert_eq!(pixel(e, 0, 0).as_deref(), Some("#123456"));
        assert_eq!(pixel(e, 1, 0).as_deref(), Some("#654321"));
    }
}

#[test]
fn switching_sheets_and_layers_sends_nothing() {
    let mut room = Room::new(2, |e| {
        run(e, "new_canvas", json!({"name": "Town", "width": 8, "height": 6, "sheets": 3}));
    });
    let e = &mut room.engines[0];
    run(e, "set_active", json!({"sheet": 2}));
    run(e, "set_active", json!({"sheet": 0}));
    run(e, "view_as_text", json!({}));
    assert!(e.take_updates().is_empty(), "views are not shared");
}

#[test]
fn whole_document_tools_are_refused_while_shared() {
    let mut room = Room::new(1, |e| {
        run(e, "new_sprite", json!({"width": 8, "height": 8}));
    });
    let e = &mut room.engines[0];
    assert!(!run(e, "new_sprite", json!({"width": 4, "height": 4})));
    assert_eq!(e.doc().sx(), 8);
    e.unshare();
    assert!(run(e, "new_sprite", json!({"width": 4, "height": 4})));
}

#[test]
fn damaged_updates_change_nothing() {
    let mut room = Room::new(1, |e| {
        run(e, "new_sprite", json!({"width": 8, "height": 8}));
    });
    let e = &mut room.engines[0];
    let before = Snap::of(e.doc());
    for bad in [vec![], vec![0u8; 3], vec![255u8; 64], (0..200).map(|i| (i * 37) as u8).collect::<Vec<u8>>()] {
        let _ = e.apply_update(&bad);
    }
    assert!(Snap::of(e.doc()) == before);
}

#[test]
fn shared_size_stays_small() {
    let mut first = Engine::new();
    run(&mut first, "new_sprite", json!({"width": 64, "height": 64}));
    for _ in 0..3 {
        run(&mut first, "add_layer", json!({}));
    }
    for _ in 0..7 {
        run(&mut first, "add_frame", json!({}));
    }
    let mut rng = Rng(77);
    for _ in 0..400 {
        let (x, y) = (rng.below(64), rng.below(64));
        run(&mut first, "fill_box", json!({"from": [x, y, 0], "to": [(x + 6).min(63), (y + 6).min(63), 0], "color": *rng.pick(&COLOURS)}));
    }
    first.share(1, None).expect("shares");
    let state = first.encode_state();
    let file = openpixel_core::formats::native_file::encode(first.doc()).expect("encodes");
    eprintln!("64x64, 4 layers, 8 frames: shared {} bytes, file {} bytes", state.len(), file.len());
    assert!(state.len() <= 3 * file.len().max(1) + 4096, "shared state {} vs file {}", state.len(), file.len());
}

#[test]
fn a_shared_model_stays_small_and_edits_cost_little() {
    let mut first = Engine::new();
    run(&mut first, "new_model", json!({"size_x": 128, "size_y": 128, "size_z": 128}));
    run(&mut first, "draw_sphere", json!({"center": [64, 64, 64], "radius": 50, "color": "#ab5236"}));
    run(&mut first, "fill_box", json!({"from": [0, 0, 0], "to": [127, 10, 127], "color": "#00e436"}));
    first.share(1, None).expect("shares");
    let state = first.encode_state();
    let file = openpixel_core::formats::native_file::encode(first.doc()).expect("encodes");
    eprintln!("128³: shared {} bytes, file {} bytes", state.len(), file.len());
    assert!(state.len() <= 3 * file.len().max(1) + 4096, "shared state {} vs file {}", state.len(), file.len());
    // One voxel is a small update.
    run(&mut first, "set_voxels", json!({"voxels": [[3, 50, 3]], "color": "#ff004d"}));
    let updates = first.take_updates();
    let size: usize = updates.iter().map(Vec::len).sum();
    eprintln!("one voxel: {size} bytes");
    assert!(size < 200, "one voxel took {size} bytes");
}

#[test]
fn copied_sheets_keep_their_pixels() {
    let mut rng = Rng(3);
    let mut room = Room::new(2, |e| {
        run(e, "new_canvas", json!({"name": "Town", "width": 8, "height": 6, "sheets": 1, "palette": "pico8"}));
        run(e, "set_pixels", json!({"pixels": [[1, 1, "#ff004d"], [2, 2, "#29adff"]]}));
    });
    let e = &mut room.engines[0];
    assert!(run(e, "duplicate_sheet", json!({})));
    room.settle(&mut rng);
    room.assert_same("after copying a sheet");
    for e in &room.engines {
        let c = e.doc().canvas.as_ref().expect("a canvas");
        assert_eq!(c.sheets.len(), 2);
        for i in 0..2 {
            let d = e.doc().sheet_doc(i).expect("a sheet");
            assert_ne!(d.get(0, 0, 1, d.sy() - 2, 0), 0, "sheet {i} keeps its pixels");
        }
    }
}

#[test]
fn updates_that_arrive_early_wait_for_the_ones_before() {
    let mut room = Room::new(2, |e| {
        run(e, "new_sprite", json!({"width": 8, "height": 8}));
    });
    let mut sent = Vec::new();
    for (i, c) in COLOURS.iter().enumerate() {
        run(&mut room.engines[0], "set_pixels", json!({"pixels": [[i, 0, c]]}));
        sent.extend(room.engines[0].take_updates());
    }
    // Newest first: nothing shows until the first arrives, then everything does.
    sent.reverse();
    let last = sent.pop().expect("updates");
    for u in &sent {
        room.engines[1].apply_update(u).expect("applies");
    }
    assert!(room.engines[1].apply_update(&last).expect("applies"));
    room.assert_same("after the late first update");
}

#[test]
fn a_hostile_base_is_ignored() {
    // A cel whose base claims a huge size, or doesn't inflate, reads as empty instead of failing or allocating.
    let mut room = Room::new(2, |e| {
        run(e, "new_sprite", json!({"width": 8, "height": 8}));
        run(e, "set_pixels", json!({"pixels": [[1, 1, "#ff004d"]]}));
    });
    let state = room.engines[0].encode_state();
    for bad in [vec![1u8, 255, 255, 255, 255, 255, 255, 0], vec![1u8, 8, 0, 8, 0, 1, 0, 0, 1, 2, 3], vec![9u8; 40]] {
        let mut e = Engine::new();
        e.share(42, Some(&state)).expect("joins");
        // Overwrite the cel's base through a peer that writes it directly.
        let doc = yrs::Doc::with_client_id(77);
        {
            use yrs::updates::decoder::Decode;
            use yrs::{Map, ReadTxn, Transact};
            let mut txn = doc.transact_mut();
            txn.apply_update(yrs::Update::decode_v2(&state).expect("decodes")).expect("applies");
            let roots: Vec<String> = txn.root_refs().map(|(n, _)| n.to_string()).filter(|n| n.starts_with("px:")).collect();
            drop(txn);
            for r in roots {
                let m = doc.get_or_insert_map(r.as_str());
                let mut txn = doc.transact_mut();
                m.insert(&mut txn, "base", yrs::Any::Buffer(bad.clone().into()));
            }
            let update = doc.transact().encode_state_as_update_v2(&yrs::StateVector::default());
            e.apply_update(&update).expect("a sound update applies");
        }
        assert_eq!(e.doc().sx(), 8);
    }
}
