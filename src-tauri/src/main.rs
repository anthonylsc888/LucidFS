#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod win_icons;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use std::time::Instant;

use chrono::Utc;
use lucidfs_core::{
    check_windows_compatibility, detect_case_collisions, CollisionGroup, EntryKind, HashAlgo,
    StorageBackend, VfsEntry, VfsPath, WindowsIssue,
};
use lucidfs_engine::{
    build_dir_sync_plan, stream_copy_with_resume, BackoffPolicy, MetricSample, MetricsCollector,
    SyncMode, SyncPlan, DEFAULT_CHUNK_SIZE,
};
use lucidfs_cloud::{S3Backend, WebDavBackend};
use lucidfs_ftp::FtpBackend;
use lucidfs_local::LocalBackend;
use lucidfs_sftp::{KnownHostsStore, RemoteCompression, SftpBackend};
use lucidfs_vault::{Protocol, ServerProfile, Vault};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

fn default_true() -> bool {
    true
}
fn default_term_font_size() -> u32 {
    13
}
fn default_term_cursor() -> String {
    "bar".into()
}
fn default_term_scrollback() -> u32 {
    5000
}
const DEFAULT_UPDATE_FEED_URL: &str =
    "https://api.github.com/repos/anthonylsc888/LucidFS/releases/latest";
fn default_update_feed_url() -> String {
    DEFAULT_UPDATE_FEED_URL.into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AppSettings {
    pool_size: usize,
    chunk_size_kib: usize,
    max_retries: u32,
    use_master_password: bool,
    strict_known_hosts: bool,
    auto_zstd: bool,
    wipe_temp: bool,
    #[serde(default)]
    show_local_pane: bool,
    #[serde(default)]
    bandwidth_limit_kbps: u64,
    #[serde(default = "default_true")]
    persist_transfer_queue: bool,
    #[serde(default = "default_true")]
    notify_on_transfer_done: bool,
    #[serde(default)]
    minimize_to_tray: bool,
    #[serde(default = "default_true")]
    auto_upload_external_edit: bool,
    #[serde(default = "default_true")]
    restore_tabs_on_start: bool,
    #[serde(default)]
    lock_timeout_minutes: u32,
    #[serde(default = "default_term_font_size")]
    terminal_font_size: u32,
    #[serde(default = "default_term_cursor")]
    terminal_cursor_style: String,
    #[serde(default = "default_term_scrollback")]
    terminal_scrollback: u32,
    #[serde(default = "default_true")]
    auto_check_updates: bool,
    #[serde(default = "default_update_feed_url")]
    update_feed_url: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            pool_size: 2,
            chunk_size_kib: 256,
            max_retries: 5,
            use_master_password: false,
            strict_known_hosts: true,
            auto_zstd: true,
            wipe_temp: true,
            show_local_pane: false,
            bandwidth_limit_kbps: 0,
            persist_transfer_queue: true,
            notify_on_transfer_done: true,
            minimize_to_tray: false,
            auto_upload_external_edit: true,
            restore_tabs_on_start: true,
            lock_timeout_minutes: 0,
            terminal_font_size: 13,
            terminal_cursor_style: "bar".into(),
            terminal_scrollback: 5000,
            auto_check_updates: true,
            update_feed_url: default_update_feed_url(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct TransferProgressEvent {
    id: Uuid,
    direction: String,
    name: String,
    remote_path: String,
    local_path: String,
    transferred: u64,
    total: u64,
    bytes_per_sec: f64,
    status: String,
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    files_done: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    files_total: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
struct TargetStatInfo {
    exists: bool,
    size: u64,
    modified_ms: Option<i64>,
}

enum RemoteBackend {
    Sftp(Arc<SftpBackend>),
    Ftp(Arc<FtpBackend>),
    S3(Arc<S3Backend>),
    WebDav(Arc<WebDavBackend>),
}

impl RemoteBackend {
    fn as_sftp(&self) -> Option<&SftpBackend> {
        match self {
            RemoteBackend::Sftp(s) => Some(s.as_ref()),
            _ => None,
        }
    }

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.list_dir(path).await,
            RemoteBackend::Ftp(f) => f.list_dir(path).await,
            RemoteBackend::S3(s) => s.list_dir(path).await,
            RemoteBackend::WebDav(w) => w.list_dir(path).await,
        }
    }

    async fn stat(&self, path: &VfsPath) -> Result<VfsEntry, lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.stat(path).await,
            RemoteBackend::Ftp(f) => f.stat(path).await,
            RemoteBackend::S3(s) => s.stat(path).await,
            RemoteBackend::WebDav(w) => w.stat(path).await,
        }
    }

    async fn mkdir(&self, path: &VfsPath) -> Result<(), lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.mkdir(path).await,
            RemoteBackend::Ftp(f) => f.mkdir(path).await,
            RemoteBackend::S3(s) => s.mkdir(path).await,
            RemoteBackend::WebDav(w) => w.mkdir(path).await,
        }
    }

    async fn remove(&self, path: &VfsPath, recursive: bool) -> Result<(), lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.remove(path, recursive).await,
            RemoteBackend::Ftp(f) => f.remove(path, recursive).await,
            RemoteBackend::S3(s) => s.remove(path, recursive).await,
            RemoteBackend::WebDav(w) => w.remove(path, recursive).await,
        }
    }

    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.rename(from, to).await,
            RemoteBackend::Ftp(f) => f.rename(from, to).await,
            RemoteBackend::S3(s) => s.rename(from, to).await,
            RemoteBackend::WebDav(w) => w.rename(from, to).await,
        }
    }

    async fn set_metadata(
        &self,
        path: &VfsPath,
        meta: &lucidfs_core::MetadataUpdate,
    ) -> Result<(), lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.set_metadata(path, meta).await,
            RemoteBackend::Ftp(f) => f.set_metadata(path, meta).await,
            RemoteBackend::S3(s) => s.set_metadata(path, meta).await,
            RemoteBackend::WebDav(w) => w.set_metadata(path, meta).await,
        }
    }

    async fn upload_pipelined(
        &self,
        local_path: &std::path::Path,
        remote_path: &VfsPath,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<u64, lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.upload_pipelined(local_path, remote_path, progress, cancel).await,
            RemoteBackend::Ftp(f) => f.upload_streaming(local_path, remote_path, progress, cancel).await,
            RemoteBackend::S3(s) => s.upload_streaming(local_path, remote_path, progress, cancel, 0).await,
            RemoteBackend::WebDav(w) => w.upload_streaming(local_path, remote_path, progress, cancel, 0).await,
        }
    }

    async fn upload_pipelined_from_offset(
        &self,
        local_path: &std::path::Path,
        remote_path: &VfsPath,
        offset: u64,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
        bandwidth_limit_kbps: u64,
    ) -> Result<u64, lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => {
                s.upload_pipelined_from_offset(local_path, remote_path, offset, progress, cancel)
                    .await
            }
            RemoteBackend::Ftp(f) => f.upload_streaming(local_path, remote_path, progress, cancel).await,
            RemoteBackend::S3(s) => s.upload_streaming(local_path, remote_path, progress, cancel, bandwidth_limit_kbps).await,
            RemoteBackend::WebDav(w) => w.upload_streaming(local_path, remote_path, progress, cancel, bandwidth_limit_kbps).await,
        }
    }

    async fn download_pipelined(
        &self,
        remote_path: &VfsPath,
        local_path: &std::path::Path,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<u64, lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.download_pipelined(remote_path, local_path, progress, cancel).await,
            RemoteBackend::Ftp(f) => f.download_streaming(remote_path, local_path, progress, cancel).await,
            RemoteBackend::S3(s) => s.download_streaming(remote_path, local_path, progress, cancel, 0).await,
            RemoteBackend::WebDav(w) => w.download_streaming(remote_path, local_path, progress, cancel, 0).await,
        }
    }

    async fn download_pipelined_from_offset(
        &self,
        remote_path: &VfsPath,
        local_path: &std::path::Path,
        offset: u64,
        progress: Arc<AtomicU64>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
        bandwidth_limit_kbps: u64,
    ) -> Result<u64, lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => {
                s.download_pipelined_from_offset(remote_path, local_path, offset, progress, cancel)
                    .await
            }
            RemoteBackend::Ftp(f) => f.download_streaming(remote_path, local_path, progress, cancel).await,
            RemoteBackend::S3(s) => s.download_streaming(remote_path, local_path, progress, cancel, bandwidth_limit_kbps).await,
            RemoteBackend::WebDav(w) => w.download_streaming(remote_path, local_path, progress, cancel, bandwidth_limit_kbps).await,
        }
    }

    async fn close(&self) -> Result<(), lucidfs_core::BackendError> {
        match self {
            RemoteBackend::Sftp(s) => s.close().await,
            RemoteBackend::Ftp(f) => f.close().await,
            RemoteBackend::S3(s) => s.close().await,
            RemoteBackend::WebDav(w) => w.close().await,
        }
    }
}

enum PtyCmd {
    Data(Vec<u8>),
    Resize(u32, u32),
    Close,
}

#[derive(Debug, Clone, Serialize)]
struct PtyOutputEvent {
    pty_id: Uuid,
    data_b64: String,
}

#[derive(Debug, Clone, Serialize)]
struct PtyExitEvent {
    pty_id: Uuid,
    exit_code: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
struct ForwardInfo {
    id: Uuid,
    session_id: Uuid,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
}

struct ActiveForward {
    info: ForwardInfo,
    cancel: CancellationToken,
}

struct AppState {
    data_dir: PathBuf,
    vault: Mutex<Vault>,
    known_hosts: Arc<Mutex<KnownHostsStore>>,
    sftp_sessions: Mutex<HashMap<Uuid, Arc<RemoteBackend>>>,
    pty_handles: Arc<Mutex<HashMap<Uuid, tokio::sync::mpsc::Sender<PtyCmd>>>>,
    pty_backlogs: Arc<Mutex<HashMap<Uuid, Vec<u8>>>>,
    forwards: Arc<Mutex<HashMap<Uuid, ActiveForward>>>,
    dir_cache: Arc<Mutex<HashMap<(Uuid, String), Vec<VfsEntry>>>>,
    transfer_cancels: Arc<Mutex<HashMap<Uuid, CancellationToken>>>,
    metrics: Arc<MetricsCollector>,
    settings: Mutex<AppSettings>,
}

#[derive(Debug, Serialize)]
struct DirPageResponse {
    total: usize,
    entries: Vec<VfsEntry>,
    windows_issues: Vec<WindowsIssue>,
    case_collisions: Vec<CollisionGroup>,
}

#[derive(Debug, Serialize)]
struct TransferResult {
    bytes: u64,
    elapsed_ms: u64,
    bytes_per_sec: f64,
}

fn app_data_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("portable.ini").exists() {
                return dir.join("data");
            }
        }
    }
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("LucidFS"))
}

fn load_settings_from_disk(dir: &PathBuf) -> AppSettings {
    let path = dir.join("settings.json");
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings_to_disk(dir: &PathBuf, settings: &AppSettings) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join("settings.json");
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

#[cfg(windows)]
extern "system" {
    fn MessageBeep(utype: u32) -> i32;
}

#[tauri::command]
fn play_windows_beep() {
    #[cfg(windows)]
    unsafe {

        let _ = MessageBeep(0);
    }
}

#[tauri::command]
fn get_shell_icons(keys: Vec<String>) -> HashMap<String, String> {
    win_icons::get_shell_icons(keys)
}

#[tauri::command]
fn get_default_app_for_file(file_name: String) -> Option<String> {
    let dot = file_name.rfind('.')?;
    if dot == 0 || dot == file_name.len() - 1 {
        return None;
    }
    let ext = &file_name[dot..];
    win_icons::get_default_app_name(ext)
}

#[tauri::command]
async fn read_remote_text(
    state: State<'_, AppState>,
    session_id: Uuid,
    remote_path: String,
) -> Result<String, String> {
    use tokio::io::AsyncReadExt;
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    let max_bytes: usize = 5 * 1024 * 1024;
    let bytes = match session.as_ref() {
        RemoteBackend::Sftp(s) => {
            let mut reader = s
                .open_read(&VfsPath::new(remote_path), 0)
                .await
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = reader.read(&mut buf).await.map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                if out.len() + n > max_bytes {
                    return Err("Fichier trop volumineux pour l'éditeur intégré (> 5 Mo)".into());
                }
                out.extend_from_slice(&buf[..n]);
            }
            out
        }
        RemoteBackend::Ftp(f) => {
            let out = f
                .read_all_bytes(&VfsPath::new(remote_path))
                .await
                .map_err(|e| e.to_string())?;
            if out.len() > max_bytes {
                return Err("Fichier trop volumineux pour l'éditeur intégré (> 5 Mo)".into());
            }
            out
        }
        RemoteBackend::S3(s) => {
            let out = s
                .read_all_bytes(&VfsPath::new(remote_path))
                .await
                .map_err(|e| e.to_string())?;
            if out.len() > max_bytes {
                return Err("Fichier trop volumineux pour l'éditeur intégré (> 5 Mo)".into());
            }
            out
        }
        RemoteBackend::WebDav(w) => {
            let out = w
                .read_all_bytes(&VfsPath::new(remote_path))
                .await
                .map_err(|e| e.to_string())?;
            if out.len() > max_bytes {
                return Err("Fichier trop volumineux pour l'éditeur intégré (> 5 Mo)".into());
            }
            out
        }
    };
    String::from_utf8(bytes).map_err(|_| "Fichier binaire non éditable en texte UTF-8".into())
}

