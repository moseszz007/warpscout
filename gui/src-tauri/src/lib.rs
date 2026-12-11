use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hide(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

#[derive(Default)]
struct ScanState {
    child: Mutex<Option<Child>>,
}

#[derive(Default)]
struct RegisterState {
    running: Mutex<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOptions {
    #[serde(default = "default_proto")]
    proto: String,
    #[serde(default)]
    tun: bool,
    #[serde(default)]
    speed: bool,
    #[serde(default)]
    ipv6: bool,
    #[serde(default)]
    full: bool,
    #[serde(default = "default_sample")]
    sample: i32,
    #[serde(default = "default_timeout")]
    timeout: i32,
    #[serde(default = "default_jobs")]
    jobs: i32,
    #[serde(default)]
    i1: String,
    #[serde(default)]
    sni: String,
    #[serde(default)]
    nodes: String,
    #[serde(default)]
    countries: String,
    #[serde(default)]
    exclude_nodes: String,
    #[serde(default)]
    target: String,
}

fn default_proto() -> String { "awg".into() }
fn default_sample() -> i32 { 5 }
fn default_timeout() -> i32 { 2 }
fn default_jobs() -> i32 { 10 }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    gui: String,
    warpscout: String,
    account: bool,
    account_path: String,
    dir: String,
}

static PORTABLE: OnceLock<Option<PathBuf>> = OnceLock::new();

/// A portable copy is recognised by `portable.txt` next to the exe. Its account, engine and WebView2 data stay in that
/// folder instead of `%LOCALAPPDATA%`, so the whole thing can live on a USB stick.
fn portable_dir() -> Option<&'static PathBuf> {
    PORTABLE
        .get_or_init(|| {
            let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
            dir.join("portable.txt").is_file().then_some(dir)
        })
        .as_ref()
}

fn local_dir() -> PathBuf {
    if let Some(dir) = portable_dir() {
        return dir.clone();
    }
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("WarpScout")
}

fn account_path() -> PathBuf {
    local_dir().join("warpscout-account.json")
}

