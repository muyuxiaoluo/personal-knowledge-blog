use serde::Serialize;
#[cfg(windows)]
use tauri::{Emitter, Manager};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapturedScreen {
    path: String,
    application: String,
    window_title: String,
    preview: String,
}

#[cfg(windows)]
mod windows_capture {
    use super::CapturedScreen;
    use crate::work_observer_screen::{activity, DesktopActivity};
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{fs, path::Path, time::Duration};

    static CAPTURE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn is_old_capture(path: &Path) -> bool {
        let generated = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("屏幕截图-")?.strip_suffix(".png"))
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok());
        generated
            && path.symlink_metadata().ok().is_some_and(|info| {
                info.is_file()
                    && info
                        .modified()
                        .ok()
                        .and_then(|time| time.elapsed().ok())
                        .is_some_and(|age| age > Duration::from_secs(24 * 60 * 60))
            })
    }

    pub(super) async fn capture(
        app: &tauri::AppHandle,
        source: Result<DesktopActivity, String>,
    ) -> Result<CapturedScreen, String> {
        let _guard = CAPTURE.try_lock().map_err(|_| "正在生成上一张截图。")?;
        let source = source?;
        let dir = crate::asaba::data_dir(app)?.join("temp-captures");
        tauri::async_runtime::spawn_blocking(move || {
            if !activity().available || !crate::asaba::alive(&source) {
                return Err("目标窗口已关闭，或桌面当前不可采集。".into());
            }
            let frame = crate::companion_capture::capture(source.window)
                .map_err(|_| "无法获取该窗口的画面。请确认目标窗口已打开，再按 Ctrl+Shift+A。")?;
            let bytes = frame.png()?;
            let preview = frame.thumbnail_png()?;
            fs::create_dir_all(&dir).map_err(|_| "无法创建本机截图目录。")?;
            for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
                let path = entry.path();
                if is_old_capture(&path) {
                    let _ = fs::remove_file(path);
                }
            }
            let path = dir.join(format!("屏幕截图-{}.png", uuid::Uuid::new_v4()));
            fs::write(&path, bytes).map_err(|_| "无法保存本机截图。")?;
            Ok(CapturedScreen {
                path: path.to_string_lossy().into_owned(),
                application: source.application,
                window_title: crate::asaba::window_title(&source.title),
                preview: format!("data:image/png;base64,{}", STANDARD.encode(preview)),
            })
        })
        .await
        .map_err(|_| "窗口截图任务未完成。")?
    }
}

#[tauri::command]
pub(crate) async fn asaba_capture_active_screen(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<CapturedScreen, String> {
    if window.label() != "main" {
        return Err("请在主窗口使用按需截图。".into());
    }
    #[cfg(windows)]
    return windows_capture::capture(&app, crate::asaba::capture_window(&app)).await;
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("按需截图目前支持 Windows。".into())
    }
}

pub(crate) fn register_capture_shortcut(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
        let _ = app
            .global_shortcut()
            .on_shortcut("CommandOrControl+Shift+A", |app, _, event| {
                if event.state() != ShortcutState::Pressed
                    || app.get_webview_window("main").is_none()
                {
                    return;
                }
                let source = crate::asaba::capture_window(app);
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let result = windows_capture::capture(&app, source).await;
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if crate::reveal_main_window(&handle).is_ok() {
                            let _ = handle.emit_to("main", "asaba-screen-draft", result);
                        }
                    });
                });
            });
    }
    #[cfg(not(windows))]
    let _ = app;
}
