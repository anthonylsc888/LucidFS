use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use lucidfs_core::{BackendError, StorageBackend, VfsPath, WriteOptions};
use rand::Rng;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const DEFAULT_CHUNK_SIZE: usize = 128 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferState {
    Queued,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferTask {
    pub id: Uuid,
    pub label: String,
    pub source_path: VfsPath,
    pub target_path: VfsPath,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub state: TransferState,
    pub attempts: u32,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct BackoffPolicy {
    pub max_attempts: u32,
    pub base_delay: Duration,
    pub max_delay: Duration,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 5,
            base_delay: Duration::from_millis(500),
            max_delay: Duration::from_secs(30),
        }
    }
}

impl BackoffPolicy {
    pub fn delay_for_attempt(&self, attempt: u32) -> Duration {
        let exp = 2u64.saturating_pow(attempt.min(16));
        let raw_ms = self
            .base_delay
            .as_millis()
            .saturating_mul(exp as u128)
            .min(self.max_delay.as_millis()) as u64;
        let jitter = rand::thread_rng().gen_range(0..=(raw_ms / 4).max(1));
        Duration::from_millis(raw_ms.saturating_add(jitter))
    }
}

pub async fn stream_copy_with_resume(
    source: &dyn StorageBackend,
    source_path: &VfsPath,
    target: &dyn StorageBackend,
    target_path: &VfsPath,
    initial_offset: u64,
    chunk_size: usize,
    backoff: &BackoffPolicy,
    progress: Arc<AtomicU64>,
    cancel: CancellationToken,
) -> Result<u64, BackendError> {
    let mut offset = initial_offset;
    progress.store(offset, Ordering::Relaxed);
    let mut buf = vec![0u8; chunk_size.clamp(64 * 1024, 256 * 1024)];

    let mut attempt = 0u32;
    loop {
        if cancel.is_cancelled() {
            return Err(BackendError::Other("cancelled".into()));
        }

        let res: Result<(), BackendError> = async {
            let mut reader = source.open_read(source_path, offset).await?;
            let mut writer = target
                .open_write(
                    target_path,
                    offset,
                    WriteOptions {
                        create: true,
                        truncate: offset == 0,
                        mode: None,
                    },
                )
                .await?;

            loop {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        let _ = writer.flush().await;
                        return Err(BackendError::Other("cancelled".into()));
                    }
                    read = reader.read(&mut buf) => {
                        let n = read?;
                        if n == 0 {
                            writer.flush().await?;
                            return Ok(());
                        }
                        writer.write_all(&buf[..n]).await?;
                        offset += n as u64;
                        progress.store(offset, Ordering::Relaxed);
                    }
                }
            }
        }
        .await;

        match res {
            Ok(()) => return Ok(offset),
            Err(err) if err.is_retryable() && attempt < backoff.max_attempts => {
                let wait = backoff.delay_for_attempt(attempt);
                tracing::warn!(%attempt, ?wait, error = %err, "retrying transfer from offset {offset}");
                attempt += 1;
                tokio::select! {
                    _ = cancel.cancelled() => return Err(BackendError::Other("cancelled".into())),
                    _ = tokio::time::sleep(wait) => {}
                }
            }
            Err(err) => return Err(err),
        }
    }
}