fn resource_candidates(app: &AppHandle) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if let Ok(rd) = app.path().resource_dir() {
        v.push(rd.join("resources").join("warpscout.exe"));
        v.push(rd.join("warpscout.exe"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(p) = exe.parent() {
            v.push(p.join("resources").join("warpscout.exe"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        v.push(cwd.join("resources").join("warpscout.exe"));
        v.push(cwd.join("src-tauri").join("resources").join("warpscout.exe"));
        v.push(cwd.join("gui").join("src-tauri").join("resources").join("warpscout.exe"));
    }
    v
}

fn normalized(path: &Path) -> String {
    let s = path.to_string_lossy().to_lowercase();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

/// The scanner engine lives in `bin\` so a portable exe called `WarpScout.exe` is never mistaken for
/// `warpscout.exe` (Windows filenames are case-insensitive).
fn engine_path() -> PathBuf {
    local_dir().join("bin").join("warpscout.exe")
}

fn ensure_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let dst = engine_path();
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Не удалось создать {}: {e}", parent.display()))?;
    }
    let own = std::env::current_exe().ok().map(|p| normalized(&p));
    let src = resource_candidates(app).into_iter().find(|p| {
        p.is_file()
            && match &own {
                Some(o) => *o != normalized(p),
                None => true,
            }
    });
    if let Some(src) = src {
        let needs_copy = match (std::fs::metadata(&dst), std::fs::metadata(&src)) {
            (Ok(a), Ok(b)) => a.len() != b.len(),
            (Err(_), _) => true,
            _ => false,
        };
        if needs_copy {
            std::fs::copy(&src, &dst)
                .map_err(|e| format!("Не удалось установить warpscout: {e}"))?;
        }
    }
    if dst.is_file() {
        Ok(dst)
    } else {
        Err("warpscout.exe не найден рядом с приложением. Переустановите WarpScout.".into())
    }
}

fn version_of(exe: &Path) -> Option<String> {
    let mut cmd = Command::new(exe);
    cmd.arg("version").stdout(Stdio::piped()).stderr(Stdio::null());
    hide(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    Some(text.lines().next().unwrap_or("").trim().to_string())
}

#[tauri::command]
fn app_info(app: AppHandle) -> AppInfo {
    let dir = local_dir();
    let _ = std::fs::create_dir_all(&dir);
    let warpscout = ensure_binary(&app)
        .ok()
        .and_then(|exe| version_of(&exe))
        .unwrap_or_default();
    AppInfo {
        gui: env!("CARGO_PKG_VERSION").into(),
        warpscout,
        account: account_path().is_file(),
        account_path: account_path().to_string_lossy().into_owned(),
        dir: dir.to_string_lossy().into_owned(),
    }
}

fn scan_args(o: &ScanOptions) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "scan".into(),
        "-p".into(),
        o.proto.clone(),
        "-stream-json".into(),
        "-no-report".into(),
    ];
    if o.tun { a.push("-P".into()); }
    if o.speed { a.push("-speed".into()); }
    if o.ipv6 { a.push("-6".into()); }
    if o.full { a.push("-f".into()); }
    a.push("-n".into());
    a.push(o.sample.clamp(1, 20).to_string());
    a.push("-t".into());
    a.push(o.timeout.clamp(1, 10).to_string());
    a.push("-jt".into());
    a.push(o.jobs.clamp(1, 30).to_string());
    if !o.i1.is_empty() && o.proto.starts_with("awg") {
        a.push("-gen-i1".into());
        a.push(o.i1.clone());
    }
    if !o.sni.is_empty() && o.proto.starts_with("masque") {
        a.push("-masque-sni".into());
        a.push(o.sni.clone());
    }
    if !o.nodes.trim().is_empty() {
        a.push("-node".into());
        a.push(o.nodes.trim().into());
    }
    if !o.countries.trim().is_empty() {
        a.push("-country".into());
        a.push(o.countries.trim().into());
    }
    if !o.exclude_nodes.trim().is_empty() {
        a.push("-exclude-node".into());
        a.push(o.exclude_nodes.trim().into());
    }
    if !o.target.trim().is_empty() {
        a.push("-target".into());
        a.push(o.target.trim().into());
    }
    a
}

fn spawn_monitor(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(200));
        let st = app.state::<ScanState>();
        let mut guard = match st.child.lock() {
            Ok(g) => g,
            Err(_) => break,
        };
        let code = match guard.as_mut() {
            None => break,
            Some(child) => match child.try_wait() {
                Ok(Some(status)) => Some(status.code().unwrap_or(-1)),
                Ok(None) => None,
                Err(_) => Some(-1),
            },
        };
        if let Some(code) = code {
            *guard = None;
            drop(guard);
            let _ = app.emit("scan-done", serde_json::json!({ "code": code }));
            break;
        }
    });
}

#[tauri::command]
fn start_scan(app: AppHandle, state: State<ScanState>, opts: ScanOptions) -> Result<(), String> {
    let mut guard = state.child.lock().map_err(|_| "Состояние занято".to_string())?;
    if guard.is_some() {
        return Err("Сканирование уже идёт".into());
    }
    let exe = ensure_binary(&app)?;
    if !account_path().is_file() {
        return Err("Сначала создайте аккаунт WARP".into());
    }
    let args = scan_args(&opts);
    let mut cmd = Command::new(&exe);
    cmd.args(&args)
        .current_dir(local_dir())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Не удалось запустить warpscout: {e}"))?;
    let out = child.stdout.take();
    let err = child.stderr.take();
    *guard = Some(child);
    drop(guard);

    if let Some(out) = out {
        let app2 = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                match serde_json::from_str::<serde_json::Value>(&line) {
                    Ok(v) => {
                        let _ = app2.emit("scan-event", v);
                    }
                    Err(_) => {
                        let _ = app2.emit("scan-log", line);
                    }
                }
            }
        });
    }
    if let Some(err) = err {
        let app2 = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = app2.emit("scan-log", line);
            }
        });
    }
    spawn_monitor(app.clone());
    Ok(())
}