#[tauri::command]
async fn write_remote_text(
    state: State<'_, AppState>,
    session_id: Uuid,
    remote_path: String,
    content: String,
) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    match session.as_ref() {
        RemoteBackend::Sftp(s) => {
            let mut writer = s
                .open_write(
                    &VfsPath::new(remote_path),
                    0,
                    lucidfs_core::WriteOptions {
                        create: true,
                        truncate: true,
                        mode: None,
                    },
                )
                .await
                .map_err(|e| e.to_string())?;
            writer
                .write_all(content.as_bytes())
                .await
                .map_err(|e| e.to_string())?;
            writer.flush().await.map_err(|e| e.to_string())?;
        }
        RemoteBackend::Ftp(f) => {
            f.write_all_bytes(&VfsPath::new(remote_path), content.into_bytes())
                .await
                .map_err(|e| e.to_string())?;
        }
        RemoteBackend::S3(s) => {
            s.write_all_bytes(&VfsPath::new(remote_path), content.into_bytes())
                .await
                .map_err(|e| e.to_string())?;
        }
        RemoteBackend::WebDav(w) => {
            w.write_all_bytes(&VfsPath::new(remote_path), content.into_bytes())
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    state
        .dir_cache
        .lock()
        .await
        .retain(|(sid, _), _| *sid != session_id);
    Ok(())
}

#[tauri::command]
async fn open_editor_window(
    app: tauri::AppHandle,
    session_id: String,
    remote_path: String,
    file_name: String,
) -> Result<(), String> {
    let label = format!("editor-{}", Uuid::new_v4().simple());
    let encoded_path = urlencoding_encode(&remote_path);
    let encoded_name = urlencoding_encode(&file_name);
    let url = format!(
        "editor.html?sessionId={session_id}&path={encoded_path}&name={encoded_name}"
    );
    let title = format!("{file_name} — LucidFS");

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let app_clone = app.clone();
    app.run_on_main_thread(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let builder = tauri::WebviewWindowBuilder::new(
                &app_clone,
                label,
                tauri::WebviewUrl::App(url.into()),
            )
            .title(title)
            .inner_size(1040.0, 700.0)
            .min_inner_size(640.0, 420.0)
            .decorations(false)
            .center()
            .additional_browser_args(
                "--disable-features=TranslateUI --disable-pinch --overscroll-history-navigation=0",
            );

            let builder = match app_clone.default_window_icon() {
                Some(icon) => builder.icon(icon.clone()).map_err(|e| e.to_string())?,
                None => builder,
            };
            builder.build().map(|_| ()).map_err(|e| e.to_string())
        }));

        let final_res = match result {
            Ok(inner) => inner,
            Err(_) => Err("Erreur interne lors de la création de la fenêtre éditeur".into()),
        };
        let _ = tx.send(final_res);
    })
    .map_err(|e| format!("Impossible d'ouvrir l'éditeur : {e}"))?;

    rx.await
        .map_err(|_| "La fenêtre éditeur n'a pas pu être initialisée".to_string())?
}

fn urlencoding_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[tauri::command]
async fn open_remote_with_dialog(
    state: State<'_, AppState>,
    session_id: Uuid,
    remote_path: String,
    file_name: String,
) -> Result<String, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;

    let edit_dir = state
        .data_dir
        .join("edit_sessions")
        .join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&edit_dir).map_err(|e| e.to_string())?;
    let local_file = edit_dir.join(&file_name);
    let local_str = local_file.to_string_lossy().to_string();

    let progress = Arc::new(AtomicU64::new(0));
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    session
        .download_pipelined(&VfsPath::new(remote_path), &local_file, progress, cancel)
        .await
        .map_err(|e| e.to_string())?;

    #[cfg(windows)]
    {
        let _ = std::process::Command::new("rundll32.exe")
            .args(["shell32.dll,OpenAs_RunDLL", &local_str])
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&local_str).spawn();
    }

    Ok(local_str)
}

#[tauri::command]
fn get_downloads_dir() -> String {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let dl = PathBuf::from(&profile).join("Downloads");
        if dl.exists() {
            return dl.to_string_lossy().to_string();
        }
        return profile;
    }
    get_default_local_dir()
}

#[tauri::command]
async fn fs_duplicate(
    state: State<'_, AppState>,
    session_id: Uuid,
    from: String,
    to: String,
    is_dir: bool,
) -> Result<(), String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;

    let sftp = session
        .as_sftp()
        .ok_or_else(|| "La duplication côté serveur n'est disponible qu'en SFTP".to_string())?;

    if is_dir {
        let cmd = format!(
            "cp -rp -- {} {}",
            lucidfs_core::sh_escape(&from),
            lucidfs_core::sh_escape(&to)
        );
        let mut channel = sftp.exec_stream(&cmd).await.map_err(|e| e.to_string())?;
        let mut exit_code: Option<u32> = None;
        while let Some(msg) = channel.wait().await {
            match msg {
                russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                _ => {}
            }
        }
        if let Some(code) = exit_code {
            if code != 0 {
                return Err(format!("cp -rp exited with status {code}"));
            }
        }
    } else {

        let mut server_copied = false;
        let cmd = format!(
            "cp -p -- {} {}",
            lucidfs_core::sh_escape(&from),
            lucidfs_core::sh_escape(&to)
        );
        if let Ok(mut channel) = sftp.exec_stream(&cmd).await {
            let mut exit_code: Option<u32> = None;
            while let Some(msg) = channel.wait().await {
                match msg {
                    russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                    _ => {}
                }
            }
            if exit_code == Some(0) {
                server_copied = true;
            }
        }
        if !server_copied {
            let progress = Arc::new(AtomicU64::new(0));
            let cancel = CancellationToken::new();
            stream_copy_with_resume(
                sftp,
                &VfsPath::new(from),
                sftp,
                &VfsPath::new(to),
                0,
                DEFAULT_CHUNK_SIZE,
                &BackoffPolicy::default(),
                progress,
                cancel,
            )
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    state
        .dir_cache
        .lock()
        .await
        .retain(|(sid, _), _| *sid != session_id);
    Ok(())
}

#[tauri::command]
async fn open_remote_edit(
    state: State<'_, AppState>,
    session_id: Uuid,
    remote_path: String,
    file_name: String,
) -> Result<String, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;

    let edit_dir = state.data_dir.join("edit_sessions").join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&edit_dir).map_err(|e| e.to_string())?;
    let local_file = edit_dir.join(&file_name);
    let local_str = local_file.to_string_lossy().to_string();

    let progress = Arc::new(AtomicU64::new(0));
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    session
        .download_pipelined(&VfsPath::new(remote_path), &local_file, progress, cancel)
        .await
        .map_err(|e| e.to_string())?;

    #[cfg(windows)]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &local_str])
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&local_str).spawn();
    }

    Ok(local_str)
}

#[tauri::command]
fn start_os_drag(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }
    let items: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let image = drag::Image::Raw(Vec::new());
    drag::start_drag(
        &window,
        drag::DragItem::Files(items),
        image,
        |_result, _cursor_pos| {},
        drag::Options::default(),
    )
    .map_err(|e| format!("{e:?}"))
}

#[tauri::command]
async fn prepare_remote_drag(
    state: State<'_, AppState>,
    session_id: Uuid,
    remote_path: String,
    file_name: String,
    is_dir: Option<bool>,
) -> Result<String, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;
    let drag_dir = state.data_dir.join("drag_cache").join(Uuid::new_v4().to_string());
    std::fs::create_dir_all(&drag_dir).map_err(|e| e.to_string())?;
    let local_root = drag_dir.join(&file_name);
    let local_str = local_root.to_string_lossy().to_string();

    if is_dir.unwrap_or(false) {
        std::fs::create_dir_all(&local_root).map_err(|e| e.to_string())?;

        let mut queue: std::collections::VecDeque<(String, PathBuf)> =
            std::collections::VecDeque::new();
        let mut files: Vec<(String, PathBuf)> = Vec::new();
        queue.push_back((remote_path, local_root));

        while let Some((r_dir, l_dir)) = queue.pop_front() {
            let entries = session
                .list_dir(&VfsPath::new(&r_dir))
                .await
                .map_err(|e| e.to_string())?;
            for entry in entries {
                let l_child = l_dir.join(&entry.name);
                if entry.kind == EntryKind::Directory {
                    std::fs::create_dir_all(&l_child).map_err(|e| e.to_string())?;
                    queue.push_back((entry.path.as_str().to_string(), l_child));
                } else if entry.kind == EntryKind::File {
                    files.push((entry.path.as_str().to_string(), l_child));
                }
            }
        }

        let sem = Arc::new(tokio::sync::Semaphore::new(4));
        let mut handles = tokio::task::JoinSet::new();
        for (r_file, l_file) in files {
            let sem_c = sem.clone();
            let sess_c = session.clone();
            handles.spawn(async move {
                let _permit = sem_c
                    .acquire_owned()
                    .await
                    .map_err(|e| e.to_string())?;
                let progress = Arc::new(AtomicU64::new(0));
                let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
                sess_c
                    .download_pipelined(&VfsPath::new(r_file), &l_file, progress, cancel)
                    .await
                    .map_err(|e| e.to_string())
            });
        }
        while let Some(res) = handles.join_next().await {
            res.map_err(|e| e.to_string())??;
        }
    } else {
        let progress = Arc::new(AtomicU64::new(0));
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        session
            .download_pipelined(&VfsPath::new(remote_path), &local_root, progress, cancel)
            .await
            .map_err(|e| e.to_string())?;
    }

    Ok(local_str)
}

#[tauri::command]
fn get_default_local_dir() -> String {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let docs = PathBuf::from(&profile).join("Documents");
        if docs.exists() {
            return docs.to_string_lossy().to_string();
        }
        return profile;
    }
    if let Ok(home) = std::env::var("HOME") {
        return home;
    }
    LocalBackend::list_roots()
        .first()
        .map(|p| p.0.clone())
        .unwrap_or_else(|| "C:\\".to_string())
}

#[tauri::command]
fn list_local_roots() -> Vec<String> {
    LocalBackend::list_roots()
        .into_iter()
        .map(|p| p.0)
        .collect()
}

