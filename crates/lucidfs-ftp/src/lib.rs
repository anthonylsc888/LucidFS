use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use lucidfs_core::{
    BackendCapabilities, BackendError, EntryKind, HashAlgo, MetadataUpdate, StorageBackend,
    VfsEntry, VfsPath, WriteOptions,
};
use lucidfs_vault::{AuthConfig, Protocol, ServerProfile};
use suppaftp::list::File as FtpListFile;
use suppaftp::native_tls::TlsConnector;
use suppaftp::types::{FileType, Response};
use suppaftp::{FtpStream, NativeTlsConnector, NativeTlsFtpStream};
use tokio::io::{AsyncRead, AsyncWrite};

enum FtpConn {
    Plain(FtpStream),
    Tls(NativeTlsFtpStream),
}

unsafe impl Send for FtpConn {}

pub struct FtpBackend {
    scheme: &'static str,
    conn: Arc<Mutex<FtpConn>>,
}

impl FtpBackend {
    pub async fn connect(profile: &ServerProfile) -> Result<Self, BackendError> {
        let addr = format!("{}:{}", profile.host, profile.port);
        let host = profile.host.clone();
        let username = profile.username.clone();
        let protocol = profile.protocol;
        let password = match &profile.auth {
            AuthConfig::Password { secret } => secret.clone(),
            _ => {
                return Err(BackendError::Unsupported(
                    "FTP/FTPS requiert une authentification par mot de passe".into(),
                ));
            }
        };

        let (scheme, conn) = tokio::task::spawn_blocking(move || -> Result<(&'static str, FtpConn), BackendError> {
            match protocol {
                Protocol::Ftp => {
                    let mut stream = FtpStream::connect(&addr)
                        .map_err(|e| BackendError::Connection(format!("{addr} -> {e}")))?;
                    stream
                        .login(&username, &password)
                        .map_err(|e| BackendError::PermissionDenied(e.to_string()))?;
                    stream
                        .transfer_type(FileType::Binary)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    Ok(("ftp", FtpConn::Plain(stream)))
                }
                Protocol::Ftps => {
                    let connector = TlsConnector::new()
                        .map_err(|e| BackendError::Connection(format!("TLS init error: {e}")))?;
                    let ctx = NativeTlsConnector::from(connector);
                    let mut stream = NativeTlsFtpStream::connect(&addr)
                        .map_err(|e| BackendError::Connection(format!("{addr} -> {e}")))?;
                    stream = stream
                        .into_secure(ctx, &host)
                        .map_err(|e| BackendError::Connection(format!("FTPS AUTH TLS failed: {e}")))?;
                    stream
                        .login(&username, &password)
                        .map_err(|e| BackendError::PermissionDenied(e.to_string()))?;
                    stream
                        .transfer_type(FileType::Binary)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    Ok(("ftps", FtpConn::Tls(stream)))
                }
                Protocol::Sftp | Protocol::Ssh | Protocol::S3 | Protocol::WebDav => Err(BackendError::Unsupported(
                    "FtpBackend cannot handle SFTP/SSH/S3/WebDAV profiles".into(),
                )),
            }
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))??;

        Ok(Self {
            scheme,
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub async fn close(&self) -> Result<(), BackendError> {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            match &mut *guard {
                FtpConn::Plain(s) => s.quit().map_err(|e| BackendError::Other(e.to_string())),
                FtpConn::Tls(s) => s.quit().map_err(|e| BackendError::Other(e.to_string())),
            }
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    pub async fn upload_streaming(
        &self,
        local_path: &Path,
        remote_path: &VfsPath,
        progress: Arc<AtomicU64>,
        cancel: Arc<AtomicBool>,
    ) -> Result<u64, BackendError> {
        let conn = self.conn.clone();
        let lp = local_path.to_path_buf();
        let rp = remote_path.as_str().to_string();

        tokio::task::spawn_blocking(move || -> Result<u64, BackendError> {
            let mut local_file = std::fs::File::open(&lp)?;
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            let mut total = 0u64;
            let mut buf = vec![0u8; 64 * 1024];

            match &mut *guard {
                FtpConn::Plain(s) => {
                    let mut stream = s
                        .put_with_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            drop(stream);
                            return Err(BackendError::Other("cancelled".into()));
                        }
                        let n = local_file.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        stream
                            .write_all(&buf[..n])
                            .map_err(|e| BackendError::Other(e.to_string()))?;
                        total += n as u64;
                        progress.fetch_add(n as u64, Ordering::Relaxed);
                    }
                    stream
                        .flush()
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    s.finalize_put_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
                FtpConn::Tls(s) => {
                    let mut stream = s
                        .put_with_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            drop(stream);
                            return Err(BackendError::Other("cancelled".into()));
                        }
                        let n = local_file.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        stream
                            .write_all(&buf[..n])
                            .map_err(|e| BackendError::Other(e.to_string()))?;
                        total += n as u64;
                        progress.fetch_add(n as u64, Ordering::Relaxed);
                    }
                    stream
                        .flush()
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    s.finalize_put_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
            }
            Ok(total)
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    pub async fn download_streaming(
        &self,
        remote_path: &VfsPath,
        local_path: &Path,
        progress: Arc<AtomicU64>,
        cancel: Arc<AtomicBool>,
    ) -> Result<u64, BackendError> {
        let conn = self.conn.clone();
        let lp = local_path.to_path_buf();
        let rp = remote_path.as_str().to_string();

        tokio::task::spawn_blocking(move || -> Result<u64, BackendError> {
            let mut local_file = std::fs::File::create(&lp)?;
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            let mut total = 0u64;
            let mut buf = vec![0u8; 64 * 1024];

            match &mut *guard {
                FtpConn::Plain(s) => {
                    let mut stream = s
                        .retr_as_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            drop(stream);
                            return Err(BackendError::Other("cancelled".into()));
                        }
                        let n = stream
                            .read(&mut buf)
                            .map_err(|e| BackendError::Other(e.to_string()))?;
                        if n == 0 {
                            break;
                        }
                        local_file.write_all(&buf[..n])?;
                        total += n as u64;
                        progress.fetch_add(n as u64, Ordering::Relaxed);
                    }
                    s.finalize_retr_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
                FtpConn::Tls(s) => {
                    let mut stream = s
                        .retr_as_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    loop {
                        if cancel.load(Ordering::Relaxed) {
                            drop(stream);
                            return Err(BackendError::Other("cancelled".into()));
                        }
                        let n = stream
                            .read(&mut buf)
                            .map_err(|e| BackendError::Other(e.to_string()))?;
                        if n == 0 {
                            break;
                        }
                        local_file.write_all(&buf[..n])?;
                        total += n as u64;
                        progress.fetch_add(n as u64, Ordering::Relaxed);
                    }
                    s.finalize_retr_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
            }
            local_file.flush()?;
            Ok(total)
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    pub async fn read_all_bytes(&self, remote_path: &VfsPath) -> Result<Vec<u8>, BackendError> {
        let conn = self.conn.clone();
        let rp = remote_path.as_str().to_string();
        tokio::task::spawn_blocking(move || -> Result<Vec<u8>, BackendError> {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            let mut out = Vec::new();
            match &mut *guard {
                FtpConn::Plain(s) => {
                    let mut stream = s
                        .retr_as_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    stream
                        .read_to_end(&mut out)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    s.finalize_retr_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
                FtpConn::Tls(s) => {
                    let mut stream = s
                        .retr_as_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    stream
                        .read_to_end(&mut out)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    s.finalize_retr_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
            }
            Ok(out)
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    pub async fn write_all_bytes(
        &self,
        remote_path: &VfsPath,
        data: Vec<u8>,
    ) -> Result<(), BackendError> {
        let conn = self.conn.clone();
        let rp = remote_path.as_str().to_string();
        tokio::task::spawn_blocking(move || -> Result<(), BackendError> {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            match &mut *guard {
                FtpConn::Plain(s) => {
                    let mut stream = s
                        .put_with_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    stream
                        .write_all(&data)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    stream
                        .flush()
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    s.finalize_put_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
                FtpConn::Tls(s) => {
                    let mut stream = s
                        .put_with_stream(&rp)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    stream
                        .write_all(&data)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    stream
                        .flush()
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    s.finalize_put_stream(stream)
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }
}

fn parse_ftp_line(line: &str, parent: &VfsPath) -> Option<VfsEntry> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = FtpListFile::try_from(trimmed).ok()?;
    let name = parsed.name().to_string();
    if name == "." || name == ".." {
        return None;
    }
    let path = parent.join_segment(&name).ok()?;
    let kind = if parsed.is_symlink() {
        EntryKind::Symlink
    } else if parsed.is_directory() {
        EntryKind::Directory
    } else {
        EntryKind::File
    };
    let modified: Option<DateTime<Utc>> = Some(DateTime::<Utc>::from(parsed.modified()));

    Some(VfsEntry {
        name,
        path,
        kind,
        size: parsed.size() as u64,
        modified,
        permissions: None,
        inode: None,
        link_target: parsed.symlink().map(|p| p.to_string_lossy().to_string()),
        owner: parsed.uid().map(|u| u.to_string()),
        group: parsed.gid().map(|g| g.to_string()),
    })
}

#[async_trait]
impl StorageBackend for FtpBackend {
    fn scheme(&self) -> &'static str {
        self.scheme
    }

    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            supports_resume: true,
            supports_chmod: false,
            supports_mtime: false,
            supports_remote_hash: false,
            supports_remote_compress: false,
            case_sensitive: true,
        }
    }

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, BackendError> {
        let conn = self.conn.clone();
        let path_owned = path.clone();
        let path_str = path.as_str().to_string();
        tokio::task::spawn_blocking(move || -> Result<Vec<VfsEntry>, BackendError> {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            let lines = match &mut *guard {
                FtpConn::Plain(s) => s
                    .list(Some(&path_str))
                    .map_err(|e| BackendError::Other(e.to_string()))?,
                FtpConn::Tls(s) => s
                    .list(Some(&path_str))
                    .map_err(|e| BackendError::Other(e.to_string()))?,
            };
            let mut entries = Vec::with_capacity(lines.len());
            for line in lines {
                if let Some(entry) = parse_ftp_line(&line, &path_owned) {
                    entries.push(entry);
                }
            }
            Ok(entries)
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    async fn stat(&self, path: &VfsPath) -> Result<VfsEntry, BackendError> {
        let parent = path.parent().unwrap_or_else(|| VfsPath::new("/"));
        let name = path.file_name().unwrap_or(path.as_str());
        let list = self.list_dir(&parent).await?;
        list.into_iter()
            .find(|e| e.name == name)
            .ok_or_else(|| BackendError::NotFound(path.as_str().to_string()))
    }

    async fn mkdir(&self, path: &VfsPath) -> Result<(), BackendError> {
        let conn = self.conn.clone();
        let p = path.as_str().to_string();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            match &mut *guard {
                FtpConn::Plain(s) => s.mkdir(&p).map_err(|e| BackendError::Other(e.to_string())),
                FtpConn::Tls(s) => s.mkdir(&p).map_err(|e| BackendError::Other(e.to_string())),
            }
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    async fn remove(&self, path: &VfsPath, recursive: bool) -> Result<(), BackendError> {
        let is_dir = self
            .stat(path)
            .await
            .map(|e| e.kind == EntryKind::Directory)
            .unwrap_or(recursive);
        let conn = self.conn.clone();
        let p = path.as_str().to_string();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            if is_dir {
                match &mut *guard {
                    FtpConn::Plain(s) => s.rmdir(&p).map_err(|e| BackendError::Other(e.to_string())),
                    FtpConn::Tls(s) => s.rmdir(&p).map_err(|e| BackendError::Other(e.to_string())),
                }
            } else {
                match &mut *guard {
                    FtpConn::Plain(s) => s.rm(&p).map_err(|e| BackendError::Other(e.to_string())),
                    FtpConn::Tls(s) => s.rm(&p).map_err(|e| BackendError::Other(e.to_string())),
                }
            }
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), BackendError> {
        let conn = self.conn.clone();
        let f = from.as_str().to_string();
        let t = to.as_str().to_string();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
            match &mut *guard {
                FtpConn::Plain(s) => s
                    .rename(&f, &t)
                    .map_err(|e| BackendError::Other(e.to_string())),
                FtpConn::Tls(s) => s
                    .rename(&f, &t)
                    .map_err(|e| BackendError::Other(e.to_string())),
            }
        })
        .await
        .map_err(|e| BackendError::Other(e.to_string()))?
    }

    async fn set_metadata(
        &self,
        path: &VfsPath,
        meta: &MetadataUpdate,
    ) -> Result<(), BackendError> {
        if let Some(mode) = meta.permissions {
            let cmd = format!("SITE CHMOD {:o} {}", mode & 0o7777, path.as_str());
            let conn = self.conn.clone();
            tokio::task::spawn_blocking(move || {
                let mut guard = conn
                    .lock()
                    .map_err(|_| BackendError::Other("ftp mutex poisoned".into()))?;
                let _resp: Response = match &mut *guard {
                    FtpConn::Plain(s) => s
                        .site(cmd)
                        .map_err(|e| BackendError::Other(e.to_string()))?,
                    FtpConn::Tls(s) => s
                        .site(cmd)
                        .map_err(|e| BackendError::Other(e.to_string()))?,
                };
                Ok::<(), BackendError>(())
            })
            .await
            .map_err(|e| BackendError::Other(e.to_string()))??;
        }
        Ok(())
    }

    async fn open_read(
        &self,
        _path: &VfsPath,
        _offset: u64,
    ) -> Result<Box<dyn AsyncRead + Unpin + Send>, BackendError> {
        Err(BackendError::Unsupported(
            "Use FtpBackend::download_streaming for FTP/FTPS transfers".into(),
        ))
    }

    async fn open_write(
        &self,
        _path: &VfsPath,
        _offset: u64,
        _opts: WriteOptions,
    ) -> Result<Box<dyn AsyncWrite + Unpin + Send>, BackendError> {
        Err(BackendError::Unsupported(
            "Use FtpBackend::upload_streaming for FTP/FTPS transfers".into(),
        ))
    }

    async fn compute_hash(
        &self,
        _path: &VfsPath,
        _algo: HashAlgo,
    ) -> Result<Option<String>, BackendError> {
        Ok(None)
    }
}
