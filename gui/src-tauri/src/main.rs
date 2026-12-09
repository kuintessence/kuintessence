// Prevent a second console window in Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::{Manager, RunEvent, State, WebviewWindow};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::watch;
use uuid::Uuid;

type LocalPort = Option<Result<u16, String>>;

#[tauri::command]
async fn local_port(
    window: WebviewWindow,
    result: State<'_, watch::Receiver<LocalPort>>,
) -> Result<u16, String> {
    let url = window.url().map_err(|e| e.to_string())?;
    let launcher = matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None)
    );
    if !launcher {
        return Err("Only the desktop launcher can request the local port.".into());
    }

    let mut result = result.inner().clone();
    let value = result
        .wait_for(Option::is_some)
        .await
        .map_err(|e| e.to_string())?;
    value
        .clone()
        .ok_or_else(|| "Missing local port.".to_string())?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![local_port])
        .setup(|app| {
            let (status, result) = watch::channel::<LocalPort>(None);
            app.manage(result);
            let sidecar = app.shell().sidecar("kq").and_then(|command| {
                command
                    .args([
                        "gui",
                        "serve",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        "auto",
                        "--print-port",
                    ])
                    .env("KQ_GUI_TOKEN", Uuid::new_v4().to_string())
                    .kill_on_drop(true)
                    .spawn()
            });
            match sidecar {
                Ok((mut events, child)) => {
                    app.manage(Mutex::new(Some(child)));
                    tauri::async_runtime::spawn(async move {
                        while let Some(event) = events.recv().await {
                            match event {
                                CommandEvent::Stdout(bytes) => {
                                    if let Some(port) = std::str::from_utf8(&bytes)
                                        .ok()
                                        .and_then(|line| line.trim().strip_prefix("KQ_GUI_PORT="))
                                        .and_then(|text| text.parse::<u16>().ok())
                                        .filter(|port| *port != 0)
                                    {
                                        status.send_replace(Some(Ok(port)));
                                    }
                                }
                                CommandEvent::Terminated(_) => break,
                                _ => {}
                            }
                        }
                        status.send_replace(Some(Err("Local scheduler unavailable".into())));
                    });
                }
                Err(error) => {
                    status.send_replace(Some(Err(error.to_string())));
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build the Kuintessence desktop application")
        .run(|app, event| {
            if !matches!(event, RunEvent::Exit) {
                return;
            }
            let child = app
                .try_state::<Mutex<Option<CommandChild>>>()
                .and_then(|state| state.lock().ok()?.take());
            if let Some(child) = child {
                if let Err(error) = child.kill() {
                    eprintln!("Failed to stop the local GUI service: {error}");
                }
            }
        });
}
