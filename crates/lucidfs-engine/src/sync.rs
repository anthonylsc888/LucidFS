use std::collections::HashMap;

use lucidfs_core::{BackendError, EntryKind, HashAlgo, StorageBackend, VfsEntry, VfsPath};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncMode {

    Fast,

    Checksum(HashAlgo),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncActionKind {
    Add,
    Update,
    Delete,
    Skip,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncAction {
    pub relative_path: String,
    pub kind: SyncActionKind,
    pub reason: String,
    pub source_size: Option<u64>,
    pub target_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncPlan {
    pub actions: Vec<SyncAction>,
    pub added: usize,
    pub updated: usize,
    pub deleted: usize,
    pub skipped: usize,
}

pub async fn build_dir_sync_plan(
    source: &dyn StorageBackend,
    source_dir: &VfsPath,
    target: &dyn StorageBackend,
    target_dir: &VfsPath,
    mode: SyncMode,
    mirror_delete: bool,
    mtime_tolerance_secs: i64,
) -> Result<SyncPlan, BackendError> {
    let src_entries = source.list_dir(source_dir).await?;
    let dst_entries = target.list_dir(target_dir).await.unwrap_or_default();

    let dst_map: HashMap<String, VfsEntry> = dst_entries
        .into_iter()
        .map(|e| (e.name.clone(), e))
        .collect();
    let mut seen = HashMap::new();
    let mut actions = Vec::new();
    let (mut added, mut updated, mut deleted, mut skipped) = (0, 0, 0, 0);

    for src in src_entries {
        if src.kind != EntryKind::File {
            continue;
        }
        seen.insert(src.name.clone(), true);

        match dst_map.get(&src.name) {
            None => {
                added += 1;
                actions.push(SyncAction {
                    relative_path: src.name,
                    kind: SyncActionKind::Add,
                    reason: "missing on target".into(),
                    source_size: Some(src.size),
                    target_size: None,
                });
            }
            Some(dst) => {
                if src.size != dst.size {
                    updated += 1;
                    actions.push(SyncAction {
                        relative_path: src.name,
                        kind: SyncActionKind::Update,
                        reason: format!("size differs ({} vs {})", src.size, dst.size),
                        source_size: Some(src.size),
                        target_size: Some(dst.size),
                    });
                    continue;
                }

                let same = match mode {
                    SyncMode::Fast => match (src.modified, dst.modified) {
                        (Some(a), Some(b)) => (a.timestamp() - b.timestamp()).abs() <= mtime_tolerance_secs,
                        _ => true,
                    },
                    SyncMode::Checksum(algo) => {
                        let sh = source.compute_hash(&src.path, algo).await?;
                        let dh = target.compute_hash(&dst.path, algo).await?;
                        match (sh, dh) {
                            (Some(a), Some(b)) => a == b,
                            _ => false,
                        }
                    }
                };

                if same {
                    skipped += 1;
                    actions.push(SyncAction {
                        relative_path: src.name,
                        kind: SyncActionKind::Skip,
                        reason: "identical".into(),
                        source_size: Some(src.size),
                        target_size: Some(dst.size),
                    });
                } else {
                    updated += 1;
                    actions.push(SyncAction {
                        relative_path: src.name,
                        kind: SyncActionKind::Update,
                        reason: match mode {
                            SyncMode::Fast => "mtime differs".into(),
                            SyncMode::Checksum(_) => "checksum mismatch".into(),
                        },
                        source_size: Some(src.size),
                        target_size: Some(dst.size),
                    });
                }
            }
        }
    }

    if mirror_delete {
        for (name, dst) in dst_map {
            if dst.kind == EntryKind::File && !seen.contains_key(&name) {
                deleted += 1;
                actions.push(SyncAction {
                    relative_path: name,
                    kind: SyncActionKind::Delete,
                    reason: "orphan on target (mirror mode)".into(),
                    source_size: None,
                    target_size: Some(dst.size),
                });
            }
        }
    }

    Ok(SyncPlan {
        actions,
        added,
        updated,
        deleted,
        skipped,
    })
}
