use std::path::PathBuf;

use lucidfs_core::{BackendError, HashAlgo, StorageBackend, VfsPath};
use lucidfs_local::LocalBackend;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditSession {
    pub id: Uuid,
    pub remote_path: VfsPath,
    pub local_temp_path: PathBuf,
    pub initial_blake3: Option<String>,
}

impl EditSession {
    pub async fn has_changed(&self) -> Result<bool, BackendError> {
        let local = LocalBackend::new();
        let current = local
            .compute_hash(
                &VfsPath::new(self.local_temp_path.to_string_lossy().to_string()),
                HashAlgo::Blake3,
            )
            .await?;
        Ok(current != self.initial_blake3)
    }

    pub async fn close_and_wipe(self) -> Result<(), BackendError> {
        LocalBackend::secure_wipe_file(&self.local_temp_path).await
    }
}
