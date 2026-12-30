use std::fs;
use std::path::{Path, PathBuf};

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, OsRng};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;
use zeroize::{Zeroize, ZeroizeOnDrop};

const MAGIC: &[u8; 4] = b"LFS1";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const KEY_LEN: usize = 32;
const KEYRING_SERVICE: &str = "LucidFS";
const KEYRING_ACCOUNT: &str = "vault-master-key";

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("invalid vault format")]
    InvalidFormat,
    #[error("decryption failed (wrong password or corrupted vault)")]
    DecryptionFailed,
    #[error("vault is locked")]
    Locked,
    #[error("keyring error: {0}")]
    Keyring(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Protocol {
    Sftp,
    Ftp,
    Ftps,
    Ssh,
    S3,
    WebDav,
}

impl Default for Protocol {
    fn default() -> Self {
        Self::Sftp
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KnownHostsPolicy {
    Strict,
    AskOnNew,
}

impl Default for KnownHostsPolicy {
    fn default() -> Self {
        Self::AskOnNew
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AuthConfig {
    SshAgent,
    PrivateKey {
        key_path: PathBuf,
        #[serde(default)]
        passphrase: Option<String>,
    },
    Password {
        secret: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerProfile {
    pub id: Uuid,
    pub label: String,
    #[serde(default)]
    pub protocol: Protocol,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: AuthConfig,
    #[serde(default = "default_pool_size")]
    pub pool_size: usize,
    #[serde(default)]
    pub initial_path: Option<String>,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub startup_command: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub bucket: Option<String>,
    #[serde(default)]
    pub region: Option<String>,
    #[serde(default)]
    pub jump_host_id: Option<Uuid>,
    #[serde(default)]
    pub known_hosts_policy: KnownHostsPolicy,
}

fn default_pool_size() -> usize {
    2
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VaultData {
    pub profiles: Vec<ServerProfile>,
}

#[derive(Zeroize, ZeroizeOnDrop)]
struct DerivedKey([u8; KEY_LEN]);

pub struct Vault {
    path: PathBuf,
    key: Option<DerivedKey>,
    data: VaultData,
    salt: [u8; SALT_LEN],
}

impl Vault {
    pub fn open_path(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            key: None,
            data: VaultData::default(),
            salt: [0u8; SALT_LEN],
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn exists(&self) -> bool {
        self.path.exists()
    }

    pub fn is_unlocked(&self) -> bool {
        self.key.is_some()
    }

    pub fn profiles(&self) -> Result<&[ServerProfile], VaultError> {
        if !self.is_unlocked() {
            return Err(VaultError::Locked);
        }
        Ok(&self.data.profiles)
    }

    pub fn upsert_profile(&mut self, profile: ServerProfile) -> Result<(), VaultError> {
        if !self.is_unlocked() {
            return Err(VaultError::Locked);
        }
        if let Some(existing) = self.data.profiles.iter_mut().find(|p| p.id == profile.id) {
            *existing = profile;
        } else {
            self.data.profiles.push(profile);
        }
        self.save()
    }

    pub fn delete_profile(&mut self, id: Uuid) -> Result<bool, VaultError> {
        if !self.is_unlocked() {
            return Err(VaultError::Locked);
        }
        let before = self.data.profiles.len();
        self.data.profiles.retain(|p| p.id != id);
        let removed = self.data.profiles.len() < before;
        if removed {
            self.save()?;
        }
        Ok(removed)
    }

    pub fn unlock_with_keyring(&mut self) -> Result<(), VaultError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
            .map_err(|e| VaultError::Keyring(e.to_string()))?;

        let raw_key = match entry.get_password() {
            Ok(b64) => decode_key(&b64)?,
            Err(_) => {
                let mut key = [0u8; KEY_LEN];
                OsRng.fill_bytes(&mut key);
                let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, key);
                entry
                    .set_password(&b64)
                    .map_err(|e| VaultError::Keyring(e.to_string()))?;
                key
            }
        };

        self.unlock_with_raw_key(raw_key)
    }

    pub fn unlock_with_password(&mut self, password: &str) -> Result<(), VaultError> {
        if !self.path.exists() {
            let mut salt = [0u8; SALT_LEN];
            OsRng.fill_bytes(&mut salt);
            self.salt = salt;
            self.key = Some(derive_key(password.as_bytes(), &salt)?);
            self.data = VaultData::default();
            return self.save();
        }

        let bytes = fs::read(&self.path)?;
        let (salt, nonce, ciphertext) = parse_envelope(&bytes)?;
        let key = derive_key(password.as_bytes(), &salt)?;
        let plaintext = decrypt(&key.0, &nonce, ciphertext)?;
        let data: VaultData = serde_json::from_slice(&plaintext)?;

        self.salt = salt;
        self.key = Some(key);
        self.data = data;
        Ok(())
    }

    pub fn unlock_with_raw_key(&mut self, raw_key: [u8; KEY_LEN]) -> Result<(), VaultError> {
        if !self.path.exists() {
            let mut salt = [0u8; SALT_LEN];
            OsRng.fill_bytes(&mut salt);
            self.salt = salt;
            self.key = Some(DerivedKey(raw_key));
            self.data = VaultData::default();
            return self.save();
        }

        let bytes = fs::read(&self.path)?;
        let (salt, nonce, ciphertext) = parse_envelope(&bytes)?;
        let plaintext = decrypt(&raw_key, &nonce, ciphertext)?;
        let data: VaultData = serde_json::from_slice(&plaintext)?;

        self.salt = salt;
        self.key = Some(DerivedKey(raw_key));
        self.data = data;
        Ok(())
    }

    pub fn lock(&mut self) {
        self.key = None;
        self.data = VaultData::default();
    }

    pub fn save(&self) -> Result<(), VaultError> {
        let key = self.key.as_ref().ok_or(VaultError::Locked)?;
        let plaintext = serde_json::to_vec(&self.data)?;
        let mut nonce = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce);

        let cipher = XChaCha20Poly1305::new((&key.0).into());
        let ciphertext = cipher
            .encrypt(XNonce::from_slice(&nonce), plaintext.as_ref())
            .map_err(|_| VaultError::DecryptionFailed)?;

        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = Vec::with_capacity(4 + SALT_LEN + NONCE_LEN + ciphertext.len());
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&self.salt);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ciphertext);

        write_atomic(&self.path, &out)
    }
}

fn write_atomic(path: &Path, data: &[u8]) -> Result<(), VaultError> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn derive_key(password: &[u8], salt: &[u8; SALT_LEN]) -> Result<DerivedKey, VaultError> {
    let params = Params::new(19 * 1024, 2, 1, Some(KEY_LEN))
        .map_err(|_| VaultError::InvalidFormat)?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; KEY_LEN];
    argon2
        .hash_password_into(password, salt, &mut out)
        .map_err(|_| VaultError::InvalidFormat)?;
    Ok(DerivedKey(out))
}

fn parse_envelope(bytes: &[u8]) -> Result<([u8; SALT_LEN], [u8; NONCE_LEN], &[u8]), VaultError> {
    let header_len = 4 + SALT_LEN + NONCE_LEN;
    if bytes.len() <= header_len || &bytes[..4] != MAGIC {
        return Err(VaultError::InvalidFormat);
    }
    let mut salt = [0u8; SALT_LEN];
    salt.copy_from_slice(&bytes[4..4 + SALT_LEN]);
    let mut nonce = [0u8; NONCE_LEN];
    nonce.copy_from_slice(&bytes[4 + SALT_LEN..header_len]);
    Ok((salt, nonce, &bytes[header_len..]))
}

fn decrypt(key: &[u8; KEY_LEN], nonce: &[u8; NONCE_LEN], ciphertext: &[u8]) -> Result<Vec<u8>, VaultError> {
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(XNonce::from_slice(nonce), ciphertext)
        .map_err(|_| VaultError::DecryptionFailed)
}

fn decode_key(b64: &str) -> Result<[u8; KEY_LEN], VaultError> {
    let raw = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64.trim())
        .map_err(|e| VaultError::Keyring(e.to_string()))?;
    if raw.len() != KEY_LEN {
        return Err(VaultError::InvalidFormat);
    }
    let mut out = [0u8; KEY_LEN];
    out.copy_from_slice(&raw);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("lucidfs_test_{name}_{}.vault", Uuid::new_v4()))
    }

    #[test]
    fn round_trip_master_password() {
        let path = temp_vault_path("pw");
        let mut vault = Vault::open_path(&path);
        vault.unlock_with_password("correct-horse-battery-staple").unwrap();

        let id = Uuid::new_v4();
        vault
            .upsert_profile(ServerProfile {
                id,
                label: "Prod".into(),
                protocol: Protocol::Sftp,
                host: "example.com".into(),
                port: 22,
                username: "deploy".into(),
                auth: AuthConfig::SshAgent,
                pool_size: 3,
                initial_path: Some("/var/www".into()),
                group: None,
                startup_command: None,
                endpoint: None,
                bucket: None,
                region: None,
                jump_host_id: None,
                known_hosts_policy: KnownHostsPolicy::Strict,
            })
            .unwrap();
        vault.lock();

        let mut wrong = Vault::open_path(&path);
        assert!(wrong.unlock_with_password("wrong-password").is_err());

        let mut right = Vault::open_path(&path);
        right.unlock_with_password("correct-horse-battery-staple").unwrap();
        assert_eq!(right.profiles().unwrap().len(), 1);
        assert_eq!(right.profiles().unwrap()[0].id, id);

        let _ = fs::remove_file(path);
    }
}
