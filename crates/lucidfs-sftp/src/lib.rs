pub mod archive;
pub mod known_hosts;

use std::collections::BTreeMap;
use std::io::SeekFrom;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use base64::Engine;
use chrono::{DateTime, Utc};
use lucidfs_core::{
    BackendCapabilities, BackendError, EntryKind, HashAlgo, MetadataUpdate, StorageBackend,
    VfsEntry, VfsPath, WriteOptions,
};
use lucidfs_vault::{AuthConfig, KnownHostsPolicy, ServerProfile};
use russh::client::{self, Handle, Msg};
use russh::keys::ssh_key::PublicKey;
use russh::keys::PublicKeyBase64;
use russh_keys::key::PrivateKeyWithHashAlg;
use russh::{Channel, ChannelId, Disconnect};
use russh_sftp::client::{RawSftpSession, SftpSession};
use russh_sftp::protocol::{FileAttributes, OpenFlags, StatusCode};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{Mutex, Semaphore};
use tokio::task::JoinSet;

pub use archive::{build_hash_command, build_tar_stream_command, RemoteCompression};
pub use known_hosts::{sha256_fingerprint, HostKeyStatus, KnownHostsStore};

struct ClientHandler {
    host: String,
    port: u16,
    policy: KnownHostsPolicy,
    known_hosts: Arc<Mutex<KnownHostsStore>>,
    last_host_key: Arc<Mutex<Option<(HostKeyStatus, String)>>>,
}

#[async_trait]
impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        let algo = server_public_key.algorithm().to_string();
        let raw = server_public_key.public_key_bytes();
        let raw_b64 = base64::engine::general_purpose::STANDARD.encode(&raw);
        let status = self
            .known_hosts
            .lock()
            .await
            .verify(&self.host, self.port, &algo, &raw);

        let accepted = match (&status, self.policy) {
            (HostKeyStatus::Trusted, _) => true,
            (HostKeyStatus::Mismatch { .. }, _) => false,
            (HostKeyStatus::Unknown { .. }, KnownHostsPolicy::Strict) => false,
            (HostKeyStatus::Unknown { .. }, KnownHostsPolicy::AskOnNew) => false,
        };
        *self.last_host_key.lock().await = Some((status, raw_b64));
        Ok(accepted)
    }
}

pub struct SftpBackend {
    session: Handle<ClientHandler>,
    sftp: Option<Arc<SftpSession>>,
    concurrency: Arc<Semaphore>,
}