#[tauri::command]
fn cancel_scan(state: State<ScanState>) -> Result<(), String> {
    if let Some(mut child) = state
        .child
        .lock()
        .map_err(|_| "Состояние занято".to_string())?
        .take()
    {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

#[tauri::command]
fn register(app: AppHandle, state: State<RegisterState>) -> Result<(), String> {
    let mut running = state.running.lock().map_err(|_| "Состояние занято".to_string())?;
    if *running {
        return Err("Регистрация уже идёт".into());
    }
    *running = true;
    drop(running);

    let exe = ensure_binary(&app)?;
    let mut cmd = Command::new(&exe);
    cmd.arg("register")
        .current_dir(local_dir())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Не удалось запустить warpscout register: {e}"))?;
    let out = child.stdout.take();
    let err = child.stderr.take();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let a1 = app2.clone();
        let h1 = std::thread::spawn(move || {
            if let Some(out) = out {
                for line in BufReader::new(out).lines().map_while(Result::ok) {
                    let _ = a1.emit("register-log", line);
                }
            }
        });
        let a2 = app2.clone();
        let h2 = std::thread::spawn(move || {
            if let Some(err) = err {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    let _ = a2.emit("register-log", line);
                }
            }
        });
        let status = child.wait();
        let _ = h1.join();
        let _ = h2.join();
        let success = status.map(|s| s.success()).unwrap_or(false);
        let message = if success {
            String::new()
        } else {
            "warpscout register завершился с ошибкой — смотрите лог".to_string()
        };
        let _ = app2.emit(
            "register-done",
            serde_json::json!({ "success": success, "message": message }),
        );
        clear_registering(&app2);
    });
    Ok(())
}

fn clear_registering(app: &AppHandle) {
    let st = app.state::<RegisterState>();
    if let Ok(mut r) = st.running.lock() {
        *r = false;
    };
}

#[tauri::command]
fn save_config(
    app: AppHandle,
    opts: ScanOptions,
    endpoint: String,
    ip: String,
    port: u16,
    format: String,
) -> Result<String, String> {
    let _ = endpoint;
    let exe = ensure_binary(&app)?;
    if !account_path().is_file() {
        return Err("Сначала создайте аккаунт WARP".into());
    }
    let mut args: Vec<String> = vec![
        "scan".into(),
        "-p".into(),
        opts.proto.clone(),
        "-target".into(),
        ip.clone(),
        "-port".into(),
        port.to_string(),
        "-conf".into(),
        "-".into(),
        "-conf-type".into(),
        format.clone(),
        "-no-report".into(),
        "-n".into(),
        "1".into(),
        "-t".into(),
        "5".into(),
    ];
    if !opts.i1.is_empty() && opts.proto.starts_with("awg") {
        args.push("-gen-i1".into());
        args.push(opts.i1.clone());
    }
    if !opts.sni.is_empty() && opts.proto.starts_with("masque") {
        args.push("-masque-sni".into());
        args.push(opts.sni.clone());
    }
    let mut cmd = Command::new(&exe);
    cmd.args(&args)
        .current_dir(local_dir())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Не удалось запустить warpscout: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "warpscout не смог собрать конфиг: {}",
            err.trim().lines().last().unwrap_or("неизвестная ошибка")
        ));
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if text.trim().is_empty() {
        return Err(format!(
            "Пустой конфиг. {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(text)
}

#[tauri::command]
fn pick_save_path(default_name: String) -> Option<String> {
    rfd::FileDialog::new()
        .set_file_name(&default_name)
        .save_file()
        .map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| format!("Не удалось записать файл: {e}"))
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let mut cmd = Command::new("explorer.exe");
    if p.is_file() {
        cmd.arg(format!("/select,{}", p.display()));
    } else {
        cmd.arg(&p);
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Не удалось открыть проводник: {e}"))
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(dir) = portable_dir() {
        let data = dir.join("data").join("webview2");
        let _ = std::fs::create_dir_all(&data);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &data);
    }
    tauri::Builder::default()
        .manage(ScanState::default())
        .manage(RegisterState::default())
        .invoke_handler(tauri::generate_handler![
            app_info,
            start_scan,
            cancel_scan,
            register,
            save_config,
            pick_save_path,
            write_text_file,
            open_path,
            open_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running WarpScout");
}