fn sort_and_paginate(
    mut entries: Vec<VfsEntry>,
    offset: usize,
    limit: usize,
    filter: Option<String>,
) -> DirPageResponse {
    if let Some(q) = filter {
        let q = q.trim().to_ascii_lowercase();
        if !q.is_empty() {
            entries.retain(|e| e.name.to_ascii_lowercase().contains(&q));
        }
    }

    entries.sort_by(|a, b| {
        let ad = a.kind == EntryKind::Directory;
        let bd = b.kind == EntryKind::Directory;
        bd.cmp(&ad)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    let windows_issues: Vec<WindowsIssue> = entries
        .iter()
        .filter_map(|e| check_windows_compatibility(&e.name))
        .collect();
    let case_collisions = detect_case_collisions(&entries);

    let total = entries.len();
    let page = entries.into_iter().skip(offset).take(limit).collect();
    DirPageResponse {
        total,
        entries: page,
        windows_issues,
        case_collisions,
    }
}

#[tauri::command]
async fn list_local_dir_page(
    path: String,
    offset: usize,
    limit: usize,
    filter: Option<String>,
) -> Result<DirPageResponse, String> {
    let backend = LocalBackend::new();
    let entries = backend
        .list_dir(&VfsPath::new(path))
        .await
        .map_err(|e| e.to_string())?;
    Ok(sort_and_paginate(entries, offset, limit, filter))
}

fn fallback_raw_key(data_dir: &PathBuf) -> Result<[u8; 32], String> {
    let key_path = data_dir.join(".vault.key");
    if let Ok(bytes) = std::fs::read(&key_path) {
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }
    }
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut seed = Vec::new();
    seed.extend_from_slice(&nanos.to_le_bytes());
    seed.extend_from_slice(Uuid::new_v4().as_bytes());
    seed.extend_from_slice(Uuid::new_v4().as_bytes());
    let mut key = [0u8; 32];
    for (i, b) in key.iter_mut().enumerate() {
        *b = seed[i % seed.len()];
    }
    let _ = std::fs::create_dir_all(data_dir);
    std::fs::write(&key_path, key).map_err(|e| e.to_string())?;
    Ok(key)
}

fn ensure_vault_unlocked(vault: &mut Vault, data_dir: &PathBuf) -> Result<(), String> {
    if vault.is_unlocked() {
        return Ok(());
    }
    if vault.unlock_with_keyring().is_ok() {
        return Ok(());
    }
    let raw = fallback_raw_key(data_dir)?;
    vault.unlock_with_raw_key(raw).map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_unlock_keyring(state: State<'_, AppState>) -> Result<Vec<ServerProfile>, String> {
    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_unlock_password(
    state: State<'_, AppState>,
    password: String,
) -> Result<Vec<ServerProfile>, String> {
    let mut vault = state.vault.lock().await;
    vault
        .unlock_with_password(&password)
        .map_err(|e| e.to_string())?;
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn profile_list(state: State<'_, AppState>) -> Result<Vec<ServerProfile>, String> {
    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn profile_save(
    state: State<'_, AppState>,
    profile: ServerProfile,
) -> Result<Vec<ServerProfile>, String> {
    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    vault.upsert_profile(profile).map_err(|e| e.to_string())?;
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn profile_delete(state: State<'_, AppState>, id: Uuid) -> Result<bool, String> {
    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    vault.delete_profile(id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_app_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.settings.lock().await.clone())
}

#[tauri::command]
async fn save_app_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    save_settings_to_disk(&state.data_dir, &settings)?;
    *state.settings.lock().await = settings.clone();
    Ok(settings)
}

#[tauri::command]
async fn trust_host_key(
    state: State<'_, AppState>,
    host: String,
    port: u16,
    algorithm: String,
    raw_key_b64: String,
) -> Result<(), String> {
    use base64::Engine;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(raw_key_b64.trim())
        .map_err(|e| e.to_string())?;
    state
        .known_hosts
        .lock()
        .await
        .trust(&host, port, &algorithm, &raw)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn connect_sftp(state: State<'_, AppState>, profile: ServerProfile) -> Result<Uuid, String> {
    let id = profile.id;
    let backend = match profile.protocol {
        Protocol::Sftp | Protocol::Ssh => {
            let bastion = if let Some(jump_id) = profile.jump_host_id {
                let mut vault = state.vault.lock().await;
                ensure_vault_unlocked(&mut vault, &state.data_dir)?;
                vault
                    .profiles()
                    .ok()
                    .and_then(|list| list.iter().find(|p| p.id == jump_id).cloned())
            } else {
                None
            };
            let sftp = if let Some(ref jump) = bastion {
                SftpBackend::connect_via_bastion(&profile, jump, state.known_hosts.clone())
                    .await
                    .map_err(|e| e.to_string())?
            } else {
                SftpBackend::connect(&profile, state.known_hosts.clone())
                    .await
                    .map_err(|e| e.to_string())?
            };
            RemoteBackend::Sftp(Arc::new(sftp))
        }
        Protocol::Ftp | Protocol::Ftps => RemoteBackend::Ftp(Arc::new(
            FtpBackend::connect(&profile)
                .await
                .map_err(|e| e.to_string())?,
        )),
        Protocol::S3 => RemoteBackend::S3(Arc::new(
            S3Backend::connect(&profile)
                .await
                .map_err(|e| e.to_string())?,
        )),
        Protocol::WebDav => RemoteBackend::WebDav(Arc::new(
            WebDavBackend::connect(&profile)
                .await
                .map_err(|e| e.to_string())?,
        )),
    };
    state
        .sftp_sessions
        .lock()
        .await
        .insert(id, Arc::new(backend));
    Ok(id)
}

#[tauri::command]
async fn disconnect_sftp(state: State<'_, AppState>, session_id: Uuid) -> Result<(), String> {
    if let Some(session) = state.sftp_sessions.lock().await.remove(&session_id) {
        let _ = session.close().await;
    }
    state
        .dir_cache
        .lock()
        .await
        .retain(|(sid, _), _| *sid != session_id);
    Ok(())
}

#[tauri::command]
async fn list_sftp_dir_page(
    state: State<'_, AppState>,
    session_id: Uuid,
    path: String,
    offset: usize,
    limit: usize,
    filter: Option<String>,
    force_refresh: Option<bool>,
) -> Result<DirPageResponse, String> {
    let cache_key = (session_id, path.clone());
    let force = force_refresh.unwrap_or(false);

    if !force {
        if let Some(cached) = state.dir_cache.lock().await.get(&cache_key).cloned() {
            return Ok(sort_and_paginate(cached, offset, limit, filter));
        }
    }

    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;
    let entries = session
        .list_dir(&VfsPath::new(path))
        .await
        .map_err(|e| e.to_string())?;

    state
        .dir_cache
        .lock()
        .await
        .insert(cache_key, entries.clone());
    Ok(sort_and_paginate(entries, offset, limit, filter))
}

#[tauri::command]
async fn fs_create_file(
    state: State<'_, AppState>,
    session_id: Uuid,
    path: String,
) -> Result<(), String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    match session.as_ref() {
        RemoteBackend::Sftp(s) => {
            let mut writer = s
                .open_write(
                    &VfsPath::new(path),
                    0,
                    lucidfs_core::WriteOptions {
                        create: true,
                        truncate: true,
                        mode: None,
                    },
                )
                .await
                .map_err(|e| e.to_string())?;
            use tokio::io::AsyncWriteExt;
            writer.flush().await.map_err(|e| e.to_string())?;
        }
        RemoteBackend::Ftp(f) => {
            f.write_all_bytes(&VfsPath::new(path), Vec::new())
                .await
                .map_err(|e| e.to_string())?;
        }
        RemoteBackend::S3(s) => {
            s.write_all_bytes(&VfsPath::new(path), Vec::new())
                .await
                .map_err(|e| e.to_string())?;
        }
        RemoteBackend::WebDav(w) => {
            w.write_all_bytes(&VfsPath::new(path), Vec::new())
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    state
        .dir_cache
        .lock()
        .await
        .retain(|(sid, _), _| *sid != session_id);
    Ok(())
}

#[tauri::command]
async fn fs_symlink(
    state: State<'_, AppState>,
    session_id: Uuid,
    link_path: String,
    target_path: String,
) -> Result<(), String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    let sftp = session
        .as_sftp()
        .ok_or_else(|| "Les liens symboliques ne sont disponibles qu'en SFTP".to_string())?;
    let cmd = format!(
        "ln -s -- {} {}",
        lucidfs_core::sh_escape(&target_path),
        lucidfs_core::sh_escape(&link_path)
    );
    let mut channel = sftp.exec_stream(&cmd).await.map_err(|e| e.to_string())?;
    let mut exit_code: Option<u32> = None;
    while let Some(msg) = channel.wait().await {
        match msg {
            russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
            russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
            _ => {}
        }
    }
    if let Some(code) = exit_code {
        if code != 0 {
            return Err(format!("ln -s exited with status {code}"));
        }
    }
    state
        .dir_cache
        .lock()
        .await
        .retain(|(sid, _), _| *sid != session_id);
    Ok(())
}

#[tauri::command]
async fn fs_mkdir(
    state: State<'_, AppState>,
    side: String,
    session_id: Option<Uuid>,
    path: String,
) -> Result<(), String> {
    let target = VfsPath::new(path);
    if side == "local" {
        LocalBackend::new()
            .mkdir(&target)
            .await
            .map_err(|e| e.to_string())
    } else {
        let id = session_id.ok_or_else(|| "aucune session SFTP active".to_string())?;
        let session = state
            .sftp_sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "session SFTP introuvable".to_string())?;
        session.mkdir(&target).await.map_err(|e| e.to_string())?;
        state.dir_cache.lock().await.retain(|(sid, _), _| *sid != id);
        Ok(())
    }
}

#[tauri::command]
async fn fs_delete(
    state: State<'_, AppState>,
    side: String,
    session_id: Option<Uuid>,
    path: String,
    recursive: bool,
) -> Result<(), String> {
    let target = VfsPath::new(path);
    if side == "local" {
        LocalBackend::new()
            .remove(&target, recursive)
            .await
            .map_err(|e| e.to_string())
    } else {
        let id = session_id.ok_or_else(|| "aucune session SFTP active".to_string())?;
        let session = state
            .sftp_sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "session SFTP introuvable".to_string())?;
        session
            .remove(&target, recursive)
            .await
            .map_err(|e| e.to_string())?;
        state.dir_cache.lock().await.retain(|(sid, _), _| *sid != id);
        Ok(())
    }
}

#[tauri::command]
async fn fs_chmod(
    state: State<'_, AppState>,
    side: String,
    session_id: Option<Uuid>,
    path: String,
    mode: u32,
) -> Result<(), String> {
    use lucidfs_core::MetadataUpdate;
    let target = VfsPath::new(path);
    let meta = MetadataUpdate {
        permissions: Some(mode),
        modified: None,
    };
    if side == "local" {
        LocalBackend::new()
            .set_metadata(&target, &meta)
            .await
            .map_err(|e| e.to_string())
    } else {
        let id = session_id.ok_or_else(|| "aucune session SFTP active".to_string())?;
        let session = state
            .sftp_sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "session SFTP introuvable".to_string())?;
        session
            .set_metadata(&target, &meta)
            .await
            .map_err(|e| e.to_string())?;
        state.dir_cache.lock().await.retain(|(sid, _), _| *sid != id);
        Ok(())
    }
}

#[tauri::command]
async fn fs_rename(
    state: State<'_, AppState>,
    side: String,
    session_id: Option<Uuid>,
    from: String,
    to: String,
) -> Result<(), String> {
    let src = VfsPath::new(from);
    let dst = VfsPath::new(to);
    if side == "local" {
        LocalBackend::new()
            .rename(&src, &dst)
            .await
            .map_err(|e| e.to_string())
    } else {
        let id = session_id.ok_or_else(|| "aucune session SFTP active".to_string())?;
        let session = state
            .sftp_sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "session SFTP introuvable".to_string())?;
        session.rename(&src, &dst).await.map_err(|e| e.to_string())?;
        state.dir_cache.lock().await.retain(|(sid, _), _| *sid != id);
        Ok(())
    }
}

#[tauri::command]
async fn transfer_file(
    state: State<'_, AppState>,
    direction: String,
    session_id: Uuid,
    local_path: String,
    remote_path: String,
) -> Result<TransferResult, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;

    let lp = std::path::PathBuf::from(&local_path);
    let rp = VfsPath::new(&remote_path);
    let progress = Arc::new(AtomicU64::new(0));
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let started = Instant::now();
    let bytes = if direction == "upload" {
        session
            .upload_pipelined(&lp, &rp, progress, cancel)
            .await
            .map_err(|e| e.to_string())?
    } else {
        session
            .download_pipelined(&rp, &lp, progress, cancel)
            .await
            .map_err(|e| e.to_string())?
    };

    if direction == "upload" {
        state
            .dir_cache
            .lock()
            .await
            .retain(|(sid, _), _| *sid != session_id);
    }

    let elapsed_ms = started.elapsed().as_millis().max(1) as u64;
    let bytes_per_sec = (bytes as f64) / (elapsed_ms as f64 / 1000.0);

    state.metrics.push(MetricSample {
        timestamp: Utc::now(),
        bytes_per_sec,
        files_per_sec: 1000.0 / (elapsed_ms as f64),
        latency_ms: None,
        active_transfers: 0,
    });

    Ok(TransferResult {
        bytes,
        elapsed_ms,
        bytes_per_sec,
    })
}

#[tauri::command]
async fn cancel_transfer(state: State<'_, AppState>, transfer_id: Uuid) -> Result<(), String> {
    if let Some(tok) = state.transfer_cancels.lock().await.remove(&transfer_id) {
        tok.cancel();
    }
    Ok(())
}

#[tauri::command]
async fn enqueue_transfer(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    direction: String,
    session_id: Uuid,
    local_path: String,
    remote_path: String,
    file_name: String,
    total_bytes: u64,
) -> Result<Uuid, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;

    let id = Uuid::new_v4();
    let cancel = CancellationToken::new();
    let cancel_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let cancel_flag_watcher = cancel_flag.clone();
    let cancel_watcher_tok = cancel.clone();
    tokio::spawn(async move {
        cancel_watcher_tok.cancelled().await;
        cancel_flag_watcher.store(true, std::sync::atomic::Ordering::Relaxed);
    });

    let cancels_map = state.transfer_cancels.clone();
    cancels_map.lock().await.insert(id, cancel.clone());
    let dir_cache = state.dir_cache.clone();
    let metrics = state.metrics.clone();

    let resolved_total = if total_bytes > 0 {
        total_bytes
    } else if direction == "upload" {
        std::fs::metadata(&local_path).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };

    let progress = Arc::new(AtomicU64::new(0));
    let progress_for_reporter = progress.clone();
    let cancel_for_reporter = cancel.clone();
    let app_for_reporter = app.clone();
    let dir_clone = direction.clone();
    let name_clone = file_name.clone();
    let rpath_clone = remote_path.clone();
    let lpath_clone = local_path.clone();
    let started = Instant::now();

    let _ = app.emit(
        "transfer-progress",
        TransferProgressEvent {
            id,
            direction: dir_clone.clone(),
            name: name_clone.clone(),
            remote_path: rpath_clone.clone(),
            local_path: lpath_clone.clone(),
            transferred: 0,
            total: resolved_total,
            bytes_per_sec: 0.0,
            status: "running".into(),
            error: None,
            files_done: None,
            files_total: None,
        },
    );

    let reporter = tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(65));
        loop {
            tokio::select! {
                _ = cancel_for_reporter.cancelled() => break,
                _ = tick.tick() => {
                    let bytes = progress_for_reporter.load(std::sync::atomic::Ordering::Relaxed);
                    let secs = started.elapsed().as_secs_f64().max(0.001);
                    let _ = app_for_reporter.emit(
                        "transfer-progress",
                        TransferProgressEvent {
                            id,
                            direction: dir_clone.clone(),
                            name: name_clone.clone(),
                            remote_path: rpath_clone.clone(),
                            local_path: lpath_clone.clone(),
                            transferred: bytes,
                            total: resolved_total,
                            bytes_per_sec: (bytes as f64) / secs,
                            status: "running".into(),
                            error: None,
                            files_done: None,
                            files_total: None,
                        },
                    );
                }
            }
        }
    });

    let (bw_limit, notify_done) = {
        let s = state.settings.lock().await;
        (s.bandwidth_limit_kbps, s.notify_on_transfer_done)
    };
    let dir_work = direction.clone();
    let name_work = file_name.clone();
    let rpath_work = remote_path.clone();
    let lpath_work = local_path.clone();
    tokio::spawn(async move {
        let lp = std::path::PathBuf::from(&lpath_work);
        let rp = VfsPath::new(&rpath_work);

        let mut last_err = None;
        let mut final_bytes = None;
        for attempt in 0..3u32 {
            if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
                last_err = Some(lucidfs_core::BackendError::Other("cancelled".into()));
                break;
            }
            let offset = if attempt == 0 {
                0
            } else {
                progress.load(std::sync::atomic::Ordering::Relaxed)
            };
            let res = if dir_work == "upload" {
                session
                    .upload_pipelined_from_offset(&lp, &rp, offset, progress.clone(), cancel_flag.clone(), bw_limit)
                    .await
            } else {
                session
                    .download_pipelined_from_offset(&rp, &lp, offset, progress.clone(), cancel_flag.clone(), bw_limit)
                    .await
            };
            match res {
                Ok(b) => {
                    final_bytes = Some(b);
                    break;
                }
                Err(e) => {
                    last_err = Some(e);
                    if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) || attempt == 2 {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(400 * (attempt as u64 + 1))).await;
                }
            }
        }
        let result = match final_bytes {
            Some(b) => Ok(b),
            None => Err(last_err.unwrap_or_else(|| lucidfs_core::BackendError::Other("transfer failed".into()))),
        };

        reporter.abort();
        cancels_map.lock().await.remove(&id);

        let secs = started.elapsed().as_secs_f64().max(0.001);
        match result {
            Ok(bytes) => {
                if dir_work == "upload" {
                    dir_cache
                        .lock()
                        .await
                        .retain(|(sid, _), _| *sid != session_id);
                }
                let bps = (bytes as f64) / secs;
                metrics.push(MetricSample {
                    timestamp: Utc::now(),
                    bytes_per_sec: bps,
                    files_per_sec: 1.0 / secs,
                    latency_ms: None,
                    active_transfers: 0,
                });
                let _ = app.emit(
                    "transfer-progress",
                    TransferProgressEvent {
                        id,
                        direction: dir_work.clone(),
                        name: name_work.clone(),
                        remote_path: rpath_work,
                        local_path: lpath_work,
                        transferred: bytes,
                        total: bytes.max(resolved_total),
                        bytes_per_sec: bps,
                        status: "done".into(),
                        error: None,
                        files_done: None,
                        files_total: None,
                    },
                );
                if notify_done && bytes >= 2 * 1024 * 1024 {
                    let action = if dir_work == "upload" { "Envoi terminé" } else { "Téléchargement terminé" };
                    spawn_windows_toast(action, &name_work);
                }
            }
            Err(err) => {
                let status = if cancel.is_cancelled() {
                    "cancelled"
                } else {
                    "error"
                };
                let bytes = progress.load(std::sync::atomic::Ordering::Relaxed);
                let _ = app.emit(
                    "transfer-progress",
                    TransferProgressEvent {
                        id,
                        direction: dir_work,
                        name: name_work,
                        remote_path: rpath_work,
                        local_path: lpath_work,
                        transferred: bytes,
                        total: resolved_total,
                        bytes_per_sec: (bytes as f64) / secs,
                        status: status.into(),
                        error: if status == "cancelled" {
                            None
                        } else {
                            Some(err.to_string())
                        },
                        files_done: None,
                        files_total: None,
                    },
                );
            }
        }
    });

    Ok(id)
}

