use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct VfsPath(pub String);

impl VfsPath {
    pub fn new(raw: impl Into<String>) -> Self {
        Self(raw.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn join_segment(&self, segment: &str) -> Result<Self, BackendError> {
        crate::safety::sanitize_relative_segment(segment)?;
        let base = self.0.trim_end_matches(['/', '\\']);
        if base.is_empty() {
            Ok(Self(format!("/{segment}")))
        } else {
            Ok(Self(format!("{base}/{segment}")))
        }
    }

    pub fn file_name(&self) -> Option<&str> {
        let trimmed = self.0.trim_end_matches(['/', '\\']);
        trimmed
            .rsplit(['/', '\\'])
            .next()
            .filter(|s| !s.is_empty())
    }

    pub fn parent(&self) -> Option<Self> {
        let trimmed = self.0.trim_end_matches(['/', '\\']);
        if trimmed.is_empty() || trimmed == "/" {
            return None;
        }
        let idx = trimmed.rfind(['/', '\\'])?;
        if idx == 0 {
            Some(Self("/".to_string()))
        } else {
            Some(Self(trimmed[..idx].to_string()))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    File,
    Directory,
    Symlink,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VfsEntry {
    pub name: String,
    pub path: VfsPath,
    pub kind: EntryKind,
    pub size: u64,
    pub modified: Option<DateTime<Utc>>,

    pub permissions: Option<u32>,

    pub inode: Option<(u64, u64)>,

    pub link_target: Option<String>,
    pub owner: Option<String>,
    pub group: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HashAlgo {
    Blake3,
    Sha256,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WriteOptions {
    pub create: bool,
    pub truncate: bool,
    pub mode: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MetadataUpdate {
    pub permissions: Option<u32>,
    pub modified: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BackendCapabilities {
    pub supports_resume: bool,
    pub supports_chmod: bool,
    pub supports_mtime: bool,
    pub supports_remote_hash: bool,
    pub supports_remote_compress: bool,
    pub case_sensitive: bool,
}

#[derive(Debug, Error)]
pub enum BackendError {
    #[error("path traversal rejected: {0}")]
    InvalidPath(String),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("permission denied: {0}")]
    PermissionDenied(String),

    #[error("connection error: {0}")]
    Connection(String),

    #[error("transient network error: {0}")]
    Transient(String),

    #[error("host key verification failed: {0}")]
    HostKeyRejected(String),

    #[error("unsupported operation: {0}")]
    Unsupported(String),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("backend error: {0}")]
    Other(String),
}

impl BackendError {

    pub fn is_retryable(&self) -> bool {
        matches!(self, Self::Transient(_) | Self::Connection(_))
    }
}
