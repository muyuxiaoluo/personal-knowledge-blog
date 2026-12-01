use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, PhysicalPosition, WebviewWindow};

const PET_W: f64 = 126.;
const PET_H: f64 = 150.;
const GAP: f64 = 12.;
const MARGIN: f64 = 6.;
const PANEL_MAX: (f64, f64) = (350., 466.);
const HOME: (f64, f64) = (286., 167.);
const SMALLTALK: (f64, f64) = (176., 60.);
const HEARTBEAT_BUBBLE: (f64, f64) = (248., 84.);

#[cfg(windows)]
const CANVAS: (f64, f64) = (
    PET_W + GAP + PANEL_MAX.0 + MARGIN * 2.,
    PANEL_MAX.1 + MARGIN * 2.,
);

pub(super) fn initial_size() -> (f64, f64) {
    #[cfg(windows)]
    return CANVAS;
    #[cfg(not(windows))]
    (PET_W, PET_H)
}

pub(super) fn initialize(pet: &WebviewWindow) {
    let stage = pet.state::<PetStage>();
    if let Ok(mut scene) = stage.scene.lock() {
        *scene = Scene::default();
    }
    stage.set_visible(false);
    let app = pet.app_handle().clone();
    pet.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            app.state::<PetStage>().set_visible(false);
        }
    });
    #[cfg(windows)]
    if let Ok(hwnd) = pet.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE,
            DWMWCP_DONOTROUND,
        };
        let hwnd = HWND(hwnd.0);
        let border = 0xfffffffeu32;
        unsafe {
            let _ =
                DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, (&border as *const u32).cast(), 4);
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&DWMWCP_DONOTROUND as *const _ as *const u32).cast(),
                4,
            );
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Layout {
    pet_x: f64,
    pet_y: f64,
    bubble_x: f64,
    bubble_y: f64,
    bubble_width: f64,
    bubble_height: f64,
    tail_y: f64,
    bubble_left: bool,
}

struct Scene {
    placed: bool,
    sleeping: bool,
    expanded: bool,
    speech: bool,
    speech_interactive: bool,
    #[cfg(windows)]
    ignore_cursor: bool,
    layout: Layout,
    #[cfg(windows)]
    canvas: Option<Canvas>,
    idle_index: usize,
    next_idle: Instant,
    next_mood_check: Instant,
    context: Option<usize>,
    mood: &'static str,
    mood_until: Instant,
    busy: bool,
    reduced_motion: bool,
}
impl Default for Scene {
    fn default() -> Self {
        let now = Instant::now();
        Self {
            placed: false,
            sleeping: true,
            expanded: false,
            speech: false,
            speech_interactive: false,
            #[cfg(windows)]
            ignore_cursor: false,
            layout: Layout::default(),
            #[cfg(windows)]
            canvas: None,
            idle_index: 0,
            next_idle: now + Duration::from_secs(10),
            next_mood_check: now,
            context: None,
            mood: "idle",
            mood_until: now,
            busy: false,
            reduced_motion: false,
        }
    }
}
#[derive(Default)]
pub(crate) struct PetStage {
    scene: Mutex<Scene>,
    visible: AtomicBool,
    visibility_changed: tokio::sync::Notify,
}

impl PetStage {
    pub(crate) fn is_visible(&self) -> bool {
        self.visible.load(Ordering::Acquire)
    }

    pub(crate) fn blocks_heartbeat(&self) -> bool {
        self.scene.lock().map_or(true, |scene| scene.expanded || scene.busy)
    }