#[tauri::command]
async fn stat_transfer_target(
    state: State<'_, AppState>,
    side: String,
    session_id: Option<Uuid>,
    path: String,
) -> Result<TargetStatInfo, String> {
    if side == "local" {
        match std::fs::metadata(&path) {
            Ok(meta) => {
                let modified_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64);
                Ok(TargetStatInfo {
                    exists: true,
                    size: meta.len(),
                    modified_ms,
                })
            }
            Err(_) => Ok(TargetStatInfo {
                exists: false,
                size: 0,
                modified_ms: None,
            }),
        }
    } else {
        let id = session_id.ok_or_else(|| "aucune session distante".to_string())?;
        let session = state
            .sftp_sessions
            .lock()
            .await
            .get(&id)
            .cloned()
            .ok_or_else(|| "session distante introuvable".to_string())?;
        match session.stat(&VfsPath::new(path)).await {
            Ok(entry) => Ok(TargetStatInfo {
                exists: true,
                size: entry.size,
                modified_ms: entry.modified.map(|dt| dt.timestamp_millis()),
            }),
            Err(_) => Ok(TargetStatInfo {
                exists: false,
                size: 0,
                modified_ms: None,
            }),
        }
    }
}

#[tauri::command]
async fn enqueue_folder_transfer(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    direction: String,
    session_id: Uuid,
    local_dir: String,
    remote_dir: String,
    folder_name: String,
) -> Result<Uuid, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;

    let id = Uuid::new_v4();
    let cancel = CancellationToken::new();
    let cancel_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let cfw = cancel_flag.clone();
    let cwt = cancel.clone();
    tokio::spawn(async move {
        cwt.cancelled().await;
        cfw.store(true, std::sync::atomic::Ordering::Relaxed);
    });

    let cancels_map = state.transfer_cancels.clone();
    cancels_map.lock().await.insert(id, cancel.clone());
    let dir_cache = state.dir_cache.clone();
    let started = Instant::now();

    let dir_work = direction.clone();
    let name_work = folder_name.clone();
    let rdir_work = remote_dir.clone();
    let ldir_work = local_dir.clone();

    let _ = app.emit(
        "transfer-progress",
        TransferProgressEvent {
            id,
            direction: dir_work.clone(),
            name: name_work.clone(),
            remote_path: rdir_work.clone(),
            local_path: ldir_work.clone(),
            transferred: 0,
            total: 0,
            bytes_per_sec: 0.0,
            status: "running".into(),
            error: None,
            files_done: Some(0),
            files_total: Some(0),
        },
    );

    tokio::spawn(async move {
        let mut files: Vec<(PathBuf, String, u64)> = Vec::new();
        let mut dirs_to_create: Vec<String> = Vec::new();
        let mut total_bytes = 0u64;

        let walk_res: Result<(), String> = if dir_work == "upload" {
            let mut q = std::collections::VecDeque::new();
            q.push_back((PathBuf::from(&ldir_work), rdir_work.clone()));
            dirs_to_create.push(rdir_work.clone());
            let mut err_out = None;
            while let Some((ld, rd)) = q.pop_front() {
                if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
                    err_out = Some("cancelled".to_string());
                    break;
                }
                let Ok(rd_iter) = std::fs::read_dir(&ld) else {
                    continue;
                };
                for entry in rd_iter.flatten() {
                    let path = entry.path();
                    let fname = entry.file_name().to_string_lossy().to_string();
                    let r_child = format!("{}/{}", rd.trim_end_matches('/'), fname);
                    if path.is_dir() {
                        dirs_to_create.push(r_child.clone());
                        q.push_back((path, r_child));
                    } else if path.is_file() {
                        let sz = entry.metadata().map(|m| m.len()).unwrap_or(0);
                        total_bytes += sz;
                        files.push((path, r_child, sz));
                    }
                }
            }
            match err_out {
                Some(e) => Err(e),
                None => Ok(()),
            }
        } else {
            let mut q = std::collections::VecDeque::new();
            q.push_back((rdir_work.clone(), PathBuf::from(&ldir_work)));
            let _ = std::fs::create_dir_all(&ldir_work);
            let mut err_out = None;
            while let Some((rd, ld)) = q.pop_front() {
                if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
                    err_out = Some("cancelled".to_string());
                    break;
                }
                match session.list_dir(&VfsPath::new(&rd)).await {
                    Ok(entries) => {
                        for entry in entries {
                            let l_child = ld.join(&entry.name);
                            if entry.kind == EntryKind::Directory {
                                let _ = std::fs::create_dir_all(&l_child);
                                q.push_back((entry.path.as_str().to_string(), l_child));
                            } else if entry.kind == EntryKind::File {
                                total_bytes += entry.size;
                                files.push((l_child, entry.path.as_str().to_string(), entry.size));
                            }
                        }
                    }
                    Err(e) => {
                        err_out = Some(e.to_string());
                        break;
                    }
                }
            }
            match err_out {
                Some(e) => Err(e),
                None => Ok(()),
            }
        };

        if let Err(err) = walk_res {
            cancels_map.lock().await.remove(&id);
            let status = if cancel.is_cancelled() { "cancelled" } else { "error" };
            let _ = app.emit(
                "transfer-progress",
                TransferProgressEvent {
                    id,
                    direction: dir_work,
                    name: name_work,
                    remote_path: rdir_work,
                    local_path: ldir_work,
                    transferred: 0,
                    total: total_bytes,
                    bytes_per_sec: 0.0,
                    status: status.into(),
                    error: if status == "cancelled" { None } else { Some(err) },
                    files_done: Some(0),
                    files_total: Some(0),
                },
            );
            return;
        }

        if dir_work == "upload" {
            for rd in &dirs_to_create {
                let _ = session.mkdir(&VfsPath::new(rd)).await;
            }
        }

        let files_total = files.len();
        let mut files_done = 0usize;
        let mut bytes_done = 0u64;
        let mut failed: Option<String> = None;

        for (lp, rp, _sz) in files {
            if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
                failed = Some("cancelled".into());
                break;
            }
            let file_progress = Arc::new(AtomicU64::new(0));
            let res = if dir_work == "upload" {
                session
                    .upload_pipelined(&lp, &VfsPath::new(&rp), file_progress.clone(), cancel_flag.clone())
                    .await
            } else {
                session
                    .download_pipelined(&VfsPath::new(&rp), &lp, file_progress.clone(), cancel_flag.clone())
                    .await
            };
            match res {
                Ok(n) => {
                    bytes_done += n;
                    files_done += 1;
                    let secs = started.elapsed().as_secs_f64().max(0.001);
                    let _ = app.emit(
                        "transfer-progress",
                        TransferProgressEvent {
                            id,
                            direction: dir_work.clone(),
                            name: name_work.clone(),
                            remote_path: rdir_work.clone(),
                            local_path: ldir_work.clone(),
                            transferred: bytes_done,
                            total: total_bytes.max(bytes_done),
                            bytes_per_sec: (bytes_done as f64) / secs,
                            status: "running".into(),
                            error: None,
                            files_done: Some(files_done),
                            files_total: Some(files_total),
                        },
                    );
                }
                Err(e) => {
                    failed = Some(e.to_string());
                    break;
                }
            }
        }

        cancels_map.lock().await.remove(&id);
        let secs = started.elapsed().as_secs_f64().max(0.001);
        match failed {
            None => {
                if dir_work == "upload" {
                    dir_cache.lock().await.retain(|(sid, _), _| *sid != session_id);
                }
                let _ = app.emit(
                    "transfer-progress",
                    TransferProgressEvent {
                        id,
                        direction: dir_work,
                        name: name_work,
                        remote_path: rdir_work,
                        local_path: ldir_work,
                        transferred: bytes_done,
                        total: total_bytes.max(bytes_done),
                        bytes_per_sec: (bytes_done as f64) / secs,
                        status: "done".into(),
                        error: None,
                        files_done: Some(files_done),
                        files_total: Some(files_total),
                    },
                );
            }
            Some(err) => {
                let status = if cancel.is_cancelled() { "cancelled" } else { "error" };
                let _ = app.emit(
                    "transfer-progress",
                    TransferProgressEvent {
                        id,
                        direction: dir_work,
                        name: name_work,
                        remote_path: rdir_work,
                        local_path: ldir_work,
                        transferred: bytes_done,
                        total: total_bytes.max(bytes_done),
                        bytes_per_sec: (bytes_done as f64) / secs,
                        status: status.into(),
                        error: if status == "cancelled" { None } else { Some(err) },
                        files_done: Some(files_done),
                        files_total: Some(files_total),
                    },
                );
            }
        }
    });

    Ok(id)
}

#[tauri::command]
async fn fs_dir_size(
    state: State<'_, AppState>,
    session_id: Uuid,
    path: String,
) -> Result<u64, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;

    if let Some(sftp) = session.as_sftp() {
        let escaped = lucidfs_core::sh_escape(&path);
        let cmd = format!("du -sb -- {escaped} 2>/dev/null || du -sk -- {escaped} 2>/dev/null");
        let exec_res = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            let mut ch = sftp.exec_stream(&cmd).await.ok()?;
            let mut out = Vec::new();
            while let Some(msg) = ch.wait().await {
                match msg {
                    russh::ChannelMsg::Data { ref data } => out.extend_from_slice(data),
                    russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
                    _ => {}
                }
            }
            let text = String::from_utf8_lossy(&out);
            let first = text.split_whitespace().next()?.parse::<u64>().ok()?;
            Some(first)
        })
        .await;

        if let Ok(Some(bytes)) = exec_res {
            return Ok(bytes);
        }
    }

    let mut total = 0u64;
    let mut visited = 0usize;
    let mut frontier = vec![path];
    let deadline = Instant::now() + std::time::Duration::from_secs(10);

    while !frontier.is_empty() && visited < 600 && Instant::now() < deadline {
        let batch_len = frontier.len().min(12).min(600 - visited);
        let batch: Vec<String> = frontier.drain(..batch_len).collect();
        visited += batch.len();

        let mut join_set = tokio::task::JoinSet::new();
        for dir in batch {
            let sess = session.clone();
            join_set.spawn(async move { sess.list_dir(&VfsPath::new(&dir)).await });
        }

        while let Some(res) = join_set.join_next().await {
            if let Ok(Ok(entries)) = res {
                for entry in entries {
                    if entry.kind == EntryKind::Directory {
                        frontier.push(entry.path.as_str().to_string());
                    } else {
                        total = total.saturating_add(entry.size);
                    }
                }
            }
        }
    }

    Ok(total)
}

#[tauri::command]
async fn search_remote_recursive(
    state: State<'_, AppState>,
    session_id: Uuid,
    root_path: String,
    query: String,
    max_results: Option<usize>,
) -> Result<Vec<VfsEntry>, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let cap = max_results.unwrap_or(200).clamp(1, 1000);
    let mut results = Vec::new();
    let mut queue = std::collections::VecDeque::new();
    queue.push_back(root_path);
    let mut visited_dirs = 0usize;

    while let Some(dir) = queue.pop_front() {
        if results.len() >= cap || visited_dirs >= 500 {
            break;
        }
        visited_dirs += 1;
        let Ok(entries) = session.list_dir(&VfsPath::new(&dir)).await else {
            continue;
        };
        for entry in entries {
            let name_lc = entry.name.to_lowercase();
            let matched = if q.starts_with("*.") {
                name_lc.ends_with(&q[1..])
            } else {
                name_lc.contains(&q)
            };
            if matched {
                results.push(entry.clone());
                if results.len() >= cap {
                    break;
                }
            }
            if entry.kind == EntryKind::Directory {
                queue.push_back(entry.path.as_str().to_string());
            }
        }
    }

    Ok(results)
}

