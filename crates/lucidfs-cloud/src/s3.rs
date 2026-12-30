use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use lucidfs_core::{
    BackendCapabilities, BackendError, EntryKind, HashAlgo, MetadataUpdate, StorageBackend,
    VfsEntry, VfsPath, WriteOptions,
};
use lucidfs_vault::{AuthConfig, ServerProfile};
use reqwest::{header::HeaderMap, header::HeaderValue, Client, Method, Url};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::{extract_xml_blocks, extract_xml_text, hex_lower, percent_encode_component, percent_encode_path};

type HmacSha256 = Hmac<Sha256>;

pub struct S3Backend {
    client: Client,
    endpoint: String,
    host_header: String,
    bucket: String,
    region: String,
    access_key: String,
    secret_key: String,
}

impl S3Backend {
    pub async fn connect(profile: &ServerProfile) -> Result<Self, BackendError> {
        let raw_endpoint = profile
            .endpoint
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("https://{}", profile.host));
        let endpoint = raw_endpoint.trim_end_matches('/').to_string();
        let parsed = Url::parse(&endpoint)
            .map_err(|e| BackendError::InvalidPath(format!("Endpoint S3 invalide : {e}")))?;
        let host_header = match parsed.port() {
            Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or(&profile.host)),
            None => parsed.host_str().unwrap_or(&profile.host).to_string(),
        };
        let bucket = profile
            .bucket
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| BackendError::InvalidPath("Nom du bucket S3 requis".into()))?;
        let region = profile
            .region
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "auto".into());
        let access_key = profile.username.trim().to_string();
        let secret_key = match &profile.auth {
            AuthConfig::Password { secret } => secret.clone(),
            _ => {
                return Err(BackendError::Unsupported(
                    "S3/R2 requiert Access Key + Secret Key".into(),
                ));
            }
        };

        let client = Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .map_err(|e| BackendError::Connection(e.to_string()))?;

        let backend = Self {
            client,
            endpoint,
            host_header,
            bucket,
            region,
            access_key,
            secret_key,
        };

        let _ = backend.list_dir(&VfsPath::new("/")).await?;
        Ok(backend)
    }

    fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
        let mut mac = HmacSha256::new_from_slice(key).expect("HMAC key");
        mac.update(data);
        mac.finalize().into_bytes().to_vec()
    }

    fn sign_headers(
        &self,
        method: &str,
        canonical_uri: &str,
        canonical_query: &str,
        payload_hash: &str,
        extra_headers: &[(String, String)],
    ) -> Result<HeaderMap, BackendError> {
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();

        let mut headers_list = vec![
            ("host".to_string(), self.host_header.clone()),
            ("x-amz-content-sha256".to_string(), payload_hash.to_string()),
            ("x-amz-date".to_string(), amz_date.clone()),
        ];
        for (k, v) in extra_headers {
            headers_list.push((k.to_lowercase(), v.trim().to_string()));
        }
        headers_list.sort_by(|a, b| a.0.cmp(&b.0));

        let canonical_headers: String = headers_list
            .iter()
            .map(|(k, v)| format!("{k}:{v}\n"))
            .collect();
        let signed_headers: String = headers_list
            .iter()
            .map(|(k, _)| k.as_str())
            .collect::<Vec<_>>()
            .join(";");

        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let req_hash = hex_lower(&Sha256::digest(canonical_request.as_bytes()));
        let scope = format!("{date_stamp}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!("AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{req_hash}");

        let k_date = Self::hmac(format!("AWS4{}", self.secret_key).as_bytes(), date_stamp.as_bytes());
        let k_region = Self::hmac(&k_date, self.region.as_bytes());
        let k_service = Self::hmac(&k_region, b"s3");
        let k_signing = Self::hmac(&k_service, b"aws4_request");
        let signature = hex_lower(&Self::hmac(&k_signing, string_to_sign.as_bytes()));

        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key
        );

        let mut map = HeaderMap::new();
        map.insert("x-amz-date", HeaderValue::from_str(&amz_date).map_err(|e| BackendError::Other(e.to_string()))?);
        map.insert("x-amz-content-sha256", HeaderValue::from_str(payload_hash).map_err(|e| BackendError::Other(e.to_string()))?);
        map.insert("authorization", HeaderValue::from_str(&auth).map_err(|e| BackendError::Other(e.to_string()))?);
        for (k, v) in extra_headers {
            if let (Ok(hn), Ok(hv)) = (
                reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                map.insert(hn, hv);
            }
        }
        Ok(map)
    }

    fn key_for(path: &VfsPath) -> String {
        path.as_str().trim_start_matches('/').to_string()
    }

    fn uri_for_object(&self, key: &str) -> String {
        let base = format!("/{}", percent_encode_component(&self.bucket));
        if key.is_empty() {
            base
        } else {
            format!("{base}/{}", percent_encode_path(key))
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
        let key = Self::key_for(remote_path);
        let uri = self.uri_for_object(&key);
        let headers = self.sign_headers("GET", &uri, "", "UNSIGNED-PAYLOAD", &[])?;
        let url = format!("{}{uri}", self.endpoint);
        let mut resp = self
            .client
            .request(Method::GET, &url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("S3 GET {} : {}", resp.status(), key)));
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
        let key = Self::key_for(remote_path);
        let uri = self.uri_for_object(&key);
        let headers = self.sign_headers("GET", &uri, "", "UNSIGNED-PAYLOAD", &[])?;
        let url = format!("{}{uri}", self.endpoint);
        let resp = self
            .client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("S3 GET {} : {}", resp.status(), key)));
        }
        resp.bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| BackendError::Other(e.to_string()))
    }

    pub async fn write_all_bytes(&self, remote_path: &VfsPath, data: Vec<u8>) -> Result<(), BackendError> {
        let key = Self::key_for(remote_path);
        let uri = self.uri_for_object(&key);
        let hash = hex_lower(&Sha256::digest(&data));
        let headers = self.sign_headers("PUT", &uri, "", &hash, &[])?;
        let url = format!("{}{uri}", self.endpoint);
        let resp = self
            .client
            .put(&url)
            .headers(headers)
            .body(data)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(BackendError::Other(format!("S3 PUT {status} : {text}")));
        }
        Ok(())
    }

    pub async fn close(&self) -> Result<(), BackendError> {
        Ok(())
    }
}

