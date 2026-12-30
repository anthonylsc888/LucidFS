use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use lucidfs_core::{
    BackendCapabilities, BackendError, EntryKind, HashAlgo, MetadataUpdate, StorageBackend,
    VfsEntry, VfsPath, WriteOptions,
};
use sha2::{Digest, Sha256};
use tokio::fs::{self, OpenOptions};
use tokio::io::{AsyncRead, AsyncSeekExt, AsyncWrite, AsyncWriteExt};

#[derive(Debug, Default, Clone)]
pub struct LocalBackend;

impl LocalBackend {
    pub fn new() -> Self {
        Self
    }

    pub fn list_roots() -> Vec<VfsPath> {
        #[cfg(windows)]
        {
            let mut roots = Vec::new();
            for letter in b'A'..=b'Z' {
                let path = format!("{}:\\", letter as char);
                if Path::new(&path).exists() {
                    roots.push(VfsPath::new(path));
                }
            }
            if roots.is_empty() {
                roots.push(VfsPath::new("C:\\"));
            }
            roots
        }
        #[cfg(not(windows))]
        {
            vec![VfsPath::new("/")]
        }
    }

    pub async fn secure_wipe_file(path: &Path) -> Result<(), BackendError> {
        let meta = match fs::metadata(path).await {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };

        if meta.is_file() {
            let len = meta.len();
            let mut file = OpenOptions::new().write(true).open(path).await?;
            let zeros = vec![0u8; 64 * 1024];
            let mut remaining = len;
            while remaining > 0 {
                let chunk = (remaining as usize).min(zeros.len());
                file.write_all(&zeros[..chunk]).await?;
                remaining -= chunk as u64;
            }
            file.flush().await?;
            file.sync_all().await?;
        }
        fs::remove_file(path).await?;
        Ok(())
    }
}

fn to_datetime(time: std::io::Result<SystemTime>) -> Option<DateTime<Utc>> {
    time.ok().map(DateTime::<Utc>::from)
}

fn entry_from_meta(name: String, path: PathBuf, meta: &std::fs::Metadata) -> VfsEntry {
    let ft = meta.file_type();
    let kind = if ft.is_symlink() {
        EntryKind::Symlink
    } else if ft.is_dir() {
        EntryKind::Directory
    } else if ft.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    };

    #[cfg(unix)]
    let (permissions, inode) = {
        use std::os::unix::fs::MetadataExt;
        (Some(meta.mode()), Some((meta.dev(), meta.ino())))
    };
    #[cfg(not(unix))]
    let (permissions, inode) = (None, None);

    VfsEntry {
        name,
        path: VfsPath::new(path.to_string_lossy().to_string()),
        kind,
        size: meta.len(),
        modified: to_datetime(meta.modified()),
        permissions,
        inode,
        link_target: None,
        owner: None,
        group: None,
    }
}

