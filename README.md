# LucidFS

A fast, lightweight, open-source file transfer and SSH client for Windows built with **Rust**, **Tauri v2**, and **React**.

LucidFS combines a modern dual-pane file explorer (**SFTP, FTP/FTPS, S3/R2/MinIO, WebDAV**) with an integrated **SSH terminal** (snippets, port forwarding, Ed25519 key management, audit log, split view) inside a single native desktop app.

## Features

- **File Transfer Engine**
  - Pipelined SFTP uploads and downloads with automatic resume
  - Support for **SFTP**, **FTP / FTPS (TLS)**, **S3 / Cloudflare R2 / MinIO / Backblaze B2**, and **WebDAV / Nextcloud**
  - Recursive folder transfers, conflict resolution modal, optional bandwidth limiter
  - Native Windows Explorer drag & drop (inbound and outbound)
  - Compressed folder download (`tar + zstd` / `gzip` fallback)
  - Persistent transfer queue and native Windows toast notifications
  - Optional dual-pane local file browser
- **Built-in Editor & Quick Look**
  - Standalone CodeMirror 6 editor window with syntax highlighting and encoding selector
  - Auto-upload on save when editing files with external apps (VS Code, Notepad++, etc.)
  - Quick Look preview (`Space`) and recursive remote search
  - Folder sync dry-run & execution (`local ↔ remote`)
- **Integrated SSH Workspace**
  - Multi-tab SSH terminal powered by `xterm.js`
  - Lazy SSH drawer inside file sessions (`Ctrl+J`) sharing the same SSH tunnel
  - Split view (side-by-side terminals), local PowerShell / WSL tabs
  - Reusable command snippets with multi-execution and variables (`{host}`, `{user}`, `{path}`)
  - Local port forwarding tunnels (`-L`)
  - Ed25519 SSH key generator, keychain, and one-click deploy to `~/.ssh/authorized_keys`
  - One-click `~/.ssh/config` import and exportable audit log
- **Security & Customization**
  - Encrypted local vault (`Argon2id` + `XChaCha20-Poly1305`) with optional master password lock screen and vault export/import
  - Strict `known_hosts` SHA-256 fingerprint verification
  - 8 semantic themes with live multi-window synchronization
  - System tray support and built-in GitHub Releases updater

## Installation

Download the latest Windows installer (`LucidFS_*_x64-setup.exe`) from the [Releases](https://github.com/anthonylsc888/LucidFS/releases) page.

## Build from Source

### Prerequisites

- [Node.js](https://nodejs.org/) 20+
- [Rust](https://www.rust-lang.org/tools/install) (stable, MSVC toolchain on Windows)
- Visual Studio Build Tools 2022 (C++ Desktop workload)
- WebView2 Runtime (pre-installed on Windows 10/11)

### Commands

```bash
npm install
npm run tauri dev
```

To build the production Windows installer:

```bash
npm run tauri build
```

The installer will be generated in `target/release/bundle/nsis/`.

## Project Structure

```
crates/
  lucidfs-core/     Core VFS traits, types, and path safety checks
  lucidfs-engine/   Transfer engine, sync planner, metrics
  lucidfs-sftp/     Pipelined SFTP/SSH backend & known_hosts store
  lucidfs-ftp/      FTP / FTPS backend
  lucidfs-cloud/    S3 (SigV4) & WebDAV backends
  lucidfs-local/    Local Windows filesystem backend
  lucidfs-vault/    Encrypted credential vault
src/                React 19 + TypeScript + Tailwind v4 frontend
src-tauri/          Tauri v2 desktop shell & IPC commands
```

## License

Released under the [MIT License](LICENSE).
