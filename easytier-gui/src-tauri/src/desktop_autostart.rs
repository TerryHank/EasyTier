//! Windows GUI logon startup. Core CLI argument handling remains independent.
pub const AUTOSTART_ARG: &str = "--autostart";

pub fn is_gui_launch(args: &[String]) -> bool {
    args.is_empty()
        || (cfg!(target_os = "windows") && args.len() == 1 && args[0] == AUTOSTART_ARG)
}

pub fn is_autostart() -> bool {
    let args: Vec<String> = std::env::args().skip(1).collect();
    cfg!(target_os = "windows") && args.len() == 1 && args[0] == AUTOSTART_ARG
}

#[cfg(target_os = "windows")]
pub fn configure(action: &str) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::Command;

    let windows = PathBuf::from(std::env::var_os("SystemRoot").ok_or("SystemRoot is missing")?);
    let relative = "WindowsPowerShell/v1.0/powershell.exe";
    let native = windows.join("Sysnative").join(relative);
    let powershell = if native.is_file() {
        native
    } else {
        windows.join("System32").join(relative)
    };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let output = Command::new(powershell)
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
            include_str!("desktop_autostart.ps1")])
        .env("EASYTIER_AUTOSTART_ACTION", action)
        .env("EASYTIER_AUTOSTART_EXE", exe)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| format!("Could not configure Windows logon startup: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    match String::from_utf8_lossy(&output.stdout).trim() {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err("Windows returned an invalid autostart status".to_string()),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn configure(_action: &str) -> Result<bool, String> {
    Err("Native silent logon startup is available on Windows".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn ordinary_launch_remains_gui() {
        assert!(is_gui_launch(&[]));
    }

    #[test]
    fn only_exact_windows_autostart_is_gui() {
        assert_eq!(is_gui_launch(&args(&["--autostart"])), cfg!(target_os = "windows"));
        assert!(!is_gui_launch(&args(&["--autostart", "--help"])));
        assert!(!is_gui_launch(&args(&["--autostart=1"])));
    }

    #[test]
    fn core_arguments_remain_cli() {
        for values in [&["--help"][..], &["--version"][..], &["--config-dir", "configs"][..],
            &["--daemon"][..], &["--network-name", "--autostart"][..]] {
            assert!(!is_gui_launch(&args(values)));
        }
    }
}