#[async_trait]
impl StorageBackend for S3Backend {
    fn scheme(&self) -> &'static str {
        "s3"
    }

    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            supports_resume: false,
            supports_chmod: false,
            supports_mtime: true,
            supports_remote_hash: false,
            supports_remote_compress: false,
            case_sensitive: true,
        }
    }

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, BackendError> {
        let mut prefix = Self::key_for(path);
        if !prefix.is_empty() && !prefix.ends_with('/') {
            prefix.push('/');
        }
        let mut query_parts = vec![
            ("delimiter", "/".to_string()),
            ("list-type", "2".to_string()),
        ];
        if !prefix.is_empty() {
            query_parts.push(("prefix", prefix.clone()));
        }
        query_parts.sort_by(|a, b| a.0.cmp(b.0));
        let canonical_query: String = query_parts
            .iter()
            .map(|(k, v)| format!("{}={}", percent_encode_component(k), percent_encode_component(v)))
            .collect::<Vec<_>>()
            .join("&");

        let uri = format!("/{}", percent_encode_component(&self.bucket));
        let empty_hash = hex_lower(&Sha256::digest(b""));
        let headers = self.sign_headers("GET", &uri, &canonical_query, &empty_hash, &[])?;
        let url = format!("{}{uri}?{canonical_query}", self.endpoint);

        let resp = self
            .client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(BackendError::Connection(format!("S3 LIST {status} : {body}")));
        }
        let xml = resp.text().await.map_err(|e| BackendError::Other(e.to_string()))?;

        let mut entries = Vec::new();

        for cp in extract_xml_blocks(&xml, "CommonPrefixes") {
            if let Some(p) = extract_xml_text(cp, "Prefix") {
                let rel = p.strip_prefix(&prefix).unwrap_or(&p).trim_end_matches('/');
                if rel.is_empty() {
                    continue;
                }
                let full = format!("/{}", p.trim_end_matches('/'));
                entries.push(VfsEntry {
                    name: rel.to_string(),
                    path: VfsPath::new(full),
                    kind: EntryKind::Directory,
                    size: 0,
                    modified: None,
                    permissions: None,
                    inode: None,
                    link_target: None,
                    owner: None,
                    group: None,
                });
            }
        }

        for item in extract_xml_blocks(&xml, "Contents") {
            if let Some(k) = extract_xml_text(item, "Key") {
                if k == prefix || k.ends_with('/') {
                    continue;
                }
                let rel = k.strip_prefix(&prefix).unwrap_or(&k);
                if rel.is_empty() || rel.contains('/') {
                    continue;
                }
                let size = extract_xml_text(item, "Size")
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
                let modified = extract_xml_text(item, "LastModified")
                    .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                    .map(|dt| dt.with_timezone(&Utc));
                entries.push(VfsEntry {
                    name: rel.to_string(),
                    path: VfsPath::new(format!("/{}", k.trim_start_matches('/'))),
                    kind: EntryKind::File,
                    size,
                    modified,
                    permissions: None,
                    inode: None,
                    link_target: None,
                    owner: None,
                    group: None,
                });
            }
        }

        Ok(entries)
    }

    async fn stat(&self, path: &VfsPath) -> Result<VfsEntry, BackendError> {
        let key = Self::key_for(path);
        let uri = self.uri_for_object(&key);
        let empty_hash = hex_lower(&Sha256::digest(b""));
        let headers = self.sign_headers("HEAD", &uri, "", &empty_hash, &[])?;
        let url = format!("{}{uri}", self.endpoint);
        let resp = self
            .client
            .head(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::NotFound(path.as_str().to_string()));
        }
        let size = resp
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let name = path.file_name().unwrap_or(path.as_str()).to_string();
        Ok(VfsEntry {
            name,
            path: path.clone(),
            kind: EntryKind::File,
            size,
            modified: None,
            permissions: None,
            inode: None,
            link_target: None,
            owner: None,
            group: None,
        })
    }

    async fn mkdir(&self, path: &VfsPath) -> Result<(), BackendError> {
        let mut key = Self::key_for(path);
        if !key.ends_with('/') {
            key.push('/');
        }
        self.write_all_bytes(&VfsPath::new(format!("/{key}")), Vec::new()).await
    }

    async fn remove(&self, path: &VfsPath, _recursive: bool) -> Result<(), BackendError> {
        let key = Self::key_for(path);
        let uri = self.uri_for_object(&key);
        let empty_hash = hex_lower(&Sha256::digest(b""));
        let headers = self.sign_headers("DELETE", &uri, "", &empty_hash, &[])?;
        let url = format!("{}{uri}", self.endpoint);
        let resp = self
            .client
            .delete(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() && resp.status().as_u16() != 204 {
            return Err(BackendError::Other(format!("S3 DELETE {}", resp.status())));
        }
        Ok(())
    }

    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), BackendError> {
        let copy_src = format!("/{}/{}", percent_encode_component(&self.bucket), percent_encode_path(&Self::key_for(from)));
        let uri = self.uri_for_object(&Self::key_for(to));
        let empty_hash = hex_lower(&Sha256::digest(b""));
        let headers = self.sign_headers("PUT", &uri, "", &empty_hash, &[("x-amz-copy-source".into(), copy_src)])?;
        let url = format!("{}{uri}", self.endpoint);
        let resp = self
            .client
            .put(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(BackendError::Other(format!("S3 COPY {}", resp.status())));
        }
        self.remove(from, false).await
    }

    async fn set_metadata(&self, _path: &VfsPath, _meta: &MetadataUpdate) -> Result<(), BackendError> {
        Ok(())
    }

    async fn open_read(
        &self,
        _path: &VfsPath,
        _offset: u64,
    ) -> Result<Box<dyn AsyncRead + Unpin + Send>, BackendError> {
        Err(BackendError::Unsupported("Use S3Backend::download_streaming".into()))
    }

    async fn open_write(
        &self,
        _path: &VfsPath,
        _offset: u64,
        _opts: WriteOptions,
    ) -> Result<Box<dyn AsyncWrite + Unpin + Send>, BackendError> {
        Err(BackendError::Unsupported("Use S3Backend::upload_streaming".into()))
    }

    async fn compute_hash(&self, _path: &VfsPath, _algo: HashAlgo) -> Result<Option<String>, BackendError> {
        Ok(None)
    }
}
