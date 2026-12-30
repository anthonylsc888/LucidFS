pub mod s3;
pub mod webdav;

pub use s3::S3Backend;
pub use webdav::WebDavBackend;

pub(crate) fn extract_xml_blocks<'a>(xml: &'a str, local_name: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < xml.len() {
        let Some(open_lt) = xml[cursor..].find('<').map(|i| cursor + i) else {
            break;
        };
        let Some(open_gt) = xml[open_lt..].find('>').map(|i| open_lt + i) else {
            break;
        };
        let tag_header = &xml[open_lt + 1..open_gt];
        if tag_header.starts_with('/') || tag_header.starts_with('?') || tag_header.starts_with('!') {
            cursor = open_gt + 1;
            continue;
        }
        let raw_name = tag_header.split_whitespace().next().unwrap_or("");
        let stripped = raw_name.split(':').last().unwrap_or(raw_name);
        if stripped.eq_ignore_ascii_case(local_name) {
            if tag_header.ends_with('/') {
                out.push("");
                cursor = open_gt + 1;
                continue;
            }

            let content_start = open_gt + 1;
            let mut search = content_start;
            let mut found_end = None;
            while search < xml.len() {
                let Some(lt) = xml[search..].find("</").map(|i| search + i) else {
                    break;
                };
                let Some(gt) = xml[lt..].find('>').map(|i| lt + i) else {
                    break;
                };
                let end_raw = xml[lt + 2..gt].trim();
                let end_stripped = end_raw.split(':').last().unwrap_or(end_raw);
                if end_stripped.eq_ignore_ascii_case(local_name) {
                    found_end = Some((lt, gt + 1));
                    break;
                }
                search = gt + 1;
            }
            if let Some((content_end, next_cursor)) = found_end {
                out.push(&xml[content_start..content_end]);
                cursor = next_cursor;
                continue;
            }
        }
        cursor = open_gt + 1;
    }
    out
}

pub(crate) fn extract_xml_text(xml: &str, local_name: &str) -> Option<String> {
    extract_xml_blocks(xml, local_name)
        .into_iter()
        .next()
        .map(|s| decode_xml_entities(s.trim()))
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

pub(crate) fn percent_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for b in path.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub(crate) fn percent_encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub(crate) fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}
