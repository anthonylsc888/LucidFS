use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum HostKeyStatus {
    Trusted,
    Unknown {
        host_key_id: String,
        fingerprint_sha256: String,
        algorithm: String,
    },
    Mismatch {
        host_key_id: String,
        expected_fingerprint: String,
        presented_fingerprint: String,
        algorithm: String,
    },
}

pub fn sha256_fingerprint(raw_key: &[u8]) -> String {
    let digest = Sha256::digest(raw_key);
    let b64 = base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest);
    format!("SHA256:{b64}")
}

#[derive(Debug, Clone)]
pub struct KnownHostsStore {
    path: PathBuf,
    entries: HashMap<String, (String, String)>,
}

impl KnownHostsStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let mut store = Self {
            path,
            entries: HashMap::new(),
        };
        store.reload();
        store
    }

    pub fn host_key_id(host: &str, port: u16) -> String {
        if port == 22 {
            host.to_ascii_lowercase()
        } else {
            format!("[{}]:{}", host.to_ascii_lowercase(), port)
        }
    }

    pub fn reload(&mut self) {
        self.entries.clear();
        let Ok(content) = fs::read_to_string(&self.path) else {
            return;
        };
        for line in content.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let mut parts = line.split_whitespace();
            let (Some(hosts), Some(algo), Some(key_b64)) =
                (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };

            if hosts.starts_with('|') {
                continue;
            }
            let fp = if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(key_b64) {
                sha256_fingerprint(&raw)
            } else {
                key_b64.to_string()
            };
            for h in hosts.split(',') {
                self.entries
                    .insert(h.to_ascii_lowercase(), (algo.to_string(), fp.clone()));
            }
        }
    }

    pub fn verify(&self, host: &str, port: u16, algo: &str, raw_key: &[u8]) -> HostKeyStatus {
        let id = Self::host_key_id(host, port);
        let fp = sha256_fingerprint(raw_key);
        match self.entries.get(&id) {
            None => HostKeyStatus::Unknown {
                host_key_id: id,
                fingerprint_sha256: fp,
                algorithm: algo.to_string(),
            },
            Some((_, expected)) if expected == &fp => HostKeyStatus::Trusted,
            Some((_, expected)) => HostKeyStatus::Mismatch {
                host_key_id: id,
                expected_fingerprint: expected.clone(),
                presented_fingerprint: fp,
                algorithm: algo.to_string(),
            },
        }
    }

    pub fn trust(&mut self, host: &str, port: u16, algo: &str, raw_key: &[u8]) -> std::io::Result<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let id = Self::host_key_id(host, port);
        let b64 = base64::engine::general_purpose::STANDARD.encode(raw_key);
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(f, "{id} {algo} {b64}")?;
        self.entries
            .insert(id, (algo.to_string(), sha256_fingerprint(raw_key)));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_unknown_trusted_and_mitm_mismatch() {
        let path = std::env::temp_dir().join("lucidfs_known_hosts_test");
        let _ = fs::remove_file(&path);
        let mut store = KnownHostsStore::new(&path);

        let key1 = b"ssh-ed25519-test-key-1";
        let key2 = b"ssh-ed25519-attacker-key";

        assert!(matches!(
            store.verify("example.com", 22, "ssh-ed25519", key1),
            HostKeyStatus::Unknown { .. }
        ));

        store.trust("example.com", 22, "ssh-ed25519", key1).unwrap();
        assert_eq!(
            store.verify("example.com", 22, "ssh-ed25519", key1),
            HostKeyStatus::Trusted
        );

        assert!(matches!(
            store.verify("example.com", 22, "ssh-ed25519", key2),
            HostKeyStatus::Mismatch { .. }
        ));

        let _ = fs::remove_file(&path);
    }
}