impl SftpBackend {
    fn sftp(&self) -> Result<&SftpSession, BackendError> {
        self.sftp
            .as_deref()
            .ok_or_else(|| BackendError::Unsupported("Sous-système SFTP non ouvert (session SSH seule)".into()))
    }
    pub async fn connect_via_bastion(
        profile: &ServerProfile,
        bastion: &ServerProfile,
        known_hosts: Arc<Mutex<KnownHostsStore>>,
    ) -> Result<Self, BackendError> {
        let jump = Self::connect(bastion, known_hosts.clone()).await?;
        let channel = jump
            .open_direct_tcpip(&profile.host, profile.port as u32, "127.0.0.1", 0)
            .await?;
        let stream = channel.into_stream();

        let config = Arc::new(client::Config {
            keepalive_interval: Some(Duration::from_secs(15)),
            keepalive_max: 3,
            window_size: 8 * 1024 * 1024,
            ..Default::default()
        });

        let last_key = Arc::new(Mutex::new(None));
        let handler = ClientHandler {
            host: profile.host.clone(),
            port: profile.port,
            policy: profile.known_hosts_policy,
            known_hosts,
            last_host_key: last_key.clone(),
        };

        let mut session = match client::connect_stream(config, stream, handler).await {
            Ok(s) => s,
            Err(e) => {
                if let Some((status, raw_b64)) = last_key.lock().await.take() {
                    match status {
                        HostKeyStatus::Unknown {
                            host_key_id,
                            fingerprint_sha256,
                            algorithm,
                        } => {
                            return Err(BackendError::HostKeyRejected(format!(
                                "UNKNOWN_HOST_KEY|{host_key_id}|{algorithm}|{fingerprint_sha256}|{raw_b64}"
                            )));
                        }
                        HostKeyStatus::Mismatch {
                            host_key_id,
                            expected_fingerprint,
                            presented_fingerprint,
                            algorithm,
                        } => {
                            return Err(BackendError::HostKeyRejected(format!(
                                "MISMATCH_MITM|{host_key_id}|{algorithm}|{expected_fingerprint}|{presented_fingerprint}"
                            )));
                        }
                        HostKeyStatus::Trusted => {}
                    }
                }
                return Err(BackendError::Connection(format!(
                    "{}:{} (via {}) -> {e}",
                    profile.host, profile.port, bastion.host
                )));
            }
        };

        let authed = match &profile.auth {
            AuthConfig::Password { secret } => session
                .authenticate_password(&profile.username, secret)
                .await
                .map_err(|e| BackendError::PermissionDenied(e.to_string()))?,
            AuthConfig::PrivateKey {
                key_path,
                passphrase,
            } => {
                let key = russh_keys::load_secret_key(key_path, passphrase.as_deref())
                    .map_err(|e| BackendError::PermissionDenied(format!("key load failed: {e}")))?;
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), None)
                    .map_err(|e| BackendError::PermissionDenied(format!("key hash error: {e}")))?;
                session
                    .authenticate_publickey(&profile.username, key_with_alg)
                    .await
                    .map_err(|e| BackendError::PermissionDenied(e.to_string()))?
            }
            AuthConfig::SshAgent => {
                return Err(BackendError::Unsupported(
                    "SSH agent connector will be wired per-OS (OpenSSH pipe / SSH_AUTH_SOCK)".into(),
                ));
            }
        };

        if !authed {
            return Err(BackendError::PermissionDenied("SSH authentication failed".into()));
        }

        let sftp = if profile.protocol == lucidfs_vault::Protocol::Ssh {
            None
        } else {
            let ch = session
                .channel_open_session()
                .await
                .map_err(|e| BackendError::Connection(e.to_string()))?;
            ch.request_subsystem(true, "sftp")
                .await
                .map_err(|e| BackendError::Connection(e.to_string()))?;
            let session_sftp = SftpSession::new(ch.into_stream())
                .await
                .map_err(|e| BackendError::Connection(e.to_string()))?;
            Some(Arc::new(session_sftp))
        };

        let permits = profile.pool_size.clamp(1, 8) * 4;
        Ok(Self {
            session,
            sftp,
            concurrency: Arc::new(Semaphore::new(permits)),
        })
    }

    pub async fn connect(
        profile: &ServerProfile,
        known_hosts: Arc<Mutex<KnownHostsStore>>,
    ) -> Result<Self, BackendError> {
        let config = Arc::new(client::Config {
            keepalive_interval: Some(Duration::from_secs(15)),
            keepalive_max: 3,
            window_size: 8 * 1024 * 1024,
            ..Default::default()
        });

        let last_key = Arc::new(Mutex::new(None));
        let handler = ClientHandler {
            host: profile.host.clone(),
            port: profile.port,
            policy: profile.known_hosts_policy,
            known_hosts,
            last_host_key: last_key.clone(),
        };

        let mut session = match client::connect(config, (profile.host.as_str(), profile.port), handler).await {
            Ok(s) => s,
            Err(e) => {
                if let Some((status, raw_b64)) = last_key.lock().await.take() {
                    match status {
                        HostKeyStatus::Unknown {
                            host_key_id,
                            fingerprint_sha256,
                            algorithm,
                        } => {
                            return Err(BackendError::HostKeyRejected(format!(
                                "UNKNOWN_HOST_KEY|{host_key_id}|{algorithm}|{fingerprint_sha256}|{raw_b64}"
                            )));
                        }
                        HostKeyStatus::Mismatch {
                            host_key_id,
                            expected_fingerprint,
                            presented_fingerprint,
                            algorithm,
                        } => {
                            return Err(BackendError::HostKeyRejected(format!(
                                "MISMATCH_MITM|{host_key_id}|{algorithm}|{expected_fingerprint}|{presented_fingerprint}"
                            )));
                        }
                        HostKeyStatus::Trusted => {}
                    }
                }
                return Err(BackendError::Connection(format!(
                    "{}:{} -> {e}",
                    profile.host, profile.port
                )));
            }
        };

        let authed = match &profile.auth {
            AuthConfig::Password { secret } => session
                .authenticate_password(&profile.username, secret)
                .await
                .map_err(|e| BackendError::PermissionDenied(e.to_string()))?,
            AuthConfig::PrivateKey {
                key_path,
                passphrase,
            } => {
                let key = russh_keys::load_secret_key(key_path, passphrase.as_deref())
                    .map_err(|e| BackendError::PermissionDenied(format!("key load failed: {e}")))?;
                let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), None)
                    .map_err(|e| BackendError::PermissionDenied(format!("key hash error: {e}")))?;
                session
                    .authenticate_publickey(&profile.username, key_with_alg)
                    .await
                    .map_err(|e| BackendError::PermissionDenied(e.to_string()))?
            }
            AuthConfig::SshAgent => {
                return Err(BackendError::Unsupported(
                    "SSH agent connector will be wired per-OS (OpenSSH pipe / SSH_AUTH_SOCK)".into(),
                ));
            }
        };

        if !authed {
            return Err(BackendError::PermissionDenied("SSH authentication failed".into()));
        }

        let sftp = if profile.protocol == lucidfs_vault::Protocol::Ssh {
            None
        } else {
            let channel = session
                .channel_open_session()
                .await
                .map_err(|e| BackendError::Connection(e.to_string()))?;
            channel
                .request_subsystem(true, "sftp")
                .await
                .map_err(|e| BackendError::Connection(e.to_string()))?;
            let session_sftp = SftpSession::new(channel.into_stream())
                .await
                .map_err(|e| BackendError::Connection(e.to_string()))?;
            Some(Arc::new(session_sftp))
        };

        let permits = profile.pool_size.clamp(1, 8) * 4;
        Ok(Self {
            session,
            sftp,
            concurrency: Arc::new(Semaphore::new(permits)),
        })
    }

    pub async fn open_direct_tcpip(
        &self,
        remote_host: &str,
        remote_port: u32,
        origin_host: &str,
        origin_port: u32,
    ) -> Result<Channel<Msg>, BackendError> {
        self.session
            .channel_open_direct_tcpip(remote_host, remote_port, origin_host, origin_port)
            .await
            .map_err(|e| BackendError::Other(e.to_string()))
    }

    pub async fn open_shell_pty(&self, cols: u32, rows: u32) -> Result<Channel<Msg>, BackendError> {
        let channel = self
            .session
            .channel_open_session()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        channel
            .request_pty(true, "xterm-256color", cols.max(20), rows.max(5), 0, 0, &[])
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;
        channel
            .request_shell(true)
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;
        Ok(channel)
    }

    pub async fn exec_stream(&self, command: &str) -> Result<Channel<Msg>, BackendError> {
        let channel = self
            .session
            .channel_open_session()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        channel
            .exec(true, command)
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;
        Ok(channel)
    }

    pub async fn download_compressed(
        &self,
        remote_dir: &VfsPath,
        local_archive_path: &Path,
        algo: RemoteCompression,
    ) -> Result<u64, BackendError> {
        let parent = remote_dir
            .parent()
            .unwrap_or_else(|| VfsPath::new("/"));
        let name = remote_dir
            .file_name()
            .ok_or_else(|| BackendError::InvalidPath("cannot archive root".into()))?;
        let cmd = build_tar_stream_command(parent.as_str(), name, algo);

        let mut channel = self.exec_stream(&cmd).await?;
        let mut out_file = tokio::fs::File::create(local_archive_path).await?;
        let mut total = 0u64;

        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { ref data } => {
                    out_file.write_all(data).await?;
                    total += data.len() as u64;
                }
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        out_file.flush().await?;
        Ok(total)
    }

    async fn open_raw_sftp(&self) -> Result<(Arc<RawSftpSession>, u32, u32), BackendError> {
        let channel = self
            .session
            .channel_open_session()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;

        let mut raw = RawSftpSession::new(channel.into_stream());
        raw.set_timeout(30);
        raw.init()
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))?;

        let mut max_read: u32 = 32 * 1024;
        let mut max_write: u32 = 32 * 1024;

        if let Ok(limits) = raw.limits().await {
            if limits.max_read_len > 0 {
                max_read = limits.max_read_len.min(255 * 1024) as u32;
            }
            if limits.max_write_len > 0 {
                max_write = limits.max_write_len.min(255 * 1024) as u32;
            }
            raw.set_limits(limits.into());
        }

        Ok((Arc::new(raw), max_read, max_write))
    }

    pub async fn upload_pipelined(
        &self,
        local_path: &Path,
        remote_path: &VfsPath,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<u64, BackendError> {
        self.upload_pipelined_from_offset(local_path, remote_path, 0, progress, cancel)
            .await
    }

    pub async fn upload_pipelined_from_offset(
        &self,
        local_path: &Path,
        remote_path: &VfsPath,
        resume_offset: u64,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<u64, BackendError> {
        const PIPELINE_DEPTH: usize = 32;

        let mut local_file = tokio::fs::File::open(local_path).await?;
        let local_len = local_file.metadata().await.map(|m| m.len()).unwrap_or(0);
        let start_offset = resume_offset.min(local_len);
        if start_offset > 0 {
            local_file.seek(SeekFrom::Start(start_offset)).await?;
            progress.store(start_offset, Ordering::Relaxed);
        }

        let (raw, _max_read, max_write) = self.open_raw_sftp().await?;
        let chunk_size = (max_write as usize).clamp(16 * 1024, 255 * 1024);

        let flags = if start_offset > 0 {
            OpenFlags::WRITE | OpenFlags::CREATE
        } else {
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE
        };
        let handle = raw
            .open(remote_path.as_str(), flags, FileAttributes::empty())
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?
            .handle;

        let mut in_flight: JoinSet<Result<u64, BackendError>> = JoinSet::new();
        let mut offset = start_offset;
        let mut total_written = start_offset;
        let mut eof = false;
        let mut first_err: Option<BackendError> = None;

        while !eof || !in_flight.is_empty() {
            if cancel.load(Ordering::Relaxed) {
                in_flight.abort_all();
                let _ = raw.close(handle).await;
                let _ = raw.close_session();
                return Err(BackendError::Other("cancelled".into()));
            }

            while !eof && in_flight.len() < PIPELINE_DEPTH {
                let mut buf = vec![0u8; chunk_size];
                let mut filled = 0usize;
                while filled < chunk_size {
                    match local_file.read(&mut buf[filled..]).await {
                        Ok(0) => {
                            eof = true;
                            break;
                        }
                        Ok(n) => filled += n,
                        Err(e) => {
                            first_err = Some(BackendError::Io(e));
                            eof = true;
                            break;
                        }
                    }
                }
                if filled == 0 {
                    break;
                }
                buf.truncate(filled);
                let chunk_len = filled as u64;
                let chunk_offset = offset;
                offset += chunk_len;

                let raw_c = raw.clone();
                let handle_c = handle.clone();
                in_flight.spawn(async move {
                    raw_c
                        .write(handle_c, chunk_offset, buf)
                        .await
                        .map_err(|e| BackendError::Other(e.to_string()))?;
                    Ok(chunk_len)
                });
            }

            if let Some(joined) = in_flight.join_next().await {
                match joined {
                    Ok(Ok(n)) => {
                        total_written += n;
                        progress.fetch_add(n, Ordering::Relaxed);
                    }
                    Ok(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                        in_flight.abort_all();
                        break;
                    }
                    Err(e) => {
                        if first_err.is_none() {
                            first_err = Some(BackendError::Other(e.to_string()));
                        }
                        in_flight.abort_all();
                        break;
                    }
                }
            }
        }

        let _ = raw.close(handle).await;
        let _ = raw.close_session();

        if let Some(err) = first_err {
            return Err(err);
        }
        Ok(total_written)
    }

    pub async fn download_pipelined(
        &self,
        remote_path: &VfsPath,
        local_path: &Path,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<u64, BackendError> {
        self.download_pipelined_from_offset(remote_path, local_path, 0, progress, cancel)
            .await
    }

    pub async fn download_pipelined_from_offset(
        &self,
        remote_path: &VfsPath,
        local_path: &Path,
        resume_offset: u64,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<u64, BackendError> {
        const PIPELINE_DEPTH: usize = 32;

        let (raw, max_read, _max_write) = self.open_raw_sftp().await?;
        let chunk_size = max_read.clamp(16 * 1024, 255 * 1024) as u64;

        let handle = raw
            .open(remote_path.as_str(), OpenFlags::READ, FileAttributes::empty())
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?
            .handle;

        let total_size = raw
            .fstat(handle.clone())
            .await
            .ok()
            .and_then(|a| a.attrs.size);

        let start_offset = match total_size {
            Some(sz) => resume_offset.min(sz),
            None => 0,
        };
        let mut local_file = if start_offset > 0 {
            let mut f = tokio::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .open(local_path)
                .await?;
            f.seek(SeekFrom::Start(start_offset)).await?;
            progress.store(start_offset, Ordering::Relaxed);
            f
        } else {
            tokio::fs::File::create(local_path).await?
        };
        let mut total_downloaded = start_offset;
        let mut first_err: Option<BackendError> = None;

        if let Some(file_size) = total_size {
            if file_size > start_offset {

                let mut pending: Vec<(u64, u32)> = Vec::new();
                let mut off = start_offset;
                while off < file_size {
                    let len = (file_size - off).min(chunk_size) as u32;
                    pending.push((off, len));
                    off += len as u64;
                }
                pending.reverse();

                let mut in_flight: JoinSet<Result<(u64, u32, Vec<u8>, bool), BackendError>> =
                    JoinSet::new();
                let mut reorder: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
                let mut next_write_offset = start_offset;

                while !pending.is_empty() || !in_flight.is_empty() {
                    if cancel.load(Ordering::Relaxed) {
                        in_flight.abort_all();
                        let _ = raw.close(handle).await;
                        let _ = raw.close_session();
                        return Err(BackendError::Other("cancelled".into()));
                    }

                    while in_flight.len() < PIPELINE_DEPTH {
                        let Some((req_off, req_len)) = pending.pop() else {
                            break;
                        };
                        let raw_c = raw.clone();
                        let handle_c = handle.clone();
                        in_flight.spawn(async move {
                            match raw_c.read(handle_c, req_off, req_len).await {
                                Ok(data) => Ok((req_off, req_len, data.data, false)),
                                Err(russh_sftp::client::error::Error::Status(s))
                                    if s.status_code == StatusCode::Eof =>
                                {
                                    Ok((req_off, req_len, Vec::new(), true))
                                }
                                Err(e) => Err(BackendError::Other(e.to_string())),
                            }
                        });
                    }

                    if let Some(joined) = in_flight.join_next().await {
                        match joined {
                            Ok(Ok((req_off, req_len, data, is_eof))) => {
                                if is_eof || data.is_empty() {
                                    continue;
                                }
                                let got = data.len() as u64;
                                total_downloaded += got;
                                progress.fetch_add(got, Ordering::Relaxed);

                                if got < req_len as u64 && !is_eof {
                                    pending.push((req_off + got, (req_len as u64 - got) as u32));
                                }

                                reorder.insert(req_off, data);
                                while let Some(buf) = reorder.remove(&next_write_offset) {
                                    next_write_offset += buf.len() as u64;
                                    if let Err(e) = local_file.write_all(&buf).await {
                                        first_err = Some(BackendError::Io(e));
                                        pending.clear();
                                        in_flight.abort_all();
                                        break;
                                    }
                                }
                            }
                            Ok(Err(e)) => {
                                first_err = Some(e);
                                pending.clear();
                                in_flight.abort_all();
                                break;
                            }
                            Err(e) => {
                                first_err = Some(BackendError::Other(e.to_string()));
                                pending.clear();
                                in_flight.abort_all();
                                break;
                            }
                        }
                    }
                }

                for (_, buf) in reorder {
                    if let Err(e) = local_file.write_all(&buf).await {
                        if first_err.is_none() {
                            first_err = Some(BackendError::Io(e));
                        }
                        break;
                    }
                }
            }
        } else {

            let mut off = 0u64;
            loop {
                if cancel.load(Ordering::Relaxed) {
                    let _ = raw.close(handle).await;
                    let _ = raw.close_session();
                    return Err(BackendError::Other("cancelled".into()));
                }
                match raw.read(handle.clone(), off, chunk_size as u32).await {
                    Ok(data) if data.data.is_empty() => break,
                    Ok(data) => {
                        let got = data.data.len() as u64;
                        local_file.write_all(&data.data).await?;
                        off += got;
                        total_downloaded += got;
                        progress.fetch_add(got, Ordering::Relaxed);
                    }
                    Err(russh_sftp::client::error::Error::Status(s))
                        if s.status_code == StatusCode::Eof =>
                    {
                        break;
                    }
                    Err(e) => {
                        first_err = Some(BackendError::Other(e.to_string()));
                        break;
                    }
                }
            }
        }

        let _ = local_file.flush().await;
        let _ = raw.close(handle).await;
        let _ = raw.close_session();

        if let Some(err) = first_err {
            return Err(err);
        }
        Ok(total_downloaded)
    }

    pub async fn close(&self) -> Result<(), BackendError> {
        self.session
            .disconnect(Disconnect::ByApplication, "closed by LucidFS", "en")
            .await
            .map_err(|e| BackendError::Connection(e.to_string()))
    }
}

fn sftp_entry_to_vfs(name: String, full_path: VfsPath, attrs: &FileAttributes) -> VfsEntry {
    let kind = if attrs.is_symlink() {
        EntryKind::Symlink
    } else if attrs.is_dir() {
        EntryKind::Directory
    } else if attrs.is_regular() {
        EntryKind::File
    } else {
        EntryKind::Other
    };
    let modified = attrs
        .mtime
        .and_then(|secs| DateTime::<Utc>::from_timestamp(secs as i64, 0));

    VfsEntry {
        name,
        path: full_path,
        kind,
        size: attrs.size.unwrap_or(0),
        modified,
        permissions: attrs.permissions,
        inode: None,
        link_target: None,
        owner: attrs.uid.map(|u| u.to_string()),
        group: attrs.gid.map(|g| g.to_string()),
    }
}

#[async_trait]
impl StorageBackend for SftpBackend {
    fn scheme(&self) -> &'static str {
        "sftp"
    }

    fn capabilities(&self) -> BackendCapabilities {
        BackendCapabilities {
            supports_resume: true,
            supports_chmod: true,
            supports_mtime: true,
            supports_remote_hash: true,
            supports_remote_compress: true,
            case_sensitive: true,
        }
    }

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, BackendError> {
        let _permit = self.concurrency.acquire().await.map_err(|e| BackendError::Other(e.to_string()))?;
        let dir = self
            .sftp()?
            .read_dir(path.as_str())
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;

        let mut entries = Vec::new();
        for item in dir {
            let name = item.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let Ok(child_path) = path.join_segment(&name) else {
                tracing::warn!(%name, "skipping unsafe remote filename");
                continue;
            };
            entries.push(sftp_entry_to_vfs(name, child_path, &item.metadata()));
        }
        Ok(entries)
    }

    async fn stat(&self, path: &VfsPath) -> Result<VfsEntry, BackendError> {
        let _permit = self.concurrency.acquire().await.map_err(|e| BackendError::Other(e.to_string()))?;
        let attrs = self
            .sftp()?
            .symlink_metadata(path.as_str())
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;
        let name = path
            .file_name()
            .unwrap_or(path.as_str())
            .to_string();
        Ok(sftp_entry_to_vfs(name, path.clone(), &attrs))
    }

    async fn mkdir(&self, path: &VfsPath) -> Result<(), BackendError> {
        self.sftp()?
            .create_dir(path.as_str())
            .await
            .map_err(|e| BackendError::Other(e.to_string()))
    }

    async fn remove(&self, path: &VfsPath, _recursive: bool) -> Result<(), BackendError> {
        let meta = self.stat(path).await?;
        if meta.kind == EntryKind::Directory {
            self.sftp()?
                .remove_dir(path.as_str())
                .await
                .map_err(|e| BackendError::Other(e.to_string()))
        } else {
            self.sftp()?
                .remove_file(path.as_str())
                .await
                .map_err(|e| BackendError::Other(e.to_string()))
        }
    }

    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), BackendError> {
        self.sftp()?
            .rename(from.as_str(), to.as_str())
            .await
            .map_err(|e| BackendError::Other(e.to_string()))
    }

    async fn set_metadata(
        &self,
        path: &VfsPath,
        meta: &MetadataUpdate,
    ) -> Result<(), BackendError> {
        let mut attrs = FileAttributes::empty();
        attrs.permissions = meta.permissions;
        attrs.mtime = meta.modified.map(|dt| dt.timestamp() as u32);
        self.sftp()?
            .set_metadata(path.as_str(), attrs)
            .await
            .map_err(|e| BackendError::Other(e.to_string()))
    }

    async fn open_read(
        &self,
        path: &VfsPath,
        offset: u64,
    ) -> Result<Box<dyn AsyncRead + Unpin + Send>, BackendError> {
        let mut file = self
            .sftp()?
            .open_with_flags(path.as_str(), OpenFlags::READ)
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| BackendError::Other(e.to_string()))?;
        }
        Ok(Box::new(file))
    }

    async fn open_write(
        &self,
        path: &VfsPath,
        offset: u64,
        opts: WriteOptions,
    ) -> Result<Box<dyn AsyncWrite + Unpin + Send>, BackendError> {
        let mut flags = OpenFlags::WRITE;
        if opts.create {
            flags |= OpenFlags::CREATE;
        }
        if opts.truncate && offset == 0 {
            flags |= OpenFlags::TRUNCATE;
        }
        let mut file = self
            .sftp()?
            .open_with_flags(path.as_str(), flags)
            .await
            .map_err(|e| BackendError::Other(e.to_string()))?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| BackendError::Other(e.to_string()))?;
        }
        Ok(Box::new(file))
    }

    async fn compute_hash(
        &self,
        path: &VfsPath,
        algo: HashAlgo,
    ) -> Result<Option<String>, BackendError> {
        let cmd = build_hash_command(path.as_str(), algo == HashAlgo::Blake3);
        let mut channel = self.exec_stream(&cmd).await?;
        let mut output = Vec::new();
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::Data { ref data } => output.extend_from_slice(data),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        let text = String::from_utf8_lossy(&output);
        let digest = text.split_whitespace().next().map(|s| s.to_string());
        Ok(digest)
    }
}

#[allow(dead_code)]
fn _channel_id_type(_: ChannelId) {}
#[allow(dead_code)]
async fn _drain(mut r: impl AsyncRead + Unpin) {
    let mut b = [0u8; 64];
    let _ = r.read(&mut b).await;
}
