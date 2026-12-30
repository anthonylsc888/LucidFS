use async_trait::async_trait;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::types::{
    BackendCapabilities, BackendError, HashAlgo, MetadataUpdate, VfsEntry, VfsPath, WriteOptions,
};

#[async_trait]
pub trait StorageBackend: Send + Sync {
    fn scheme(&self) -> &'static str;
    fn capabilities(&self) -> BackendCapabilities;

    async fn list_dir(&self, path: &VfsPath) -> Result<Vec<VfsEntry>, BackendError>;
    async fn stat(&self, path: &VfsPath) -> Result<VfsEntry, BackendError>;
    async fn mkdir(&self, path: &VfsPath) -> Result<(), BackendError>;
    async fn remove(&self, path: &VfsPath, recursive: bool) -> Result<(), BackendError>;
    async fn rename(&self, from: &VfsPath, to: &VfsPath) -> Result<(), BackendError>;
    async fn set_metadata(
        &self,
        path: &VfsPath,
        meta: &MetadataUpdate,
    ) -> Result<(), BackendError>;

    async fn open_read(
        &self,
        path: &VfsPath,
        offset: u64,
    ) -> Result<Box<dyn AsyncRead + Unpin + Send>, BackendError>;

    async fn open_write(
        &self,
        path: &VfsPath,
        offset: u64,
        opts: WriteOptions,
    ) -> Result<Box<dyn AsyncWrite + Unpin + Send>, BackendError>;

    async fn compute_hash(
        &self,
        path: &VfsPath,
        algo: HashAlgo,
    ) -> Result<Option<String>, BackendError>;
}