#[async_trait]
impl StorageBackend for LocalBackend {
    fn scheme(&self) -> &'static str {
        "file"
    }

    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            supports_resume: true,
            supports_chmod: cfg!(unix),
            supports_mtime: true,
            supports_remote_hash: true,
            supports_remote_compress: false,
            case_sensitive: cfg!(not(windows)),
        }
    }

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, BackendError> {
        let mut reader = fs::read_dir(path.as_str()).await?;
        let mut entries = Vec::new();
        while let Some(item) = reader.next_entry().await? {
            let file_name = item.file_name().to_string_lossy().to_string();
            let full_path = item.path();
            let meta = match fs::symlink_metadata(&full_path).await {
                Ok(m) => m,
                Err(_) => continue,
            };
            entries.push(entry_from_meta(file_name, full_path, &meta));
        }
        Ok(entries)
    }

    async fn stat(&self, path: &VfsPath) -> Result<VfsEntry, BackendError> {
        let p = PathBuf::from(path.as_str());
        let meta = fs::symlink_metadata(&p).await?;
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.as_str().to_string());
        Ok(entry_from_meta(name, p, &meta))
    }

    async fn mkdir(&self, path: &VfsPath) -> Result<(), BackendError> {
        fs::create_dir_all(path.as_str()).await?;
        Ok(())
    }

    async fn remove(&self, path: &VfsPath, recursive: bool) -> Result<(), BackendError> {
        let meta = fs::symlink_metadata(path.as_str()).await?;
        if meta.is_dir() {
            if recursive {
                fs::remove_dir_all(path.as_str()).await?;
            } else {
                fs::remove_dir(path.as_str()).await?;
            }
        } else {
            fs::remove_file(path.as_str()).await?;
        }
        Ok(())
    }

    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), BackendError> {
        fs::rename(from.as_str(), to.as_str()).await?;
        Ok(())
    }

    async fn set_metadata(
        &self,
        path: &VfsPath,
        meta: &MetadataUpdate,
    ) -> Result<(), BackendError> {
        #[cfg(unix)]
        if let Some(mode) = meta.permissions {
            use std::os::unix::fs::PermissionsExt;
            let perms = std::fs::Permissions::from_mode(mode);
            fs::set_permissions(path.as_str(), perms).await?;
        }
        let _ = (path, meta);
        Ok(())
    }

    async fn open_read(
        &self,
        path: &VfsPath,
        offset: u64,
    ) -> Result<Box<dyn AsyncRead + Unpin + Send>, BackendError> {
        let mut file = fs::File::open(path.as_str()).await?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset)).await?;
        }
        Ok(Box::new(file))
    }

    async fn open_write(
        &self,
        path: &VfsPath,
        offset: u64,
        opts: WriteOptions,
    ) -> Result<Box<dyn AsyncWrite + Unpin + Send>, BackendError> {
        let p = Path::new(path.as_str());
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).await?;
            }
        }
        let mut oo = OpenOptions::new();
        oo.write(true).create(opts.create).truncate(opts.truncate && offset == 0);
        let mut file = oo.open(p).await?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset)).await?;
        }
        Ok(Box::new(file))
    }

    async fn compute_hash(
        &self,
        path: &VfsPath,
        algo: HashAlgo,
    ) -> Result<Option<String>, BackendError> {
        let p = PathBuf::from(path.as_str());
        let hash = tokio::task::spawn_blocking(move || -> std::io::Result<String> {
            use std::io::Read;
            let mut f = std::fs::File::open(p)?;
            let mut buf = vec![0u8; 64 * 1024];
            match algo {
                HashAlgo::Blake3 => {
                    let mut hasher = blake3::Hasher::new();
                    loop {
                        let n = f.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        hasher.update(&buf[..n]);
                    }
                    Ok(hasher.finalize().to_hex().to_string())
                }
                HashAlgo::Sha256 => {
                    let mut hasher = Sha256::new();
                    loop {
                        let n = f.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        hasher.update(&buf[..n]);
                    }
                    let digest = hasher.finalize();
                    let mut hex = String::with_capacity(digest.len() * 2);
                    for b in digest {
                        hex.push_str(&format!("{b:02x}"));
                    }
                    Ok(hex)
                }
            }
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))??;
        Ok(Some(hash))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn local_stream_resume_and_wipe() {
        let dir = std::env::temp_dir().join("lucidfs_local_test");
        let _ = fs::remove_dir_all(&dir).await;
        fs::create_dir_all(&dir).await.unwrap();

        let backend = LocalBackend::new();
        let file = VfsPath::new(dir.join("data.bin").to_string_lossy().to_string());

        let mut w = backend
            .open_write(&file, 0, WriteOptions { create: true, truncate: true, mode: None })
            .await
            .unwrap();
        w.write_all(b"hello ").await.unwrap();
        w.flush().await.unwrap();
        drop(w);

        let mut w2 = backend
            .open_write(&file, 6, WriteOptions { create: false, truncate: false, mode: None })
            .await
            .unwrap();
        w2.write_all(b"lucidfs").await.unwrap();
        w2.flush().await.unwrap();
        drop(w2);

        let mut r = backend.open_read(&file, 0).await.unwrap();
        let mut out = String::new();
        r.read_to_string(&mut out).await.unwrap();
        assert_eq!(out, "hello lucidfs");

        let h = backend.compute_hash(&file, HashAlgo::Blake3).await.unwrap().unwrap();
        assert_eq!(h.len(), 64);

        LocalBackend::secure_wipe_file(Path::new(file.as_str())).await.unwrap();
        assert!(!Path::new(file.as_str()).exists());

        let _ = fs::remove_dir_all(&dir).await;
    }
}
