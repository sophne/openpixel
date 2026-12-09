//! Palette files other editors read and write: GIMP (.gpl), Lospec/plain hex (.hex), JASC-PAL (.pal, Paint Shop
//! Pro and Aseprite), Paint.NET (.txt), and pictures (.png / .gif: their colours in reading order, as Lospec's
//! palette strips are). Pure functions on bytes: the engine reads and writes the files through `HostIo`.
use crate::formats::image_files;
use crate::model::{Document, Rgba};
use crate::render::Picture;
use crate::PcError;

/// The formats `write` knows, by extension.
pub const WRITABLE: [&str; 5] = ["gpl", "hex", "pal", "txt", "png"];
/// The formats `parse` knows, by extension (anything else is recognised by its content).
pub const READABLE: [&str; 6] = ["gpl", "hex", "pal", "txt", "png", "gif"];

/// The most colours a palette holds (index 0 is the empty slot).
const MAX: usize = Document::MAX_COLORS - 1;

/// The colours of a palette file, at most 255, opaque, without repeats. `ext` is the file's extension (any case);
/// an unknown one is recognised by the content.
pub fn parse(ext: &str, data: &[u8]) -> Result<Vec<Rgba>, PcError> {
    let ext = ext.trim_start_matches('.').to_lowercase();
    let picture = data.starts_with(b"\x89PNG\r\n\x1a\n") || data.starts_with(b"GIF8");
    let colors = if picture || ext == "png" || ext == "gif" {
        let pic = image_files::read_bytes(data).ok_or_else(|| PcError::invalid("not a PNG or GIF picture"))?;
        picture_colors(&pic)
    } else {
        let text = String::from_utf8_lossy(data);
        let text = text.trim_start_matches('\u{feff}');
        let first = text.lines().next().unwrap_or("").trim();
        if first.eq_ignore_ascii_case("GIMP Palette") {
            gimp(text)
        } else if first.eq_ignore_ascii_case("JASC-PAL") {
            jasc(text)?
        } else {
            hex_lines(text)
        }
    };
    let mut out: Vec<Rgba> = Vec::new();
    for c in colors {
        let c = Rgba::rgb(c.r, c.g, c.b);
        if !out.contains(&c) {
            out.push(c);
        }
        if out.len() == MAX {
            break;
        }
    }
    if out.is_empty() {
        return Err(PcError::invalid("no colours found in that palette file"));
    }
    Ok(out)
}

/// A palette file in the format of `ext` (one of WRITABLE). `name` goes into the formats that keep one.
pub fn write(ext: &str, name: &str, colors: &[Rgba]) -> Result<Vec<u8>, PcError> {
    let ext = ext.trim_start_matches('.').to_lowercase();
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    let hex = |c: &Rgba| format!("{:02x}{:02x}{:02x}", c.r, c.g, c.b);
    let text = match ext.as_str() {
        "gpl" => {
            let mut s = format!("GIMP Palette\nName: {}\nColumns: 0\n#\n", if name.is_empty() { "OpenPixel" } else { &name });
            for c in colors {
                s.push_str(&format!("{:>3} {:>3} {:>3}\t#{}\n", c.r, c.g, c.b, hex(c)));
            }
            s
        }
        "hex" => colors.iter().map(|c| format!("{}\n", hex(c))).collect(),
        // JASC-PAL is read by Windows tools that expect CRLF.
        "pal" => {
            let mut s = format!("JASC-PAL\r\n0100\r\n{}\r\n", colors.len());
            for c in colors {
                s.push_str(&format!("{} {} {}\r\n", c.r, c.g, c.b));
            }
            s
        }
        "txt" => {
            let mut s = format!(";paint.net Palette File\n;Palette Name: {}\n;Colors: {}\n", name, colors.len());
            for c in colors {
                s.push_str(&format!("FF{}\n", hex(c).to_uppercase()));
            }
            s
        }
        "png" => {
            if colors.is_empty() {
                return Err(PcError::invalid("the palette has no colours"));
            }
            let mut pic = Picture::clear(colors.len() as i64, 1)?;
            for (i, c) in colors.iter().enumerate() {
                pic.set_pixel(i, Rgba::rgb(c.r, c.g, c.b));
            }
            return Ok(image_files::png(&pic));
        }
        _ => return Err(PcError::invalid(format!("palettes can be saved as {}", WRITABLE.join(", ")))),
    };
    Ok(text.into_bytes())
}

