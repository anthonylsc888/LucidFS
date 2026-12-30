use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use lucidfs_core::{
    BackendCapabilities, BackendError, EntryKind, HashAlgo, MetadataUpdate, StorageBackend,
    VfsEntry, VfsPath, WriteOptions,
};
use lucidfs_vault::{AuthConfig, ServerProfile};
use reqwest::{Client, Method, Url};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::{extract_xml_blocks, extract_xml_text, percent_encode_path};

pub struct WebDavBackend {
    client: Client,
    base_url: String,
    base_path: String,
    username: String,
    password: String,
}

impl WebDavBackend {
    pub async fn connect(profile: &ServerProfile) -> Result<Self, BackendError> {
        let raw_endpoint = profile
            .endpoint
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let scheme = if profile.port == 80 { "http" } else { "https" };
                format!("{scheme}://{}:{}", profile.host, profile.port)
            });
        let base_url = raw_endpoint.trim_end_matches('/').to_string();
        let parsed = Url::parse(&base_url)
            .map_err(|e| BackendError::InvalidPath(format!("URL WebDAV invalide : {e}")))?;
        let base_path = parsed.path().trim_end_matches('/').to_string();
        let password = match &profile.auth {
            AuthConfig::Password { secret } => secret.clone(),
            _ => {
                return Err(BackendError::Unsupported(
                    "WebDAV requiert un utilisateur + mot de passe".into(),
                ));
            }
        };

        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|e| BackendError::Connection(e.to_string()))?;

        let backend = Self {
            client,
            base_url,
            base_path,
            username: profile.username.clone(),
            password,
        };

        let _ = backend.list_dir(&VfsPath::new("/")).await?;
        Ok(backend)
    }

    fn url_for(&self, path: &VfsPath) -> String {
        let p = path.as_str().trim_start_matches('/');
        if p.is_empty() {
            format!("{}/", self.base_url)
        } else {
            format!("{}/{}", self.base_url, percent_encode_path(p))
        }
    }

    pub async fn upload_streaming(
        &self,
        local_path: &Path,
        remote_path: &VfsPath,
        progress: Arc<AtomicU64>,
        cancel: Arc<AtomicBool>,
        bandwidth_limit_kbps: u64,
    ) -> Result<u64, BackendError> {
        let mut f = tokio::fs::File::open(local_path).await?;
        let mut data = Vec::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(BackendError::Other("cancelled".into()));
            }
            let n = f.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            data.extend_from_slice(&buf[..n]);
            if bandwidth_limit_kbps > 0 {
                let delay_ms = (n as u64 * 1000) / (bandwidth_limit_kbps * 1024).max(1);
                if delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                }
            }
        }
        let total = data.len() as u64;
        self.write_all_bytes(remote_path, data).await?;
        progress.store(total, Ordering::Relaxed);
        Ok(total)
    }

    pub async fn download_streaming(
        &self,
        remote_path: &VfsPath,
        local_path: &Path,
        progress: Arc<AtomicU64>,
        cancel: Arc<AtomicBool>,
        bandwidth_limit_kbps: u64,
    ) -> Result<u64, BackendError> {
        let url = self.url_for(remote_path);
        let mut resp = self
            .client
            .get(&url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("WebDAV GET {}", resp.status())));
        }
        let mut file = tokio::fs::File::create(local_path).await?;
        let mut total = 0u64;
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?
        {
            if cancel.load(Ordering::Relaxed) {
                return Err(BackendError::Other("cancelled".into()));
            }
            file.write_all(&chunk).await?;
            let n = chunk.len() as u64;
            total += n;
            progress.fetch_add(n, Ordering::Relaxed);
            if bandwidth_limit_kbps > 0 {
                let delay_ms = (n * 1000) / (bandwidth_limit_kbps * 1024).max(1);
                if delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                }
            }
        }
        file.flush().await?;
        Ok(total)
    }

    pub async fn read_all_bytes(&self, remote_path: &VfsPath) -> Result<Vec<u8>, BackendError> {
        let url = self.url_for(remote_path);
        let resp = self
            .client
            .get(&url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("WebDAV GET {}", resp.status())));
        }
        resp.bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| BackendError::Other(e.to_string()))
    }

    pub async fn write_all_bytes(&self, remote_path: &VfsPath, data: Vec<u8>) -> Result<(), BackendError> {
        let url = self.url_for(remote_path);
        let resp = self
            .client
            .put(&url)
            .basic_auth(&self.username, Some(&self.password))
            .body(data)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("WebDAV PUT {}", resp.status())));
        }
        Ok(())
    }

    pub async fn close(&self) -> Result<(), BackendError> {
        Ok(())
    }
}