    fn set_visible(&self, visible: bool) {
        if self.visible.swap(visible, Ordering::AcqRel) != visible {
            self.visibility_changed.notify_one();
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Presentation {
    expanded: bool,
    speech: bool,
    speech_interactive: bool,
    sleeping: bool,
    layout: Layout,
    direction: i32,
    walking: bool,
    mood: &'static str,
}

impl Scene {
    fn presentation(&self) -> Presentation {
        Presentation {
            expanded: self.expanded,
            speech: self.speech,
            speech_interactive: self.speech_interactive,
            sleeping: self.sleeping,
            layout: self.layout,
            direction: 1,
            walking: false,
            mood: self.mood,
        }
    }
    fn emit(&self, pet: &WebviewWindow) {
        let _ = pet.emit("asaba-stage", self.presentation());
    }
    fn reset_idle(&mut self) {
        self.next_idle = Instant::now() + Duration::from_secs(30);
    }

    fn bubble_size(&self) -> Option<(f64, f64)> {
        if self.expanded {
            Some((self.layout.bubble_width, self.layout.bubble_height))
        } else {
            self.speech.then_some(if self.speech_interactive {
                HEARTBEAT_BUBBLE
            } else {
                SMALLTALK
            })
        }
    }
}

#[derive(Clone, Copy)]
struct Area {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
}

#[cfg(windows)]
#[derive(Clone, Copy)]
struct Canvas {
    origin: PhysicalPosition<i32>,
    scale: f64,
    layout_area: Area,
    anchor: (f64, f64),
}

#[cfg(windows)]
fn fit_canvas(anchor: (f64, f64), work: Area, scale: f64) -> Result<Canvas, String> {
    if !valid_scale(scale) || !valid_area(work) || !anchor.0.is_finite() || !anchor.1.is_finite() {
        return Err("桌宠工作区暂不可用。".into());
    }
    let right = work.left + work.width;
    let bottom = work.top + work.height;
    let width = CANVAS.0.min(work.width);
    let height = CANVAS.1.min(work.height);
    let px = anchor.0.clamp(work.left, (right - PET_W).max(work.left));
    let py = anchor.1.clamp(work.top, (bottom - PET_H).max(work.top));
    let left_room = px - work.left;
    let right_room = right - px - PET_W;
    let left = if left_room >= PANEL_MAX.0 + GAP + MARGIN || left_room >= right_room {
        px + PET_W + MARGIN - width
    } else {
        px - MARGIN
    }
    .clamp(work.left, (right - width).max(work.left));
    let top = (py + PET_H + MARGIN - height).clamp(work.top, (bottom - height).max(work.top));
    let origin = physical_origin((left, top), scale);
    Ok(Canvas {
        origin,
        scale,
        layout_area: Area {
            left: 0.,
            top: 0.,
            width,
            height,
        },
        anchor: (px - origin.x as f64 / scale, py - origin.y as f64 / scale),
    })
}

fn valid_scale(scale: f64) -> bool {
    scale.is_finite() && scale > 0.
}

fn valid_area(work: Area) -> bool {
    work.left.is_finite()
        && work.top.is_finite()
        && work.width > 0.
        && work.height > 0.
        && (work.left + work.width).is_finite()
        && (work.top + work.height).is_finite()
}

#[cfg(windows)]
impl Canvas {
    fn layout(self, bubble: Option<(f64, f64)>, speech: bool) -> Layout {
        let (origin, _, mut layout) = place(self.anchor, self.layout_area, bubble, speech);
        layout.pet_x += origin.0;
        layout.pet_y += origin.1;
        layout.bubble_x += origin.0;
        layout.bubble_y += origin.1;
        layout
    }
}

fn place(
    anchor: (f64, f64),
    area: Area,
    bubble: Option<(f64, f64)>,
    speech: bool,
) -> ((f64, f64), (f64, f64), Layout) {
    let right = area.left + area.width;
    let bottom = area.top + area.height;
    let px = anchor.0.clamp(area.left, (right - PET_W).max(area.left));
    let py = anchor.1.clamp(area.top, (bottom - PET_H).max(area.top));
    let Some((width, height)) = bubble else {
        return ((px, py), (PET_W, PET_H), Layout::default());
    };
    let left_room = px - area.left;
    let right_room = right - px - PET_W;
    let left = left_room >= width + GAP || left_room >= right_room;
    let bx = if left {
        px - width - GAP
    } else {
        px + PET_W + GAP
    }
    .clamp(area.left, (right - width).max(area.left));
    let by = (if speech { py + 8. } else { py + PET_H - height })
        .clamp(area.top, (bottom - height).max(area.top));
    let wx = px.min((bx - MARGIN).max(area.left));
    let wy = py.min((by - MARGIN).max(area.top));
    (
        (wx, wy),
        (
            (px + PET_W).max((bx + width + MARGIN).min(right)) - wx,
            (py + PET_H).max((by + height + MARGIN).min(bottom)) - wy,
        ),
        Layout {
            pet_x: px - wx,
            pet_y: py - wy,
            bubble_x: bx - wx,
            bubble_y: by - wy,
            bubble_width: width,
            bubble_height: height,
            bubble_left: left,
            tail_y: (py + PET_H * if speech { 0.32 } else { 0.52 } - by)
                .clamp(19., (height - 19.).max(19.)),
        },
    )
}

fn physical_origin((x, y): (f64, f64), scale: f64) -> PhysicalPosition<i32> {
    PhysicalPosition::new((x * scale).round() as i32, (y * scale).round() as i32)
}

fn position(
    pet: &WebviewWindow,
    scene: &mut Scene,
    bubble: Option<(f64, f64)>,
) -> Result<(), String> {
    let current = pet.outer_position().map_err(|error| error.to_string())?;
    let previous_scale = pet.scale_factor().map_err(|error| error.to_string())?;
    if !valid_scale(previous_scale) {
        return Err("桌宠窗口缩放比例暂不可用。".into());
    }
    let previous_x = current.x as f64 + scene.layout.pet_x * previous_scale;
    let previous_y = current.y as f64 + scene.layout.pet_y * previous_scale;
    let monitor = if scene.placed {
        pet.monitor_from_point(
            previous_x + PET_W * previous_scale / 2.,
            previous_y + PET_H * previous_scale / 2.,
        )
    } else {
        pet.cursor_position()
            .and_then(|cursor| pet.monitor_from_point(cursor.x, cursor.y))
    }
    .map_err(|error| error.to_string())?
    .or(pet.primary_monitor().map_err(|error| error.to_string())?)
    .ok_or("找不到浅羽所在的屏幕。")?;
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    if !valid_scale(scale) || work.size.width == 0 || work.size.height == 0 {
        return Err("桌宠工作区暂不可用。".into());
    }
    let area = Area {
        left: work.position.x as f64 / scale,
        top: work.position.y as f64 / scale,
        width: work.size.width as f64 / scale,
        height: work.size.height as f64 / scale,
    };
    if !valid_area(area) {
        return Err("桌宠工作区暂不可用。".into());
    }
    let anchor = if scene.placed {
        (previous_x / scale, previous_y / scale)
    } else {
        (
            area.left + area.width - PET_W - 18.,
            area.top + area.height - PET_H - 14.,
        )
    };
    #[cfg(windows)]
    let (origin, layout, canvas) = {
        let canvas = fit_canvas(anchor, area, scale)?;
        (canvas.origin, canvas.layout(bubble, scene.speech), canvas)
    };
    #[cfg(not(windows))]
    let (origin, layout) = {
        let (origin, size, layout) = place(anchor, area, bubble, scene.speech);
        let dimensions = tauri::PhysicalSize::new(
            (size.0 * scale).round() as u32,
            (size.1 * scale).round() as u32,
        );
        if pet.inner_size().ok() != Some(dimensions) {
            pet.set_size(dimensions)
                .map_err(|error| error.to_string())?;
        }
        (physical_origin(origin, scale), layout)
    };
    if current != origin {
        pet.set_position(origin)
            .map_err(|error| error.to_string())?;
    }
    #[cfg(windows)]
    {
        scene.canvas = Some(canvas);
    }
    scene.layout = layout;
    scene.placed = true;
    Ok(())
}

fn reflow(
    pet: &WebviewWindow,
    scene: &mut Scene,
    bubble: Option<(f64, f64)>,
) -> Result<(), String> {
    #[cfg(windows)]
    if let Some(canvas) = scene.canvas {
        scene.layout = canvas.layout(bubble, scene.speech);
        return Ok(());
    }
    position(pet, scene, bubble)
}

pub(super) fn show(
    pet: WebviewWindow,
    expanded: bool,
    visible: bool,
    dictate: bool,
) -> Result<(), String> {
    let app = pet.app_handle().clone();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let stage = handle.state::<PetStage>();
        let Ok(mut scene) = stage.scene.lock() else {
            return;
        };
        let change = scene.expanded != expanded || !scene.placed || scene.speech;
        scene.expanded = expanded;
        scene.speech = false;
        scene.speech_interactive = false;
        scene.reset_idle();
        if change {
            let _ = reflow(&pet, &mut scene, expanded.then_some(HOME));
        }
        let visibility_result = if visible {
            #[cfg(windows)]
            crate::developer_mode::record(if expanded {
                "pet_expanded"
            } else {
                "pet_shown"
            });
            let result = pet.show();
            if expanded && result.is_ok() {
                let _ = pet.set_focus();
            }
            result
        } else {
            #[cfg(windows)]
            crate::developer_mode::record("pet_hidden");
            pet.hide()
        };
        let actual = pet
            .is_visible()
            .unwrap_or_else(|_| if visibility_result.is_ok() { visible } else { stage.is_visible() });
        if actual && scene.sleeping && stage.is_visible() {
            stage.visibility_changed.notify_one();
        }
        stage.set_visible(actual);
        scene.sleeping = !actual;
        let _ = handle.emit_to("main", "companion-visibility", actual);
        scene.emit(&pet);
        if dictate {
            let _ = pet.emit("asaba-voice-shortcut", ());
        }
    })
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn asaba_stage(
    window: WebviewWindow,
    width: Option<f64>,
    height: Option<f64>,
    busy: Option<bool>,
    reduced_motion: Option<bool>,
    speech: Option<bool>,
    speech_interactive: Option<bool>,
) -> Result<Presentation, String> {
    super::asaba::pet_window(&window)?;
    let app = window.app_handle().clone();
    let handle = app.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = (|| {
            let stage = handle.state::<PetStage>();
            let mut scene = stage.scene.lock().map_err(|_| "浅羽状态暂不可用。")?;
            if let Some(busy) = busy {
                scene.busy = busy;
            }
            if let Some(reduced) = reduced_motion {
                scene.reduced_motion = reduced;
            }
            if scene.busy || scene.reduced_motion {
                scene.reset_idle();
            }
            let speech = speech.unwrap_or(scene.speech)
                && !scene.expanded && stage.is_visible() && !scene.busy;
            let interactive = speech && speech_interactive.unwrap_or(scene.speech_interactive);
            if (speech, interactive) != (scene.speech, scene.speech_interactive) {
                scene.speech = speech;
                scene.speech_interactive = interactive;
                if scene.placed {
                    let size = scene.bubble_size();
                    reflow(&window, &mut scene, size)?;
                }
            }
            if let (true, Some(width), Some(height)) = (scene.expanded, width, height) {
                if width.is_finite() && height.is_finite() {
                    reflow(
                        &window,
                        &mut scene,
                        Some((
                            width.clamp(180., PANEL_MAX.0),
                            height.clamp(68., PANEL_MAX.1),
                        )),
                    )?;
                }
            }
            let presentation = scene.presentation();
            scene.emit(&window);
            Ok(presentation)
        })();
        let _ = send.send(result);
    })
    .map_err(|error| error.to_string())?;
    receive.await.map_err(|_| "浅羽窗口暂不可用。")?
}

