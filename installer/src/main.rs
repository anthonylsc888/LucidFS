#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::Emitter;

#[derive(Serialize)]
struct InstallerInfo {
    default_dir: String,
    version: String,
    is_update: bool,
}

#[derive(Clone, Serialize)]
struct InstallProgress {
    step: String,
    percent: u8,
}

fn default_install_dir() -> String {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local)
            .join("LucidFS")
            .to_string_lossy()
            .to_string();
    }
    "C:\\LucidFS".to_string()
}

fn emit_progress(app: &tauri::AppHandle, step: &str, percent: u8) {
    let _ = app.emit(
        "install-progress",
        InstallProgress {
            step: step.to_string(),
            percent,
        },
    );
}

#[cfg(windows)]
fn create_shortcut(target: &Path, shortcut_path: &Path, description: &str) {
    use std::os::windows::process::CommandExt;
    let t = target.to_string_lossy().replace('\'', "''");
    let s = shortcut_path.to_string_lossy().replace('\'', "''");
    let wd = target
        .parent()
        .map(|p| p.to_string_lossy().replace('\'', "''"))
        .unwrap_or_default();
    let d = description.replace('\'', "''");
    let ps = format!(
        "$ws = New-Object -ComObject WScript.Shell; \
         $sc = $ws.CreateShortcut('{s}'); \
         $sc.TargetPath = '{t}'; \
         $sc.WorkingDirectory = '{wd}'; \
         $sc.IconLocation = '{t},0'; \
         $sc.Description = '{d}'; \
         $sc.Save()"
    );
    let _ = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps])
        .creation_flags(0x0800_0000)
        .output();
}

#[cfg(windows)]
fn register_uninstall(install_dir: &Path, exe_path: &Path, version: &str) {
    use std::os::windows::process::CommandExt;
    let uninst_bat = install_dir.join("uninstall.cmd");
    let bat_content = format!(
        "@echo off\r\n\
         taskkill /IM LucidFS.exe /F >nul 2>&1\r\n\
         reg delete \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LucidFS\" /f >nul 2>&1\r\n\
         del /Q \"%USERPROFILE%\\Desktop\\LucidFS.lnk\" >nul 2>&1\r\n\
         del /Q \"%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\LucidFS.lnk\" >nul 2>&1\r\n\
         start /b \"\" cmd /c \"timeout /t 1 /nobreak >nul & rmdir /s /q \"\"{}\"\"\"\r\n",
        install_dir.to_string_lossy()
    );
    let _ = std::fs::write(&uninst_bat, bat_content);

    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\LucidFS";
    let exe_str = exe_path.to_string_lossy().to_string();
    let dir_str = install_dir.to_string_lossy().to_string();
    let uninst_str = uninst_bat.to_string_lossy().to_string();

    for args in [
        vec!["add", key, "/v", "DisplayName", "/t", "REG_SZ", "/d", "LucidFS", "/f"],
        vec!["add", key, "/v", "DisplayVersion", "/t", "REG_SZ", "/d", version, "/f"],
        vec!["add", key, "/v", "Publisher", "/t", "REG_SZ", "/d", "LucidFS", "/f"],
        vec!["add", key, "/v", "InstallLocation", "/t", "REG_SZ", "/d", &dir_str, "/f"],
        vec!["add", key, "/v", "DisplayIcon", "/t", "REG_SZ", "/d", &exe_str, "/f"],
        vec!["add", key, "/v", "UninstallString", "/t", "REG_SZ", "/d", &uninst_str, "/f"],
    ] {
        let _ = std::process::Command::new("reg.exe")
            .args(&args)
            .creation_flags(0x0800_0000)
            .output();
    }
}

#[tauri::command]
fn get_installer_info() -> InstallerInfo {
    let default_dir = default_install_dir();
    let has_arg = std::env::args().any(|a| a == "--update");
    let already_installed = PathBuf::from(&default_dir).join("LucidFS.exe").exists();
    InstallerInfo {
        default_dir,
        version: env!("CARGO_PKG_VERSION").to_string(),
        is_update: has_arg || already_installed,
    }
}

#[tauri::command]
async fn run_install(
    app: tauri::AppHandle,
    install_dir: String,
    desktop_shortcut: bool,
    start_menu_shortcut: bool,
) -> Result<(), String> {
    let dir = PathBuf::from(install_dir.trim());
    if dir.as_os_str().is_empty() {
        return Err("Dossier d'installation invalide.".into());
    }

    emit_progress(&app, "Fermeture de LucidFS si ouvert…", 15);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/IM", "LucidFS.exe", "/F"])
            .creation_flags(0x0800_0000)
            .output();
    }

    emit_progress(&app, "Création du dossier…", 30);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Impossible de créer le dossier : {e}"))?;

    emit_progress(&app, "Extraction de LucidFS.exe…", 55);
    let payload_bytes: &[u8] = include_bytes!("../payload/LucidFS.exe");
    let exe_path = dir.join("LucidFS.exe");
    std::fs::write(&exe_path, payload_bytes)
        .map_err(|e| format!("Impossible d'écrire LucidFS.exe : {e}"))?;

    #[cfg(windows)]
    {
        if desktop_shortcut {
            emit_progress(&app, "Création du raccourci Bureau…", 72);
            if let Ok(profile) = std::env::var("USERPROFILE") {
                let lnk = PathBuf::from(profile).join("Desktop").join("LucidFS.lnk");
                create_shortcut(&exe_path, &lnk, "LucidFS — SFTP & SSH Client");
            }
        }

        if start_menu_shortcut {
            emit_progress(&app, "Ajout au Menu Démarrer…", 85);
            if let Ok(appdata) = std::env::var("APPDATA") {
                let lnk = PathBuf::from(appdata)
                    .join("Microsoft")
                    .join("Windows")
                    .join("Start Menu")
                    .join("Programs")
                    .join("LucidFS.lnk");
                create_shortcut(&exe_path, &lnk, "LucidFS — SFTP & SSH Client");
            }
        }

        emit_progress(&app, "Enregistrement Windows…", 94);
        register_uninstall(&dir, &exe_path, env!("CARGO_PKG_VERSION"));
    }

    emit_progress(&app, "Installation terminée", 100);
    Ok(())
}

#[tauri::command]
fn launch_installed_app(app: tauri::AppHandle, install_dir: String) -> Result<(), String> {
    let exe = PathBuf::from(install_dir.trim()).join("LucidFS.exe");
    if !exe.exists() {
        return Err("LucidFS.exe introuvable.".into());
    }
    std::process::Command::new(&exe)
        .spawn()
        .map_err(|e| format!("Impossible de lancer LucidFS : {e}"))?;
    app.exit(0);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_installer_info,
            run_install,
            launch_installed_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LucidFS Setup");
}