#[async_trait]
impl StorageBackend for WebDavBackend {
    fn scheme(&self) -> &'static str {
        "webdav"
    }

    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            supports_resume: true,
            supports_chmod: false,
            supports_mtime: true,
            supports_remote_hash: false,
            supports_remote_compress: false,
            case_sensitive: true,
        }
    }

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, BackendError> {
        let url = self.url_for(path);
        let propfind = Method::from_bytes(b"PROPFIND").unwrap();
        let resp = self
            .client
            .request(propfind, &url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Depth", "1")
            .header("Content-Type", "application/xml")
            .body(r#"<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:allprop/></D:propfind>"#)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;

        if !resp.status().is_success() && resp.status().as_u16() != 207 {
            return Err(BackendError::Connection(format!("WebDAV PROPFIND {}", resp.status())));
        }
        let xml = resp.text().await.map_err(|e| BackendError::Other(e.to_string()))?;
        let req_path = path.as_str().trim_end_matches('/');

        let mut entries = Vec::new();
        for block in extract_xml_blocks(&xml, "response") {
            let Some(href_raw) = extract_xml_text(block, "href") else {
                continue;
            };
            let decoded_href = href_raw.replace("%20", " ");
            let rel_href = decoded_href
                .strip_prefix(&self.base_path)
                .unwrap_or(&decoded_href)
                .trim_end_matches('/');
            let normalized = if rel_href.is_empty() { "/" } else { rel_href };
            if normalized == req_path || (req_path.is_empty() && normalized == "/") {
                continue;
            }
            let name = normalized
                .rsplit('/')
                .next()
                .unwrap_or("")
                .to_string();
            if name.is_empty() {
                continue;
            }
            let is_dir = block.contains("collection") && !extract_xml_blocks(block, "collection").is_empty();
            let size = extract_xml_text(block, "getcontentlength")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let modified = extract_xml_text(block, "getlastmodified")
                .and_then(|s| DateTime::parse_from_rfc2822(&s).ok())
                .map(|dt| dt.with_timezone(&Utc));

            entries.push(VfsEntry {
                name,
                path: VfsPath::new(normalized),
                kind: if is_dir {
                    EntryKind::Directory
                } else {
                    EntryKind::File
                },
                size,
                modified,
                permissions: None,
                inode: None,
                link_target: None,
                owner: None,
                group: None,
            });
        }

        Ok(entries)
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
        let mkcol = Method::from_bytes(b"MKCOL").unwrap();
        let resp = self
            .client
            .request(mkcol, self.url_for(path))
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("WebDAV MKCOL {}", resp.status())));
        }
        Ok(())
    }

    async fn remove(&self, path: &VfsPath, _recursive: bool) -> Result<(), BackendError> {
        let resp = self
            .client
            .delete(self.url_for(path))
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() && resp.status().as_u16() != 204 {
            return Err(BackendError::Other(format!("WebDAV DELETE {}", resp.status())));
        }
        Ok(())
    }

    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), BackendError> {
        let mv = Method::from_bytes(b"MOVE").unwrap();
        let resp = self
            .client
            .request(mv, self.url_for(from))
            .basic_auth(&self.username, Some(&self.password))
            .header("Destination", self.url_for(to))
            .header("Overwrite", "T")
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("WebDAV MOVE {}", resp.status())));
        }
        Ok(())
    }

    async fn set_metadata(&self, _path: &VfsPath, _meta: &MetadataUpdate) -> Result<(), BackendError> {
        Ok(())
    }

    async fn open_read(
        &self,
        _path: &VfsPath,
        _offset: u64,
    ) -> Result<Box<dyn AsyncRead + Unpin + Send>, BackendError> {
        Err(BackendError::Unsupported("Use WebDavBackend::download_streaming".into()))
    }

    async fn open_write(
        &self,
        _path: &VfsPath,
        _offset: u64,
        _opts: WriteOptions,
    ) -> Result<Box<dyn AsyncWrite + Unpin + Send>, BackendError> {
        Err(BackendError::Unsupported("Use WebDavBackend::upload_streaming".into()))
    }

    async fn compute_hash(&self, _path: &VfsPath, _algo: HashAlgo) -> Result<Option<String>, BackendError> {
        Ok(None)
    }
}