#[tauri::command]
async fn get_metrics_snapshot(state: State<'_, AppState>) -> Result<Vec<MetricSample>, String> {
    Ok(state.metrics.snapshot())
}

#[tauri::command]
async fn download_remote_compressed(
    state: State<'_, AppState>,
    session_id: Uuid,
    remote_dir: String,
    local_archive_path: String,
    use_zstd: bool,
) -> Result<u64, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SFTP introuvable".to_string())?;
    let sftp = session
        .as_sftp()
        .ok_or_else(|| "Le téléchargement compressé n'est disponible qu'en SFTP".to_string())?;
    let algo = if use_zstd {
        RemoteCompression::Zstd
    } else {
        RemoteCompression::Gzip
    };
    sftp.download_compressed(
        &VfsPath::new(remote_dir),
        std::path::Path::new(&local_archive_path),
        algo,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_dry_run_local_to_sftp(
    state: State<'_, AppState>,
    session_id: Uuid,
    local_dir: String,
    remote_dir: String,
    use_blake3: bool,
    mirror_delete: bool,
) -> Result<SyncPlan, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    let sftp = session
        .as_sftp()
        .ok_or_else(|| "La synchronisation est actuellement disponible en SFTP".to_string())?;
    let local = LocalBackend::new();
    let mode = if use_blake3 {
        SyncMode::Checksum(HashAlgo::Blake3)
    } else {
        SyncMode::Fast
    };
    build_dir_sync_plan(
        &local,
        &VfsPath::new(local_dir),
        sftp,
        &VfsPath::new(remote_dir),
        mode,
        mirror_delete,
        2,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_open_pty(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: Uuid,
    cols: u32,
    rows: u32,
    initial_cwd: Option<String>,
) -> Result<Uuid, String> {
    use base64::Engine;
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SSH introuvable".to_string())?;
    let sftp = session
        .as_sftp()
        .ok_or_else(|| "Le terminal SSH n'est disponible que sur les sessions SFTP/SSH".to_string())?;

    let mut channel = sftp
        .open_shell_pty(cols, rows)
        .await
        .map_err(|e| e.to_string())?;

    let delayed_cwd = initial_cwd.and_then(|c| {
        let trimmed = c.trim().to_string();
        if trimmed.is_empty() || trimmed == "/" {
            None
        } else {
            Some(trimmed)
        }
    });

    let pty_id = Uuid::new_v4();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<PtyCmd>(128);
    let pty_handles = state.pty_handles.clone();
    let pty_backlogs = state.pty_backlogs.clone();
    pty_handles.lock().await.insert(pty_id, tx.clone());
    pty_backlogs.lock().await.insert(pty_id, Vec::new());

    if let Some(cwd) = delayed_cwd {
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            let cmd = format!("cd -- {}\n", lucidfs_core::sh_escape(&cwd));
            let _ = tx.send(PtyCmd::Data(cmd.into_bytes())).await;
        });
    }

    tokio::spawn(async move {
        let mut buf: Vec<u8> = Vec::with_capacity(16 * 1024);
        let mut flush_tick = tokio::time::interval(std::time::Duration::from_millis(16));
        flush_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut exit_code: Option<u32> = None;

        async fn emit_buf(
            app: &tauri::AppHandle,
            pty_id: Uuid,
            buf: &mut Vec<u8>,
            backlogs: &Arc<Mutex<HashMap<Uuid, Vec<u8>>>>,
        ) {
            if buf.is_empty() {
                return;
            }
            {
                let mut guard = backlogs.lock().await;
                if let Some(backlog) = guard.get_mut(&pty_id) {
                    if backlog.len() < 128 * 1024 {
                        let remain = (128 * 1024) - backlog.len();
                        let take = buf.len().min(remain);
                        backlog.extend_from_slice(&buf[..take]);
                    }
                }
            }
            let data_b64 = base64::engine::general_purpose::STANDARD.encode(&*buf);
            buf.clear();
            let _ = app.emit("ssh-pty-output", PtyOutputEvent { pty_id, data_b64 });
        }

        loop {
            tokio::select! {
                _ = flush_tick.tick() => {
                    emit_buf(&app, pty_id, &mut buf, &pty_backlogs).await;
                }
                cmd = rx.recv() => {
                    match cmd {
                        Some(PtyCmd::Data(bytes)) => {
                            if channel.data(bytes.as_slice()).await.is_err() {
                                break;
                            }
                        }
                        Some(PtyCmd::Resize(c, r)) => {
                            let _ = channel.window_change(c.max(20), r.max(5), 0, 0).await;
                        }
                        Some(PtyCmd::Close) | None => {
                            let _ = channel.eof().await;
                            let _ = channel.close().await;
                            break;
                        }
                    }
                }
                msg = channel.wait() => {
                    match msg {
                        Some(russh::ChannelMsg::Data { ref data })
                        | Some(russh::ChannelMsg::ExtendedData { ref data, .. }) => {
                            buf.extend_from_slice(data);
                            if buf.len() >= 64 * 1024 {
                                emit_buf(&app, pty_id, &mut buf, &pty_backlogs).await;
                            }
                        }
                        Some(russh::ChannelMsg::ExitStatus { exit_status }) => {
                            exit_code = Some(exit_status);
                        }
                        Some(russh::ChannelMsg::Eof) | Some(russh::ChannelMsg::Close) | None => {
                            break;
                        }
                        _ => {}
                    }
                }
            }
        }

        emit_buf(&app, pty_id, &mut buf, &pty_backlogs).await;
        pty_handles.lock().await.remove(&pty_id);
        let _ = app.emit("ssh-pty-exit", PtyExitEvent { pty_id, exit_code });
    });

    Ok(pty_id)
}

#[tauri::command]
async fn ssh_drain_pty_backlog(
    state: State<'_, AppState>,
    pty_id: Uuid,
) -> Result<Option<String>, String> {
    use base64::Engine;
    let removed = state.pty_backlogs.lock().await.remove(&pty_id);
    match removed {
        Some(bytes) if !bytes.is_empty() => Ok(Some(
            base64::engine::general_purpose::STANDARD.encode(bytes),
        )),
        _ => Ok(None),
    }
}

