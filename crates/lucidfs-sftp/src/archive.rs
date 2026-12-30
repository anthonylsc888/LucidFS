use lucidfs_core::sh_escape;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteCompression {
    Zstd,
    Gzip,
}

impl RemoteCompression {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Zstd => ".tar.zst",
            Self::Gzip => ".tar.gz",
        }
    }
}

pub fn build_tar_stream_command(
    parent_dir: &str,
    entry_name: &str,
    algo: RemoteCompression,
) -> String {
    let p = sh_escape(parent_dir);
    let n = sh_escape(entry_name);
    match algo {
        RemoteCompression::Zstd => {
            format!("tar -cf - -C {p} -- {n} | (command -v zstd >/dev/null 2>&1 && zstd -T0 -3 -q || gzip -1)")
        }
        RemoteCompression::Gzip => {
            format!("tar -cf - -C {p} -- {n} | gzip -1")
        }
    }
}

pub fn build_hash_command(remote_path: &str, use_blake3: bool) -> String {
    let p = sh_escape(remote_path);
    if use_blake3 {
        format!("command -v b3sum >/dev/null 2>&1 && b3sum -- {p} || sha256sum -- {p}")
    } else {
        format!("sha256sum -- {p}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_safe_tar_command() {
        let cmd = build_tar_stream_command("/var/www", "my'site", RemoteCompression::Zstd);
        assert!(cmd.contains("'/var/www'"));
        assert!(cmd.contains("'my'\"'\"'site'"));
        assert!(cmd.contains("zstd"));
    }
}