#[cfg(windows)]
pub(crate) fn foreground_blocks_walk() -> bool {
    use windows_sys::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    let mut state = 0;
    (unsafe { SHQueryUserNotificationState(&mut state) >= 0 })
        && matches!(state, QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE)
}

#[cfg(windows)]
fn accepts_pointer(layout: Layout, expanded: bool, speech_interactive: bool, (x, y): (f64, f64)) -> bool {
    let over_pet = ((x - layout.pet_x - PET_W / 2.) / (PET_W * 0.47)).powi(2)
        + ((y - layout.pet_y - PET_H / 2.) / (PET_H * 0.52)).powi(2)
        <= 1.;
    let padding = if expanded { GAP } else { 0. };
    let over_panel = (expanded || speech_interactive)
        && x >= layout.bubble_x - padding
        && x <= layout.bubble_x + layout.bubble_width + padding
        && y >= layout.bubble_y
        && y <= layout.bubble_y + layout.bubble_height;
    over_pet || over_panel
}

#[cfg(windows)]
fn tick(app: &tauri::AppHandle, sleeping: bool) {
    let Some(pet) = app.get_webview_window("companion") else {
        return;
    };
    let stage = app.state::<PetStage>();
    let Ok(mut scene) = stage.scene.lock() else {
        return;
    };
    if !stage.is_visible() {
        return;
    }
    if scene.sleeping != sleeping {
        scene.sleeping = sleeping;
        scene.emit(&pet);
    }
    if sleeping {
        return;
    }
    if !scene.placed {
        let bubble = scene.bubble_size().or_else(|| scene.expanded.then_some(HOME));
        if position(&pet, &mut scene, bubble).is_err() {
            return;
        }
        scene.emit(&pet);
    }
    let now = Instant::now();
    if now >= scene.next_mood_check {
        scene.next_mood_check = now + Duration::from_secs(1);
        let mood = super::asaba::pet_context(app);
        if let Some((window, expression)) = mood {
            if scene.context != Some(window) {
                scene.context = Some(window);
                scene.mood = expression;
                scene.mood_until = now + Duration::from_secs(5);
                scene.emit(&pet);
            }
        } else {
            scene.context = None;
        }
        if scene.mood != "idle" && now >= scene.mood_until {
            scene.mood = "idle";
            scene.emit(&pet);
        }
    }
    let (Ok(mut origin), Ok(scale), Ok(cursor)) = (
        pet.outer_position(),
        pet.scale_factor(),
        pet.cursor_position(),
    ) else {
        return;
    };
    if !valid_scale(scale) {
        return;
    }
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    // Refit only after an actual move or DPI change so the panel can still fit
    // on either side of the character when dragging it between screen edges.
    if scene
        .canvas
        .is_some_and(|canvas| canvas.origin != origin || canvas.scale != scale)
    {
        if unsafe { GetAsyncKeyState(VK_LBUTTON as i32) } < 0 {
            return;
        }
        let bubble = scene.bubble_size();
        if position(&pet, &mut scene, bubble).is_ok() {
            scene.emit(&pet);
        }
        origin = pet.outer_position().unwrap_or(origin);
    }
    let point = (
        (cursor.x - origin.x as f64) / scale,
        (cursor.y - origin.y as f64) / scale,
    );
    let ignore = !accepts_pointer(scene.layout, scene.expanded, scene.speech_interactive, point);
    if scene.ignore_cursor != ignore {
        if pet.set_ignore_cursor_events(ignore).is_ok() {
            scene.ignore_cursor = ignore;
            crate::developer_mode::record(if ignore {
                "pet_click_through_on"
            } else {
                "pet_click_through_off"
            });
        }
    }
    if scene.expanded || scene.speech || scene.busy || scene.reduced_motion || !ignore {
        return;
    }
    if now < scene.next_idle {
        return;
    }
    scene.next_idle = now + Duration::from_secs(35);
    if foreground_blocks_walk() {
        return;
    }
    let moods = ["thinking", "blink", "stretch", "spin"];
    scene.mood = moods[scene.idle_index % moods.len()];
    scene.idle_index += 1;
    scene.mood_until = now + Duration::from_secs(if scene.mood == "blink" { 1 } else { 4 });
    scene.emit(&pet);
}