/// Opaque colours of a picture in reading order (half-transparent ones count; fully clear ones don't).
fn picture_colors(p: &Picture) -> Vec<Rgba> {
    let mut out: Vec<Rgba> = Vec::new();
    for i in 0..p.width * p.height {
        let c = p.pixel(i);
        if c.a == 0 {
            continue;
        }
        let c = Rgba::rgb(c.r, c.g, c.b);
        if !out.contains(&c) {
            out.push(c);
            if out.len() == MAX {
                break;
            }
        }
    }
    out
}

/// Three whole numbers 0-255 at the start of a line.
fn rgb_numbers(line: &str) -> Option<Rgba> {
    let mut it = line.split_whitespace().map(|w| w.parse::<u16>().ok().filter(|v| *v <= 255));
    let (r, g, b) = (it.next()??, it.next()??, it.next()??);
    Some(Rgba::rgb(r as u8, g as u8, b as u8))
}

fn gimp(text: &str) -> Vec<Rgba> {
    text.lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.contains(':'))
        .filter_map(rgb_numbers)
        .collect()
}

fn jasc(text: &str) -> Result<Vec<Rgba>, PcError> {
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    lines.next(); // JASC-PAL
    lines.next(); // 0100
    let count: usize = lines.next().and_then(|n| n.parse().ok()).ok_or_else(|| PcError::invalid("not a JASC-PAL file: no colour count"))?;
    Ok(lines.take(count).filter_map(rgb_numbers).collect())
}

/// One colour per line as hex: rrggbb or #rrggbb (Lospec .hex), or aarrggbb (Paint.NET). `;` and `//` start comments.
fn hex_lines(text: &str) -> Vec<Rgba> {
    text.lines()
        .map(|l| l.split(';').next().unwrap_or("").split("//").next().unwrap_or("").trim().trim_start_matches('#'))
        .filter_map(|l| {
            let digits = l.split_whitespace().next()?;
            if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            match digits.len() {
                6 => Rgba::parse(digits),
                8 => Rgba::parse(&digits[2..]),
                _ => None,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<Rgba> {
        vec![Rgba::rgb(0x1a, 0x1c, 0x2c), Rgba::rgb(0x5d, 0x27, 0x5d), Rgba::rgb(0xff, 0xff, 0xff), Rgba::rgb(0, 0, 0)]
    }

    #[test]
    fn every_format_reads_back_what_it_wrote() {
        for ext in WRITABLE {
            let data = write(ext, "Test", &sample()).unwrap();
            assert_eq!(parse(ext, &data).unwrap(), sample(), "{ext}");
            // Recognised by content too, whatever the file is called.
            assert_eq!(parse("", &data).unwrap(), sample(), "{ext} without an extension");
        }
    }

    #[test]
    fn files_from_other_editors() {
        let gimp = "GIMP Palette\nName: Sweetie\nColumns: 8\n#\n 26  28  44\tBlack\n93 39 93 Purple\n";
        assert_eq!(parse("gpl", gimp.as_bytes()).unwrap(), sample()[..2]);
        let lospec = "1a1c2c\r\n#5d275d\n\n";
        assert_eq!(parse("hex", lospec.as_bytes()).unwrap(), sample()[..2]);
        let jasc = "JASC-PAL\r\n0100\r\n2\r\n26 28 44\r\n93 39 93\r\n0 0 0\r\n";
        assert_eq!(parse("pal", jasc.as_bytes()).unwrap(), sample()[..2], "only as many as the count says");
        let paint_net = ";paint.net Palette File\n;Colors: 2\nFF1A1C2C\nff5d275d\n";
        assert_eq!(parse("txt", paint_net.as_bytes()).unwrap(), sample()[..2]);
        // Repeats are dropped and the list stops at 255 colours.
        let many: String = (0..300).map(|i| format!("{:06x}\n", i % 280)).collect();
        assert_eq!(parse("hex", many.as_bytes()).unwrap().len(), 255);
    }

    #[test]
    fn broken_files_are_refused() {
        assert!(parse("hex", b"hello\nworld").is_err());
        assert!(parse("png", b"not a picture").is_err());
        assert!(parse("pal", b"JASC-PAL\n0100\nlots\n").is_err());
        assert!(parse("gpl", b"GIMP Palette\nName: x\n300 0 0\n").is_err(), "300 is not a colour value");
        assert!(write("ase", "x", &sample()).is_err());
        assert!(write("png", "x", &[]).is_err());
    }
}
