#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if app_lib::desktop_autostart::is_gui_launch(&args) {
        app_lib::run_gui()
    } else {
        app_lib::run_cli()
    }
}