#[cfg(windows)]
const IDLE_POLL: Duration = Duration::from_millis(750);

#[cfg(windows)]
fn poll_delay(visible: bool, available: bool, idle_seconds: u32) -> Option<Duration> {
    visible.then_some(if available && idle_seconds < 30 {
        Duration::from_millis(75)
    } else {
        IDLE_POLL
    })
}

pub(crate) fn start(app: tauri::AppHandle) {
    #[cfg(windows)]
    tauri::async_runtime::spawn(async move {
        use crate::work_observer_screen::{desktop_available, input_idle_seconds};

        let app = std::sync::Arc::new(app);
        let stage = app.state::<PetStage>();
        let mut desktop = false;
        let mut next_desktop_check = Instant::now();
        let mut reported_sleeping = None;
        loop {
            while !stage.is_visible() {
                stage.visibility_changed.notified().await;
                next_desktop_check = Instant::now();
                reported_sleeping = None;
            }
            let now = Instant::now();
            if now >= next_desktop_check {
                desktop = desktop_available();
                next_desktop_check = now + IDLE_POLL;
            }
            let available = desktop;
            let Some(delay) = poll_delay(stage.is_visible(), available, input_idle_seconds()) else {
                continue;
            };
            let sleeping = delay == IDLE_POLL;
            if !sleeping || reported_sleeping != Some(sleeping) {
                let handle = app.clone();
                let (done, finished) = tokio::sync::oneshot::channel();
                if app
                    .run_on_main_thread(move || {
                        tick(&handle, sleeping);
                        let _ = done.send(());
                    })
                    .is_err()
                    || finished.await.is_err()
                {
                    break;
                }
                reported_sleeping = Some(sleeping);
            }
            if tokio::time::timeout(delay, stage.visibility_changed.notified())
                .await
                .is_ok()
            {
                next_desktop_check = Instant::now();
                reported_sleeping = None;
            }
        }
    });
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn fixed_canvas_rejects_invalid_monitor_geometry() {
        let work = Area {
            left: -1920.,
            top: 0.,
            width: 1920.,
            height: 1080.,
        };
        for scale in [0., -1., f64::NAN, f64::INFINITY] {
            assert!(fit_canvas((0., 0.), work, scale).is_err());
        }
        for work in [Area { width: 0., ..work }, Area { height: 0., ..work }] {
            assert!(fit_canvas((0., 0.), work, 1.).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn stage_waits_for_visibility_and_slows_only_while_inactive() {
        tauri::async_runtime::block_on(async {
            let stage = PetStage::default();
            assert_eq!(poll_delay(stage.is_visible(), true, 0), None);
            stage.set_visible(true);
            stage.visibility_changed.notified().await;
            assert_eq!(
                poll_delay(stage.is_visible(), true, 29),
                Some(Duration::from_millis(75))
            );
            assert_eq!(poll_delay(stage.is_visible(), true, 30), Some(IDLE_POLL));
            assert_eq!(poll_delay(stage.is_visible(), false, 0), Some(IDLE_POLL));
            stage.set_visible(false);
            stage.visibility_changed.notified().await;
            assert_eq!(poll_delay(stage.is_visible(), false, 30), None);
        });
    }

    #[test]
    fn bubble_keeps_character_anchor_and_switches_side_at_screen_edges() {
        let area = Area {
            left: -1200.,
            top: -100.,
            width: 1200.,
            height: 900.,
        };
        for (anchor, left) in [((-130., 640.), true), ((-1180., -90.), false)] {
            let (window, size, layout) = place(anchor, area, Some((320., 400.)), false);
            assert_eq!((window.0 + layout.pet_x, window.1 + layout.pet_y), anchor);
            assert_eq!(layout.bubble_left, left);
            assert!(window.0 >= area.left && window.1 >= area.top);
            assert!(window.0 + size.0 <= area.left + area.width);
            assert!(window.1 + size.1 <= area.top + area.height);
        }
    }

    #[test]
    fn passive_speech_preserves_anchor_and_stays_beside_the_head() {
        let area = Area {
            left: 0.,
            top: 0.,
            width: 1920.,
            height: 1080.,
        };
        for anchor in [(1780., 900.), (0., 0.)] {
            let (window, size, layout) = place(anchor, area, Some(SMALLTALK), true);
            assert_eq!((window.0 + layout.pet_x, window.1 + layout.pet_y), anchor);
            assert_eq!(window.1 + layout.bubble_y, anchor.1 + 8.);
            assert!(window.0 + size.0 <= area.width && window.1 + size.1 <= area.height);
            let (collapsed, _, _) = place(anchor, area, None, false);
            assert_eq!(collapsed, anchor);
        }
    }

    #[cfg(windows)]
    #[test]
    fn fixed_canvas_preserves_the_pet_anchor_and_fits_both_bubbles() {
        let area = Area {
            left: -1920.,
            top: 0.,
            width: 1920.,
            height: 1080.,
        };
        for (anchor, left) in [((-1920., 0.), false), ((-140., 920.), true)] {
            let canvas = fit_canvas(anchor, area, 1.25).unwrap();
            let origin = (
                canvas.origin.x as f64 / canvas.scale,
                canvas.origin.y as f64 / canvas.scale,
            );
            let hidden = canvas.layout(None, false);
            assert_eq!((origin.0 + hidden.pet_x, origin.1 + hidden.pet_y), anchor);
            let speech = canvas.layout(Some(SMALLTALK), true);
            let panel = canvas.layout(Some(PANEL_MAX), false);
            for layout in [speech, panel] {
                assert_eq!((layout.pet_x, layout.pet_y), (hidden.pet_x, hidden.pet_y));
                assert_eq!(layout.bubble_left, left);
                assert!(layout.bubble_x >= 0. && layout.bubble_x + layout.bubble_width <= CANVAS.0);
                assert!(
                    layout.bubble_y >= 0. && layout.bubble_y + layout.bubble_height <= CANVAS.1
                );
            }
            let pet = (hidden.pet_x + PET_W / 2., hidden.pet_y + PET_H / 2.);
            let panel_point = (panel.bubble_x + 12., panel.bubble_y + 12.);
            assert!(accepts_pointer(hidden, false, false, pet));
            assert!(accepts_pointer(panel, true, false, panel_point));
            assert!(!accepts_pointer(
                speech,
                false,
                false,
                (speech.bubble_x + 12., speech.bubble_y + 12.)
            ));
            assert!(!accepts_pointer(hidden, false, false, panel_point));
        }
    }

    #[cfg(windows)]
    #[test]
    fn accepts_pointer_only_for_interactive_collapsed_bubbles() {
        let layout = Layout {
            pet_x: 20., pet_y: 20., bubble_x: 180., bubble_y: 10.,
            bubble_width: HEARTBEAT_BUBBLE.0, bubble_height: HEARTBEAT_BUBBLE.1,
            ..Layout::default()
        };
        assert!(accepts_pointer(layout, false, true, (190., 20.)));
        assert!(!accepts_pointer(layout, false, false, (190., 20.)));
        assert!(!accepts_pointer(layout, false, true, (179., 20.)));
    }
}