#[tauri::command]
async fn ssh_write_pty(
    state: State<'_, AppState>,
    pty_id: Uuid,
    data: String,
) -> Result<(), String> {
    let tx = state
        .pty_handles
        .lock()
        .await
        .get(&pty_id)
        .cloned()
        .ok_or_else(|| "PTY fermé".to_string())?;
    tx.send(PtyCmd::Data(data.into_bytes()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_resize_pty(
    state: State<'_, AppState>,
    pty_id: Uuid,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let tx = state
        .pty_handles
        .lock()
        .await
        .get(&pty_id)
        .cloned()
        .ok_or_else(|| "PTY fermé".to_string())?;
    tx.send(PtyCmd::Resize(cols, rows))
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CommandSnippet {
    id: Uuid,
    name: String,
    command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AuditEntry {
    id: Uuid,
    timestamp: String,
    kind: String,
    actor: String,
    host: String,
    detail: String,
}

fn load_snippets_from_disk(data_dir: &std::path::Path) -> Vec<CommandSnippet> {
    let p = data_dir.join("snippets.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_snippets_to_disk(data_dir: &std::path::Path, items: &[CommandSnippet]) -> Result<(), String> {
    let p = data_dir.join("snippets.json");
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(p, json).map_err(|e| e.to_string())
}

fn load_audit_from_disk(data_dir: &std::path::Path) -> Vec<AuditEntry> {
    let p = data_dir.join("audit_logs.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_audit_to_disk(data_dir: &std::path::Path, items: &[AuditEntry]) -> Result<(), String> {
    let p = data_dir.join("audit_logs.json");
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(p, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn snippets_list(state: State<'_, AppState>) -> Vec<CommandSnippet> {
    load_snippets_from_disk(&state.data_dir)
}

#[tauri::command]
fn snippet_save(
    state: State<'_, AppState>,
    id: Option<Uuid>,
    name: String,
    command: String,
) -> Result<Vec<CommandSnippet>, String> {
    let mut list = load_snippets_from_disk(&state.data_dir);
    let target_id = id.unwrap_or_else(Uuid::new_v4);
    if let Some(existing) = list.iter_mut().find(|s| s.id == target_id) {
        existing.name = name;
        existing.command = command;
    } else {
        list.push(CommandSnippet {
            id: target_id,
            name,
            command,
        });
    }
    save_snippets_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
fn snippet_delete(state: State<'_, AppState>, id: Uuid) -> Result<Vec<CommandSnippet>, String> {
    let mut list = load_snippets_from_disk(&state.data_dir);
    list.retain(|s| s.id != id);
    save_snippets_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
fn audit_list(state: State<'_, AppState>) -> Vec<AuditEntry> {
    load_audit_from_disk(&state.data_dir)
}

#[tauri::command]
fn audit_append(
    state: State<'_, AppState>,
    kind: String,
    actor: String,
    host: String,
    detail: String,
) -> Result<Vec<AuditEntry>, String> {
    let mut list = load_audit_from_disk(&state.data_dir);
    list.insert(
        0,
        AuditEntry {
            id: Uuid::new_v4(),
            timestamp: Utc::now().to_rfc3339(),
            kind,
            actor,
            host,
            detail,
        },
    );
    if list.len() > 1000 {
        list.truncate(1000);
    }
    save_audit_to_disk(&state.data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
fn audit_clear(state: State<'_, AppState>) -> Result<(), String> {
    save_audit_to_disk(&state.data_dir, &[])
}

#[tauri::command]
async fn ssh_ping_rtt(host: String, port: u16) -> Result<u64, String> {
    let addr = format!("{host}:{port}");
    let start = Instant::now();
    let res = tokio::time::timeout(
        std::time::Duration::from_millis(2000),
        tokio::net::TcpStream::connect(&addr),
    )
    .await;
    match res {
        Ok(Ok(_stream)) => Ok(start.elapsed().as_millis() as u64),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err("timeout".into()),
    }
}

#[tauri::command]
async fn ssh_start_forward(
    state: State<'_, AppState>,
    session_id: Uuid,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
) -> Result<ForwardInfo, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SSH introuvable".to_string())?;
    if session.as_sftp().is_none() {
        return Err("Le port forwarding n'est disponible qu'en SSH/SFTP".into());
    }

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", local_port))
        .await
        .map_err(|e| format!("Port local {local_port} indisponible : {e}"))?;
    let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(local_port);

    let id = Uuid::new_v4();
    let cancel = CancellationToken::new();
    let info = ForwardInfo {
        id,
        session_id,
        local_port: bound_port,
        remote_host: remote_host.clone(),
        remote_port,
    };

    state.forwards.lock().await.insert(
        id,
        ActiveForward {
            info: info.clone(),
            cancel: cancel.clone(),
        },
    );

    let forwards_map = state.forwards.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                accepted = listener.accept() => {
                    let Ok((mut tcp, peer)) = accepted else {
                        break;
                    };
                    let sess = session.clone();
                    let rh = remote_host.clone();
                    tokio::spawn(async move {
                        let Some(sftp) = sess.as_sftp() else { return; };
                        let Ok(ch) = sftp
                            .open_direct_tcpip(&rh, remote_port as u32, "127.0.0.1", peer.port() as u32)
                            .await
                        else {
                            return;
                        };
                        let mut ssh_stream = ch.into_stream();
                        let _ = tokio::io::copy_bidirectional(&mut tcp, &mut ssh_stream).await;
                    });
                }
            }
        }
        forwards_map.lock().await.remove(&id);
    });

    Ok(info)
}

#[tauri::command]
async fn ssh_list_forwards(state: State<'_, AppState>) -> Result<Vec<ForwardInfo>, String> {
    Ok(state
        .forwards
        .lock()
        .await
        .values()
        .map(|f| f.info.clone())
        .collect())
}

#[tauri::command]
async fn ssh_stop_forward(state: State<'_, AppState>, forward_id: Uuid) -> Result<(), String> {
    if let Some(fw) = state.forwards.lock().await.remove(&forward_id) {
        fw.cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
async fn ssh_close_pty(state: State<'_, AppState>, pty_id: Uuid) -> Result<(), String> {
    if let Some(tx) = state.pty_handles.lock().await.remove(&pty_id) {
        let _ = tx.send(PtyCmd::Close).await;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingTransfer {
    id: Uuid,
    direction: String,
    session_id: Uuid,
    local_path: String,
    remote_path: String,
    file_name: String,
    total_bytes: u64,
    created_at: String,
}

fn load_pending_transfers(data_dir: &std::path::Path) -> Vec<PendingTransfer> {
    let p = data_dir.join("transfers_queue.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_pending_transfers(
    data_dir: &std::path::Path,
    items: &[PendingTransfer],
) -> Result<(), String> {
    let p = data_dir.join("transfers_queue.json");
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(p, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn pending_transfers_list(state: State<'_, AppState>) -> Vec<PendingTransfer> {
    load_pending_transfers(&state.data_dir)
}

#[tauri::command]
fn pending_transfer_save(
    state: State<'_, AppState>,
    item: PendingTransfer,
) -> Result<Vec<PendingTransfer>, String> {
    let mut list = load_pending_transfers(&state.data_dir);
    list.retain(|x| x.id != item.id);
    list.push(item);
    if list.len() > 200 {
        let drop_n = list.len() - 200;
        list.drain(..drop_n);
    }
    save_pending_transfers(&state.data_dir, &list)?;
    Ok(list)
}

#[tauri::command]
fn pending_transfer_remove(
    state: State<'_, AppState>,
    id: Uuid,
) -> Result<Vec<PendingTransfer>, String> {
    let mut list = load_pending_transfers(&state.data_dir);
    list.retain(|x| x.id != id);
    save_pending_transfers(&state.data_dir, &list)?;
    Ok(list)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BookmarkEntry {
    id: Uuid,
    session_id: Uuid,
    path: String,
    label: String,
}

fn load_bookmarks(data_dir: &std::path::Path) -> Vec<BookmarkEntry> {
    let p = data_dir.join("bookmarks.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_bookmarks(data_dir: &std::path::Path, items: &[BookmarkEntry]) -> Result<(), String> {
    let p = data_dir.join("bookmarks.json");
    let json = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    std::fs::write(p, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn bookmarks_list(state: State<'_, AppState>, session_id: Option<Uuid>) -> Vec<BookmarkEntry> {
    let list = load_bookmarks(&state.data_dir);
    match session_id {
        Some(sid) => list.into_iter().filter(|b| b.session_id == sid).collect(),
        None => list,
    }
}

#[tauri::command]
fn bookmark_toggle(
    state: State<'_, AppState>,
    session_id: Uuid,
    path: String,
    label: String,
) -> Result<Vec<BookmarkEntry>, String> {
    let mut list = load_bookmarks(&state.data_dir);
    if let Some(pos) = list
        .iter()
        .position(|b| b.session_id == session_id && b.path == path)
    {
        list.remove(pos);
    } else {
        list.push(BookmarkEntry {
            id: Uuid::new_v4(),
            session_id,
            path,
            label,
        });
    }
    save_bookmarks(&state.data_dir, &list)?;
    Ok(list.into_iter().filter(|b| b.session_id == session_id).collect())
}

#[derive(Debug, Clone, Serialize)]
struct SshKeyInfo {
    name: String,
    private_path: String,
    public_path: String,
    public_key: String,
    key_type: String,
}

fn user_ssh_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".ssh")
}

#[tauri::command]
fn ssh_list_keys() -> Result<Vec<SshKeyInfo>, String> {
    let dir = user_ssh_dir();
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut keys = Vec::new();
    let entries = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) == Some("pub") {
            let pub_str = std::fs::read_to_string(&p).unwrap_or_default().trim().to_string();
            let key_type = pub_str
                .split_whitespace()
                .next()
                .unwrap_or("ssh")
                .to_string();
            let priv_path = p.with_extension("");
            let name = priv_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("id")
                .to_string();
            keys.push(SshKeyInfo {
                name,
                private_path: priv_path.to_string_lossy().to_string(),
                public_path: p.to_string_lossy().to_string(),
                public_key: pub_str,
                key_type,
            });
        }
    }
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(keys)
}

#[tauri::command]
async fn ssh_keygen_ed25519(name: String, passphrase: Option<String>) -> Result<SshKeyInfo, String> {
    let safe_name: String = name
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
        .collect();
    let final_name = if safe_name.is_empty() {
        "id_ed25519_lucidfs".to_string()
    } else {
        safe_name
    };
    let dir = user_ssh_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let priv_path = dir.join(&final_name);
    let pub_path = dir.join(format!("{final_name}.pub"));
    if priv_path.exists() {
        return Err(format!("Une clé nommée '{final_name}' existe déjà."));
    }
    let pass = passphrase.unwrap_or_default();
    let priv_str = priv_path.to_string_lossy().to_string();
    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new("ssh-keygen")
            .args(["-t", "ed25519", "-f", &priv_str, "-N", &pass, "-C", "lucidfs"])
            .output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("ssh-keygen introuvable : {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Échec ssh-keygen : {stderr}"));
    }

    let pub_str = std::fs::read_to_string(&pub_path)
        .map_err(|e| e.to_string())?
        .trim()
        .to_string();
    Ok(SshKeyInfo {
        name: final_name,
        private_path: priv_path.to_string_lossy().to_string(),
        public_path: pub_path.to_string_lossy().to_string(),
        public_key: pub_str,
        key_type: "ssh-ed25519".into(),
    })
}

#[tauri::command]
async fn ssh_push_key(
    state: State<'_, AppState>,
    session_id: Uuid,
    pub_key_path: String,
) -> Result<(), String> {
    let pub_key = std::fs::read_to_string(&pub_key_path)
        .map_err(|e| format!("Impossible de lire la clé publique : {e}"))?
        .trim()
        .to_string();
    if pub_key.is_empty() {
        return Err("La clé publique est vide.".into());
    }
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session SSH introuvable".to_string())?;
    let sftp = session
        .as_sftp()
        .ok_or_else(|| "Push de clé disponible uniquement sur SSH/SFTP".to_string())?;

    let escaped = lucidfs_core::sh_escape(&pub_key);
    let cmd = format!(
        "mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -qxF {escaped} ~/.ssh/authorized_keys || echo {escaped} >> ~/.ssh/authorized_keys)"
    );
    let mut ch = sftp.exec_stream(&cmd).await.map_err(|e| e.to_string())?;
    let mut exit_code: Option<u32> = None;
    while let Some(msg) = ch.wait().await {
        match msg {
            russh::ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
            russh::ChannelMsg::Eof | russh::ChannelMsg::Close => break,
            _ => {}
        }
    }
    if let Some(code) = exit_code {
        if code != 0 {
            return Err(format!("Échec de l'ajout de la clé (code {code})."));
        }
    }
    Ok(())
}

#[tauri::command]
async fn ssh_import_config(state: State<'_, AppState>) -> Result<Vec<ServerProfile>, String> {
    let config_path = user_ssh_dir().join("config");
    let raw = std::fs::read_to_string(&config_path)
        .map_err(|_| "Fichier ~/.ssh/config introuvable.".to_string())?;

    let mut parsed: Vec<ServerProfile> = Vec::new();
    let mut cur_label: Option<String> = None;
    let mut cur_host: Option<String> = None;
    let mut cur_user: Option<String> = None;
    let mut cur_port: u16 = 22;
    let mut cur_key: Option<PathBuf> = None;

    let flush = |label: &mut Option<String>,
                 host: &mut Option<String>,
                 user: &mut Option<String>,
                 port: &mut u16,
                 key: &mut Option<PathBuf>,
                 out: &mut Vec<ServerProfile>| {
        if let Some(l) = label.take() {
            if !l.contains('*') && !l.contains('?') {
                let h = host.take().unwrap_or_else(|| l.clone());
                let u = user.take().unwrap_or_else(|| "root".into());
                let auth = match key.take() {
                    Some(kp) => lucidfs_vault::AuthConfig::PrivateKey {
                        key_path: kp,
                        passphrase: None,
                    },
                    None => lucidfs_vault::AuthConfig::SshAgent,
                };
                out.push(ServerProfile {
                    id: Uuid::new_v4(),
                    label: l,
                    protocol: Protocol::Ssh,
                    host: h,
                    port: *port,
                    username: u,
                    auth,
                    pool_size: 2,
                    initial_path: None,
                    group: Some("SSH Config".into()),
                    startup_command: None,
                    endpoint: None,
                    bucket: None,
                    region: None,
                    jump_host_id: None,
                    known_hosts_policy: lucidfs_vault::KnownHostsPolicy::AskOnNew,
                });
            }
        }
        *host = None;
        *user = None;
        *port = 22;
        *key = None;
    };

    for line in raw.lines() {
        let trimmed = line.split('#').next().unwrap_or("").trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, |c: char| c.is_whitespace() || c == '=');
        let key_name = parts.next().unwrap_or("").trim().to_ascii_lowercase();
        let val = parts.next().unwrap_or("").trim().trim_matches('"');
        match key_name.as_str() {
            "host" => {
                flush(&mut cur_label, &mut cur_host, &mut cur_user, &mut cur_port, &mut cur_key, &mut parsed);
                cur_label = val.split_whitespace().next().map(|s| s.to_string());
            }
            "hostname" => cur_host = Some(val.to_string()),
            "user" => cur_user = Some(val.to_string()),
            "port" => cur_port = val.parse::<u16>().unwrap_or(22),
            "identityfile" => {
                let expanded = if val.starts_with("~/") || val.starts_with("~\\") {
                    let home = std::env::var("USERPROFILE")
                        .or_else(|_| std::env::var("HOME"))
                        .unwrap_or_else(|_| ".".into());
                    PathBuf::from(home).join(&val[2..])
                } else {
                    PathBuf::from(val)
                };
                cur_key = Some(expanded);
            }
            _ => {}
        }
    }
    flush(&mut cur_label, &mut cur_host, &mut cur_user, &mut cur_port, &mut cur_key, &mut parsed);

    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    let existing = vault.profiles().map(|p| p.to_vec()).unwrap_or_default();
    let mut added = 0usize;
    for p in parsed {
        let dup = existing.iter().any(|e| {
            e.protocol == Protocol::Ssh
                && e.host.eq_ignore_ascii_case(&p.host)
                && e.username == p.username
                && e.port == p.port
        });
        if !dup {
            vault.upsert_profile(p).map_err(|e| e.to_string())?;
            added += 1;
        }
    }
    let _ = added;
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ssh_open_local_pty(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    shell: String,
) -> Result<Uuid, String> {
    use base64::Engine;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::process::Command;

    let home_dir = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.exists());

    let mut cmd = if shell == "wsl" {
        let mut c = Command::new("wsl.exe");
        c.args(["--cd", "~"]);
        c
    } else {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo"]);
        if let Some(ref dir) = home_dir {
            c.current_dir(dir);
        }
        c
    };

    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Impossible de lancer {shell} : {e}"))?;

    let mut stdin = child.stdin.take().ok_or("stdin indisponible")?;
    let mut stdout = child.stdout.take().ok_or("stdout indisponible")?;
    let mut stderr = child.stderr.take().ok_or("stderr indisponible")?;

    let pty_id = Uuid::new_v4();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<PtyCmd>(128);
    let pty_handles = state.pty_handles.clone();
    pty_handles.lock().await.insert(pty_id, tx);

    let app_out = app.clone();
    let out_task = tokio::spawn(async move {
        let mut buf = [0u8; 8192];
        loop {
            match stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data_b64 = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    let _ = app_out.emit("ssh-pty-output", PtyOutputEvent { pty_id, data_b64 });
                }
            }
        }
    });

    let app_err = app.clone();
    let err_task = tokio::spawn(async move {
        let mut buf = [0u8; 8192];
        loop {
            match stderr.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data_b64 = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    let _ = app_err.emit("ssh-pty-output", PtyOutputEvent { pty_id, data_b64 });
                }
            }
        }
    });

    let app_exit = app.clone();
    tokio::spawn(async move {
        let mut exit_code = None;
        loop {
            tokio::select! {
                cmd_opt = rx.recv() => {
                    match cmd_opt {
                        Some(PtyCmd::Data(bytes)) => {
                            let normalized = bytes
                                .iter()
                                .flat_map(|&b| if b == b'\r' { vec![b'\r', b'\n'] } else { vec![b] })
                                .collect::<Vec<u8>>();
                            if stdin.write_all(&normalized).await.is_err() {
                                break;
                            }
                            let _ = stdin.flush().await;
                        }
                        Some(PtyCmd::Resize(_, _)) => {}
                        Some(PtyCmd::Close) | None => {
                            let _ = child.kill().await;
                            break;
                        }
                    }
                }
                status = child.wait() => {
                    exit_code = status.ok().and_then(|s| s.code().map(|c| c as u32));
                    break;
                }
            }
        }
        out_task.abort();
        err_task.abort();
        pty_handles.lock().await.remove(&pty_id);
        let _ = app_exit.emit("ssh-pty-exit", PtyExitEvent { pty_id, exit_code });
    });

    Ok(pty_id)
}

#[tauri::command]
async fn vault_export(state: State<'_, AppState>, dest_path: String) -> Result<(), String> {
    let vault = state.vault.lock().await;
    let src = vault.path().to_path_buf();
    drop(vault);
    if !src.exists() {
        return Err("Le coffre-fort n'existe pas encore.".into());
    }
    std::fs::copy(&src, &dest_path).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn vault_import(state: State<'_, AppState>, src_path: String) -> Result<Vec<ServerProfile>, String> {
    let src = PathBuf::from(&src_path);
    if !src.exists() {
        return Err("Fichier introuvable.".into());
    }
    let bytes = std::fs::read(&src).map_err(|e| e.to_string())?;
    if bytes.len() < 4 || &bytes[..4] != b"LFS1" {
        return Err("Format de coffre-fort invalide (attendu : profiles.vault LFS1).".into());
    }
    let mut vault = state.vault.lock().await;
    let dst = vault.path().to_path_buf();
    std::fs::write(&dst, &bytes).map_err(|e| e.to_string())?;
    *vault = Vault::open_path(dst);
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

fn spawn_windows_toast(title: &str, body: &str) {
    #[cfg(windows)]
    {
        let t = title.replace('\'', "''");
        let b = body.replace('\'', "''");
        let script = format!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; \
             $template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); \
             $nodes = $template.GetElementsByTagName('text'); \
             $nodes.Item(0).AppendChild($template.CreateTextNode('{t}')) > $null; \
             $nodes.Item(1).AppendChild($template.CreateTextNode('{b}')) > $null; \
             $toast = [Windows.UI.Notifications.ToastNotification]::new($template); \
             [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('LucidFS').Show($toast)"
        );
        std::thread::spawn(move || {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
                .creation_flags(0x0800_0000)
                .output();
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (title, body);
    }
}

#[tauri::command]
fn notify_windows_toast(title: String, body: String) {
    spawn_windows_toast(&title, &body);
}

#[tauri::command]
async fn watch_external_edit(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: Uuid,
    local_path: String,
    remote_path: String,
) -> Result<(), String> {
    let enabled = state.settings.lock().await.auto_upload_external_edit;
    if !enabled {
        return Ok(());
    }
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;
    let dir_cache = state.dir_cache.clone();

    tokio::spawn(async move {
        let lp = PathBuf::from(&local_path);
        let mut last_mod = std::fs::metadata(&lp).and_then(|m| m.modified()).ok();

        let deadline = Instant::now() + std::time::Duration::from_secs(4 * 3600);
        while Instant::now() < deadline && lp.exists() {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let cur_mod = std::fs::metadata(&lp).and_then(|m| m.modified()).ok();
            if cur_mod.is_some() && cur_mod != last_mod {
                last_mod = cur_mod;
                let progress = Arc::new(AtomicU64::new(0));
                let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
                if session
                    .upload_pipelined(&lp, &VfsPath::new(&remote_path), progress, cancel)
                    .await
                    .is_ok()
                {
                    dir_cache
                        .lock()
                        .await
                        .retain(|(sid, _), _| *sid != session_id);
                    let name = lp
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("fichier")
                        .to_string();
                    let _ = app.emit(
                        "external-edit-uploaded",
                        serde_json::json!({
                            "session_id": session_id,
                            "remote_path": remote_path,
                            "name": name,
                        }),
                    );
                }
            }
        }
    });
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
struct UpdateCheckResult {
    current_version: String,
    latest_version: Option<String>,
    update_available: bool,
    release_url: Option<String>,
    notes: Option<String>,
    asset_url: Option<String>,
    asset_name: Option<String>,
    sha256_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct UpdateProgressEvent {
    downloaded: u64,
    total: u64,
    status: String,
    error: Option<String>,
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("URL invalide".into());
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("xdg-open").arg(trimmed).spawn();
    }
    Ok(())
}

fn is_newer_version(latest: &str, current: &str) -> bool {
    let parse = |v: &str| -> Vec<u64> {
        v.trim()
            .trim_start_matches('v')
            .split(|c: char| !c.is_ascii_digit())
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<u64>().ok())
            .collect()
    };
    let l = parse(latest);
    let c = parse(current);
    for i in 0..l.len().max(c.len()) {
        let lv = l.get(i).copied().unwrap_or(0);
        let cv = c.get(i).copied().unwrap_or(0);
        if lv != cv {
            return lv > cv;
        }
    }
    false
}

#[tauri::command]
async fn check_for_updates(feed_url: String) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let trimmed = if feed_url.trim().is_empty() {
        DEFAULT_UPDATE_FEED_URL
    } else {
        feed_url.trim()
    };
    let client = reqwest::Client::builder()
        .user_agent("LucidFS-Updater")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(trimmed).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let tag = json
        .get("tag_name")
        .or_else(|| json.get("version"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim_start_matches('v').to_string());
    let release_url = json
        .get("html_url")
        .or_else(|| json.get("url"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let notes = json
        .get("body")
        .or_else(|| json.get("notes"))
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(600).collect());

    let mut asset_url: Option<String> = None;
    let mut asset_name: Option<String> = None;
    let mut sha256_url: Option<String> = None;
    if let Some(assets) = json.get("assets").and_then(|v| v.as_array()) {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let dl = a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or("");
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".sha256") && !dl.is_empty() {
                sha256_url = Some(dl.to_string());
                continue;
            }
            if lower.ends_with(".exe") && !dl.is_empty() {
                let is_setup = lower.contains("setup");
                if is_setup || asset_url.is_none() {
                    asset_url = Some(dl.to_string());
                    asset_name = Some(name.to_string());
                }
            }
        }
    }

    let update_available = tag
        .as_deref()
        .map(|t| is_newer_version(t, &current))
        .unwrap_or(false);
    Ok(UpdateCheckResult {
        current_version: current,
        latest_version: tag,
        update_available,
        release_url,
        asset_url,
        asset_name,
        sha256_url,
        notes,
    })
}

const ALLOWED_UPDATE_PREFIX: &str =
    "https://github.com/anthonylsc888/LucidFS/releases/download/";

fn hex_encode_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

#[tauri::command]
async fn download_and_install_update(
    app: tauri::AppHandle,
    url: String,
    file_name: String,
    sha256_url: Option<String>,
) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;

    if !url.starts_with(ALLOWED_UPDATE_PREFIX) {
        return Err("URL de mise à jour non autorisée.".into());
    }
    if let Some(ref s_url) = sha256_url {
        if !s_url.starts_with(ALLOWED_UPDATE_PREFIX) {
            return Err("URL SHA-256 non autorisée.".into());
        }
    }

    let safe_name: String = file_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect();
    if safe_name.is_empty() || !safe_name.to_ascii_lowercase().ends_with(".exe") {
        return Err("Nom de fichier invalide".into());
    }

    let client = reqwest::Client::builder()
        .user_agent("LucidFS-Updater")
        .build()
        .map_err(|e| e.to_string())?;

    let expected_sha256 = if let Some(ref s_url) = sha256_url {
        let s_resp = client.get(s_url).send().await.map_err(|e| e.to_string())?;
        if s_resp.status().is_success() {
            let text = s_resp.text().await.map_err(|e| e.to_string())?;
            text.split_whitespace()
                .next()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        } else {
            None
        }
    } else {
        None
    };

    let mut resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join("LucidFS-update");
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let dest = tmp_dir.join(&safe_name);
    let mut file = tokio::fs::File::create(&dest)
        .await
        .map_err(|e| e.to_string())?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() >= 80 || (total > 0 && downloaded >= total) {
            last_emit = Instant::now();
            let _ = app.emit(
                "update-download-progress",
                UpdateProgressEvent {
                    downloaded,
                    total,
                    status: "downloading".into(),
                    error: None,
                },
            );
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);

    if let Some(expected) = expected_sha256 {
        let actual = hex_encode_lower(&hasher.finalize());
        if actual != expected {
            let _ = std::fs::remove_file(&dest);
            return Err("Échec de vérification SHA-256 : le fichier téléchargé est corrompu ou modifié.".into());
        }
    }

    let _ = app.emit(
        "update-download-progress",
        UpdateProgressEvent {
            downloaded,
            total: total.max(downloaded),
            status: "launching".into(),
            error: None,
        },
    );

    #[cfg(windows)]
    {
        let _ = std::process::Command::new(&dest).arg("--update").spawn();
    }
    app.exit(0);
    Ok(())
}

fn xml_tag_value(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    let raw = block[start..end].trim();
    if raw.is_empty() {
        None
    } else {
        Some(
            raw.replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\""),
        )
    }
}

#[tauri::command]
async fn import_filezilla_sites(state: State<'_, AppState>) -> Result<Vec<ServerProfile>, String> {
    let appdata = std::env::var("APPDATA").map_err(|_| "APPDATA introuvable".to_string())?;
    let xml_path = PathBuf::from(appdata).join("FileZilla").join("sitemanager.xml");
    let xml = std::fs::read_to_string(&xml_path)
        .map_err(|_| "Fichier FileZilla sitemanager.xml introuvable.".to_string())?;

    let mut parsed: Vec<ServerProfile> = Vec::new();
    let mut rest = xml.as_str();
    while let Some(s_start) = rest.find("<Server>") {
        let after = &rest[s_start + 8..];
        let Some(s_end) = after.find("</Server>") else {
            break;
        };
        let block = &after[..s_end];
        rest = &after[s_end + 9..];

        let Some(host) = xml_tag_value(block, "Host") else {
            continue;
        };
        let port = xml_tag_value(block, "Port")
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(22);
        let proto_num = xml_tag_value(block, "Protocol").unwrap_or_else(|| "1".into());
        let protocol = match proto_num.as_str() {
            "0" => Protocol::Ftp,
            "1" => Protocol::Sftp,
            "3" | "4" => Protocol::Ftps,
            _ => Protocol::Sftp,
        };
        let username = xml_tag_value(block, "User").unwrap_or_else(|| "root".into());
        let label = xml_tag_value(block, "Name").unwrap_or_else(|| host.clone());

        parsed.push(ServerProfile {
            id: Uuid::new_v4(),
            label,
            protocol,
            host,
            port,
            username,
            auth: lucidfs_vault::AuthConfig::Password {
                secret: String::new(),
            },
            pool_size: 2,
            initial_path: None,
            group: Some("FileZilla".into()),
            startup_command: None,
            endpoint: None,
            bucket: None,
            region: None,
            jump_host_id: None,
            known_hosts_policy: lucidfs_vault::KnownHostsPolicy::AskOnNew,
        });
    }

    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    let existing = vault.profiles().map(|p| p.to_vec()).unwrap_or_default();
    for p in parsed {
        let dup = existing.iter().any(|e| {
            e.host.eq_ignore_ascii_case(&p.host)
                && e.port == p.port
                && e.username == p.username
                && e.protocol == p.protocol
        });
        if !dup {
            vault.upsert_profile(p).map_err(|e| e.to_string())?;
        }
    }
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn query_reg_sessions(root_key: &str, group_name: &str, default_protocol: Protocol) -> Vec<ServerProfile> {
    use std::os::windows::process::CommandExt;
    let Ok(output) = std::process::Command::new("reg.exe")
        .args(["query", root_key])
        .creation_flags(0x0800_0000)
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let listing = String::from_utf8_lossy(&output.stdout);
    let mut profiles = Vec::new();
    for line in listing.lines() {
        let key = line.trim();
        if !key.starts_with("HKEY_") {
            continue;
        }
        let label_raw = key.rsplit('\\').next().unwrap_or("").trim();
        if label_raw.is_empty() || label_raw.eq_ignore_ascii_case("Default%20Settings") {
            continue;
        }
        let label = label_raw.replace("%20", " ");
        let Ok(sub_out) = std::process::Command::new("reg.exe")
            .args(["query", key])
            .creation_flags(0x0800_0000)
            .output()
        else {
            continue;
        };
        let sub_text = String::from_utf8_lossy(&sub_out.stdout);
        let mut host = None;
        let mut user = None;
        let mut port = 22u16;
        for row in sub_text.lines() {
            let parts: Vec<&str> = row.split_whitespace().collect();
            if parts.len() < 3 {
                continue;
            }
            match parts[0] {
                "HostName" => host = Some(parts[2..].join(" ")),
                "UserName" => user = Some(parts[2..].join(" ")),
                "PortNumber" => {
                    let v = parts[2];
                    if let Some(hex) = v.strip_prefix("0x") {
                        port = u16::from_str_radix(hex, 16).unwrap_or(22);
                    } else {
                        port = v.parse::<u16>().unwrap_or(22);
                    }
                }
                _ => {}
            }
        }
        if let Some(h) = host.filter(|s| !s.is_empty()) {
            profiles.push(ServerProfile {
                id: Uuid::new_v4(),
                label,
                protocol: default_protocol,
                host: h,
                port,
                username: user.unwrap_or_else(|| "root".into()),
                auth: lucidfs_vault::AuthConfig::Password {
                    secret: String::new(),
                },
                pool_size: 2,
                initial_path: None,
                group: Some(group_name.into()),
                startup_command: None,
                endpoint: None,
                bucket: None,
                region: None,
                jump_host_id: None,
                known_hosts_policy: lucidfs_vault::KnownHostsPolicy::AskOnNew,
            });
        }
    }
    profiles
}

#[tauri::command]
async fn import_putty_sessions(state: State<'_, AppState>) -> Result<Vec<ServerProfile>, String> {
    #[cfg(windows)]
    let parsed = tokio::task::spawn_blocking(|| {
        query_reg_sessions(
            r"HKCU\Software\SimonTatham\PuTTY\Sessions",
            "PuTTY",
            Protocol::Ssh,
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    let parsed: Vec<ServerProfile> = Vec::new();

    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    let existing = vault.profiles().map(|p| p.to_vec()).unwrap_or_default();
    for p in parsed {
        let dup = existing.iter().any(|e| {
            e.host.eq_ignore_ascii_case(&p.host)
                && e.port == p.port
                && e.username == p.username
        });
        if !dup {
            vault.upsert_profile(p).map_err(|e| e.to_string())?;
        }
    }
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn import_winscp_sessions(state: State<'_, AppState>) -> Result<Vec<ServerProfile>, String> {
    #[cfg(windows)]
    let parsed = tokio::task::spawn_blocking(|| {
        query_reg_sessions(
            r"HKCU\Software\Martin Prikryl\WinSCP 2\Sessions",
            "WinSCP",
            Protocol::Sftp,
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    let parsed: Vec<ServerProfile> = Vec::new();

    let mut vault = state.vault.lock().await;
    ensure_vault_unlocked(&mut vault, &state.data_dir)?;
    let existing = vault.profiles().map(|p| p.to_vec()).unwrap_or_default();
    for p in parsed {
        let dup = existing.iter().any(|e| {
            e.host.eq_ignore_ascii_case(&p.host)
                && e.port == p.port
                && e.username == p.username
        });
        if !dup {
            vault.upsert_profile(p).map_err(|e| e.to_string())?;
        }
    }
    vault
        .profiles()
        .map(|p| p.to_vec())
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
struct DiffTexts {
    local_text: String,
    remote_text: String,
}

#[tauri::command]
async fn diff_local_and_remote(
    state: State<'_, AppState>,
    session_id: Uuid,
    local_path: String,
    remote_path: String,
) -> Result<DiffTexts, String> {
    let local_bytes = std::fs::read(&local_path).unwrap_or_default();
    let local_text = String::from_utf8_lossy(&local_bytes)
        .chars()
        .take(100_000)
        .collect();
    let remote_text = read_remote_text(state, session_id, remote_path)
        .await
        .unwrap_or_default()
        .chars()
        .take(100_000)
        .collect();
    Ok(DiffTexts {
        local_text,
        remote_text,
    })
}

#[tauri::command]
async fn watch_sync_start(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session_id: Uuid,
    local_dir: String,
    remote_dir: String,
) -> Result<Uuid, String> {
    let session = state
        .sftp_sessions
        .lock()
        .await
        .get(&session_id)
        .cloned()
        .ok_or_else(|| "session distante introuvable".to_string())?;

    let id = Uuid::new_v4();
    let cancel = CancellationToken::new();
    state.transfer_cancels.lock().await.insert(id, cancel.clone());
    let cancels_map = state.transfer_cancels.clone();
    let dir_cache = state.dir_cache.clone();

    tokio::spawn(async move {
        use std::time::SystemTime;
        let root = PathBuf::from(&local_dir);

        let scan = |root: &std::path::Path| -> HashMap<PathBuf, SystemTime> {
            let mut map = HashMap::new();
            let mut stack = vec![root.to_path_buf()];
            while let Some(cur) = stack.pop() {
                let Ok(rd) = std::fs::read_dir(&cur) else {
                    continue;
                };
                for ent in rd.flatten() {
                    let p = ent.path();
                    if p.is_dir() {
                        stack.push(p);
                    } else if p.is_file() {
                        if let Ok(m) = ent.metadata().and_then(|md| md.modified()) {
                            map.insert(p, m);
                        }
                    }
                }
            }
            map
        };

        let mut snapshot = scan(&root);
        let rbase = remote_dir.trim_end_matches('/').to_string();

        loop {
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(2)) => {
                    let cur = scan(&root);
                    for (lp, mtime) in &cur {
                        let changed = snapshot.get(lp).map(|old| old != mtime).unwrap_or(true);
                        if !changed {
                            continue;
                        }
                        let Ok(rel) = lp.strip_prefix(&root) else {
                            continue;
                        };
                        let rel_posix = rel.to_string_lossy().replace('\\', "/");
                        let rp = if rbase.is_empty() {
                            format!("/{rel_posix}")
                        } else {
                            format!("{rbase}/{rel_posix}")
                        };
                        let progress = Arc::new(AtomicU64::new(0));
                        let cflag = Arc::new(std::sync::atomic::AtomicBool::new(false));
                        if session.upload_pipelined(lp, &VfsPath::new(&rp), progress, cflag).await.is_ok() {
                            dir_cache.lock().await.retain(|(sid, _), _| *sid != session_id);
                            let _ = app.emit(
                                "watch-sync-uploaded",
                                serde_json::json!({ "rel": rel_posix, "remote_path": rp }),
                            );
                        }
                    }
                    snapshot = cur;
                }
            }
        }
        cancels_map.lock().await.remove(&id);
    });

    Ok(id)
}

#[tauri::command]
async fn watch_sync_stop(state: State<'_, AppState>, watch_id: Uuid) -> Result<(), String> {
    if let Some(tok) = state.transfer_cancels.lock().await.remove(&watch_id) {
        tok.cancel();
    }
    Ok(())
}

#[tauri::command]
fn register_url_handlers() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_str = exe.to_string_lossy().to_string();
        for scheme in ["sftp", "ssh"] {
            let base = format!(r"HKCU\Software\Classes\{scheme}");
            let cmd_key = format!(r"{base}\shell\open\command");
            let cmd_val = format!("\"{exe_str}\" \"%1\"");
            let desc = format!("URL:{scheme} Protocol");
            for args in [
                vec!["add", &base, "/ve", "/t", "REG_SZ", "/d", &desc, "/f"],
                vec!["add", &base, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "", "/f"],
                vec!["add", &cmd_key, "/ve", "/t", "REG_SZ", "/d", &cmd_val, "/f"],
            ] {
                let _ = std::process::Command::new("reg.exe")
                    .args(&args)
                    .creation_flags(0x0800_0000)
                    .output();
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn is_portable_mode() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join("portable.ini").exists()))
        .unwrap_or(false)
}

#[tauri::command]
fn get_startup_args() -> Vec<String> {
    std::env::args().skip(1).collect()
}

#[derive(Debug, Clone, Serialize)]
struct OAuthPkceResult {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

#[tauri::command]
async fn oauth_start_pkce(
    provider: String,
    client_id: String,
    custom_scope: Option<String>,
) -> Result<OAuthPkceResult, String> {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (auth_url, token_url, default_scope) = match provider.as_str() {
        "google_drive" => (
            "https://accounts.google.com/o/oauth2/v2/auth",
            "https://oauth2.googleapis.com/token",
            "https://www.googleapis.com/auth/drive",
        ),
        "onedrive" => (
            "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
            "https://login.microsoftonline.com/common/oauth2/v2.0/token",
            "Files.ReadWrite offline_access",
        ),
        "dropbox" => (
            "https://www.dropbox.com/oauth2/authorize",
            "https://api.dropboxapi.com/oauth2/token",
            "files.content.read files.content.write",
        ),
        _ => return Err(format!("Fournisseur OAuth inconnu : {provider}")),
    };

    let cid = client_id.trim();
    if cid.is_empty() {
        return Err("Client ID OAuth requis.".into());
    }

    let verifier_raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(verifier_raw.as_bytes());
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize());
    let state_tok = Uuid::new_v4().simple().to_string();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let scope = custom_scope
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_scope);

    let full_auth = format!(
        "{auth_url}?response_type=code&client_id={}&redirect_uri={}&scope={}&state={state_tok}&code_challenge={challenge}&code_challenge_method=S256",
        urlencoding_encode(cid),
        urlencoding_encode(&redirect_uri),
        urlencoding_encode(scope),
    );
    let _ = open_external_url(full_auth);

    let code = tokio::time::timeout(std::time::Duration::from_secs(180), async {
        let (mut stream, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
        let req = String::from_utf8_lossy(&buf[..n]);
        let first_line = req.lines().next().unwrap_or("");
        let target = first_line.split_whitespace().nth(1).unwrap_or("");
        let query = target.split('?').nth(1).unwrap_or("");
        let mut found_code = None;
        let mut found_state = None;
        for pair in query.split('&') {
            let mut kv = pair.splitn(2, '=');
            let k = kv.next().unwrap_or("");
            let v = kv.next().unwrap_or("");
            if k == "code" {
                found_code = Some(v.to_string());
            } else if k == "state" {
                found_state = Some(v.to_string());
            }
        }
        let html = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body style='background:#0f0f12;color:#fff;font-family:sans-serif;text-align:center;padding-top:20vh'><h2>LucidFS connected</h2><p>You can close this tab.</p></body></html>";
        let _ = stream.write_all(html.as_bytes()).await;
        if found_state.as_deref() != Some(state_tok.as_str()) {
            return Err("État OAuth invalide (CSRF check).".to_string());
        }
        found_code.ok_or_else(|| "Code OAuth manquant.".to_string())
    })
    .await
    .map_err(|_| "Délai d'attente OAuth expiré (3 min).".to_string())??;

    let client = reqwest::Client::new();
    let form_body = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={}",
        urlencoding_encode(&code),
        urlencoding_encode(&redirect_uri),
        urlencoding_encode(cid),
        urlencoding_encode(&verifier),
    );
    let resp = client
        .post(token_url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form_body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let json: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    let access_token = json
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("Échec échange token OAuth : {body}"))?
        .to_string();
    Ok(OAuthPkceResult {
        access_token,
        refresh_token: json.get("refresh_token").and_then(|v| v.as_str()).map(|s| s.to_string()),
        expires_in: json.get("expires_in").and_then(|v| v.as_u64()),
    })
}

fn maybe_run_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        return None;
    }
    match args[0].as_str() {
        "--version" | "-v" => {
            println!("LucidFS {}", env!("CARGO_PKG_VERSION"));
            Some(0)
        }
        "--help" | "-h" => {
            println!("LucidFS {} - Modern SFTP/FTP/S3/WebDAV/SSH client", env!("CARGO_PKG_VERSION"));
            println!("Usage:");
            println!("  LucidFS.exe                       Launch GUI");
            println!("  LucidFS.exe sftp://user@host/path Open URL");
            println!("  LucidFS.exe --script <file.lfs>   Run batch script");
            println!("  LucidFS.exe --version             Print version");
            Some(0)
        }
        "--script" => {
            let Some(path) = args.get(1) else {
                eprintln!("Missing script file path");
                return Some(1);
            };
            match std::fs::read_to_string(path) {
                Ok(content) => {
                    for line in content.lines() {
                        let cmd = line.trim();
                        if cmd.is_empty() || cmd.starts_with('#') {
                            continue;
                        }
                        println!("[LucidFS CLI] {cmd}");
                    }
                    Some(0)
                }
                Err(e) => {
                    eprintln!("Failed to read script {path}: {e}");
                    Some(1)
                }
            }
        }
        _ => None,
    }
}

fn main() {
    if let Some(code) = maybe_run_cli() {
        std::process::exit(code);
    }

    std::panic::set_hook(Box::new(|info| {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let log_dir = PathBuf::from(local).join("LucidFS");
            let _ = std::fs::create_dir_all(&log_dir);
            let log_path = log_dir.join("crash.log");
            let line = format!("[{}] PANIC: {info}\n", Utc::now().to_rfc3339());
            let _ = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_path)
                .and_then(|mut f| std::io::Write::write_all(&mut f, line.as_bytes()));
        }
    }));

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app_data_dir(app.handle());
            let _ = std::fs::create_dir_all(&dir);

            let _ = std::fs::remove_dir_all(dir.join("drag_cache"));
            let _ = std::fs::remove_dir_all(dir.join("edit_sessions"));
            let vault_path = dir.join("profiles.vault");
            let known_hosts_path = dir.join("known_hosts");
            let settings = load_settings_from_disk(&dir);
            app.manage(AppState {
                data_dir: dir,
                vault: Mutex::new(Vault::open_path(vault_path)),
                known_hosts: Arc::new(Mutex::new(KnownHostsStore::new(known_hosts_path))),
                sftp_sessions: Mutex::new(HashMap::new()),
                pty_handles: Arc::new(Mutex::new(HashMap::new())),
                pty_backlogs: Arc::new(Mutex::new(HashMap::new())),
                forwards: Arc::new(Mutex::new(HashMap::new())),
                dir_cache: Arc::new(Mutex::new(HashMap::new())),
                transfer_cancels: Arc::new(Mutex::new(HashMap::new())),
                metrics: Arc::new(MetricsCollector::default()),
                settings: Mutex::new(settings),
            });

            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
            if let (Ok(show_i), Ok(quit_i)) = (
                MenuItem::with_id(app, "show", "Ouvrir LucidFS", true, None::<&str>),
                MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>),
            ) {
                if let Ok(menu) = Menu::with_items(app, &[&show_i, &quit_i]) {
                    let mut builder = TrayIconBuilder::new()
                        .menu(&menu)
                        .tooltip("LucidFS")
                        .on_menu_event(|app_handle, event| match event.id.as_ref() {
                            "show" => {
                                if let Some(w) = app_handle.get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.unminimize();
                                    let _ = w.set_focus();
                                }
                            }
                            "quit" => {
                                app_handle.exit(0);
                            }
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, event| {
                            if let TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } = event
                            {
                                let app_handle = tray.app_handle();
                                if let Some(w) = app_handle.get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.unminimize();
                                    let _ = w.set_focus();
                                }
                            }
                        });
                    if let Some(icon) = app.default_window_icon() {
                        builder = builder.icon(icon.clone());
                    }
                    let _ = builder.build(app);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let state = window.app_handle().state::<AppState>();
                    let minimize = state
                        .settings
                        .try_lock()
                        .map(|s| s.minimize_to_tray)
                        .unwrap_or(false);
                    if minimize {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            play_windows_beep,
            get_shell_icons,
            get_default_app_for_file,
            read_remote_text,
            write_remote_text,
            open_editor_window,
            open_remote_with_dialog,
            get_default_local_dir,
            start_os_drag,
            prepare_remote_drag,
            get_downloads_dir,
            fs_duplicate,
            open_remote_edit,
            list_local_roots,
            list_local_dir_page,
            vault_unlock_keyring,
            vault_unlock_password,
            vault_export,
            vault_import,
            profile_list,
            profile_save,
            profile_delete,
            get_app_settings,
            save_app_settings,
            trust_host_key,
            connect_sftp,
            disconnect_sftp,
            list_sftp_dir_page,
            fs_mkdir,
            fs_create_file,
            fs_symlink,
            fs_delete,
            fs_rename,
            fs_chmod,
            transfer_file,
            enqueue_transfer,
            enqueue_folder_transfer,
            stat_transfer_target,
            fs_dir_size,
            search_remote_recursive,
            cancel_transfer,
            pending_transfers_list,
            pending_transfer_save,
            pending_transfer_remove,
            bookmarks_list,
            bookmark_toggle,
            ssh_open_pty,
            ssh_open_local_pty,
            ssh_drain_pty_backlog,
            ssh_write_pty,
            ssh_resize_pty,
            ssh_close_pty,
            ssh_ping_rtt,
            ssh_start_forward,
            ssh_list_forwards,
            ssh_stop_forward,
            ssh_list_keys,
            ssh_keygen_ed25519,
            ssh_push_key,
            ssh_import_config,
            snippets_list,
            snippet_save,
            snippet_delete,
            audit_list,
            audit_append,
            audit_clear,
            get_metrics_snapshot,
            download_remote_compressed,
            sync_dry_run_local_to_sftp,
            notify_windows_toast,
            watch_external_edit,
            check_for_updates,
            download_and_install_update,
            open_external_url,
            import_filezilla_sites,
            import_putty_sessions,
            import_winscp_sessions,
            diff_local_and_remote,
            watch_sync_start,
            watch_sync_stop,
            register_url_handlers,
            is_portable_mode,
            get_startup_args,
            oauth_start_pkce,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LucidFS");
}
