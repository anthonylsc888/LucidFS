use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::types::{BackendError, VfsEntry};

pub fn sanitize_relative_segment(segment: &str) -> Result<&str, BackendError> {
    if segment.is_empty()
        || segment == "."
        || segment == ".."
        || segment.contains('\0')
        || segment.contains('/')
        || segment.contains('\\')
    {
        return Err(BackendError::InvalidPath(format!(
            "unsafe segment: {segment:?}"
        )));
    }
    Ok(segment)
}

pub fn resolve_within_root(root: &Path, relative: &str) -> Result<PathBuf, BackendError> {
    if relative.contains('\0') {
        return Err(BackendError::InvalidPath("null byte in path".into()));
    }

    let mut resolved = root.to_path_buf();
    for part in relative.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(BackendError::InvalidPath(format!(
                "traversal attempt in {relative:?}"
            )));
        }

        if Path::new(part)
            .components()
            .any(|c| matches!(c, Component::Prefix(_) | Component::RootDir | Component::ParentDir))
        {
            return Err(BackendError::InvalidPath(format!(
                "forbidden component {part:?} in {relative:?}"
            )));
        }
        resolved.push(part);
    }

    if !resolved.starts_with(root) {
        return Err(BackendError::InvalidPath(format!(
            "resolved path escaped root: {relative:?}"
        )));
    }
    Ok(resolved)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowsIssueKind {
    ForbiddenChar,
    ReservedName,
    TrailingDotOrSpace,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowsIssue {
    pub name: String,
    pub kind: WindowsIssueKind,
    pub suggested: String,
}

const WINDOWS_RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn is_forbidden_win_char(c: char) -> bool {
    matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') || (c as u32) < 32
}

pub fn check_windows_compatibility(name: &str) -> Option<WindowsIssue> {
    let has_forbidden = name.chars().any(is_forbidden_win_char);
    let has_trailing = name.ends_with('.') || name.ends_with(' ');
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    let is_reserved = WINDOWS_RESERVED.contains(&stem.as_str());

    if !has_forbidden && !has_trailing && !is_reserved {
        return None;
    }

    let kind = if has_forbidden {
        WindowsIssueKind::ForbiddenChar
    } else if is_reserved {
        WindowsIssueKind::ReservedName
    } else {
        WindowsIssueKind::TrailingDotOrSpace
    };

    let mut suggested: String = name
        .chars()
        .map(|c| if is_forbidden_win_char(c) { '_' } else { c })
        .collect();
    suggested = suggested.trim_end_matches(['.', ' ']).to_string();
    if is_reserved {
        suggested = format!("_{suggested}");
    }
    if suggested.is_empty() {
        suggested = "_unnamed".to_string();
    }

    Some(WindowsIssue {
        name: name.to_string(),
        kind,
        suggested,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CollisionGroup {
    pub normalized: String,
    pub names: Vec<String>,
}

pub fn detect_case_collisions(entries: &[VfsEntry]) -> Vec<CollisionGroup> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for entry in entries {
        map.entry(entry.name.to_lowercase())
            .or_default()
            .push(entry.name.clone());
    }
    map.into_iter()
        .filter(|(_, names)| names.len() > 1)
        .map(|(normalized, names)| CollisionGroup { normalized, names })
        .collect()
}

#[derive(Debug, Default)]
pub struct CycleGuard {
    visited_inodes: HashSet<(u64, u64)>,
    visited_paths: HashSet<String>,
}

impl CycleGuard {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn visit(&mut self, canonical_path: &str, inode: Option<(u64, u64)>) -> bool {
        if let Some(ino) = inode {
            if !self.visited_inodes.insert(ino) {
                return false;
            }
        }
        self.visited_paths.insert(canonical_path.to_string())
    }
}

pub fn sh_escape(arg: &str) -> String {
    let escaped = arg.replace('\'', "'\"'\"'");
    format!("'{escaped}'")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{EntryKind, VfsPath};

    #[test]
    fn rejects_traversal_segments() {
        assert!(sanitize_relative_segment("..").is_err());
        assert!(sanitize_relative_segment(".").is_err());
        assert!(sanitize_relative_segment("a/b").is_err());
        assert!(sanitize_relative_segment("a\\b").is_err());
        assert!(sanitize_relative_segment("a\0b").is_err());
        assert!(sanitize_relative_segment("valid.txt").is_ok());
    }

    #[test]
    fn resolve_within_root_blocks_escape() {
        let root = Path::new("safe_root");
        assert!(resolve_within_root(root, "../../etc/cron.d/evil").is_err());
        assert!(resolve_within_root(root, "a/../../b").is_err());
        assert!(resolve_within_root(root, "C:/Windows/System32").is_err());
        let ok = resolve_within_root(root, "logs/2026/app.log").unwrap();
        assert!(ok.starts_with(root));
        assert!(ok.ends_with("app.log"));
    }

    #[test]
    fn detects_windows_issues() {
        let bad = check_windows_compatibility("report:2026?.txt").unwrap();
        assert_eq!(bad.suggested, "report_2026_.txt");

        let reserved = check_windows_compatibility("CON.txt").unwrap();
        assert_eq!(reserved.kind, WindowsIssueKind::ReservedName);

        let trailing = check_windows_compatibility("hello. ").unwrap();
        assert_eq!(trailing.suggested, "hello");

        assert!(check_windows_compatibility("normal_file-1.tar.zst").is_none());
    }

    #[test]
    fn detects_case_collisions() {
        let make = |name: &str| VfsEntry {
            name: name.to_string(),
            path: VfsPath::new(format!("/{name}")),
            kind: EntryKind::File,
            size: 10,
            modified: None,
            permissions: None,
            inode: None,
            link_target: None,
            owner: None,
            group: None,
        };
        let collisions = detect_case_collisions(&[make("Readme.md"), make("readme.md"), make("ok.txt")]);
        assert_eq!(collisions.len(), 1);
        assert_eq!(collisions[0].names.len(), 2);
    }

    #[test]
    fn cycle_guard_stops_loops() {
        let mut guard = CycleGuard::new();
        assert!(guard.visit("/var/www", Some((1, 100))));
        assert!(!guard.visit("/var/www/loop", Some((1, 100))));
        assert!(!guard.visit("/var/www", None));
    }

    #[test]
    fn sh_escape_handles_quotes() {
        assert_eq!(sh_escape("simple"), "'simple'");
        assert_eq!(sh_escape("it's; rm -rf /"), "'it'\"'\"'s; rm -rf /'");
    }
}
