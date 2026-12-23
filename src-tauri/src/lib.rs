//! نزّل — قلب التطبيق (Rust)
//!
//! - فحص أدوات التشغيل (yt-dlp + ffmpeg) وتثبيتها تلقائياً
//! - جلب معلومات الرابط (العنوان، القناة، المدة، الصورة المصغّرة)
//! - تنزيل المقاطع والأغاني مع بثّ التقدّم للواجهة وإمكانية الإلغاء

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, State};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const YTDLP_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
const FFMPEG_URL: &str = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";

/* ============================================================
   الأنواع
   ============================================================ */

struct AppState {
    tools_dir: PathBuf,
    pids: Arc<Mutex<HashMap<String, u32>>>,
    cancelled: Arc<Mutex<HashSet<String>>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ToolsStatus {
    yt_dlp: Option<String>,
    ffmpeg: Option<String>,
    yt_dlp_version: Option<String>,
    ffmpeg_version: Option<String>,
    tools_dir: String,
    download_dir: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaInfo {
    id: String,
    title: String,
    uploader: String,
    duration: f64,
    thumbnail: Option<String>,
    webpage_url: String,
    extractor: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DownloadRequest {
    id: String,
    url: String,
    kind: String,
    quality: String,
    audio_format: String,
    dir: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    id: String,
    status: String,
    percent: f64,
    speed: Option<String>,
    eta: Option<String>,
    total: Option<String>,
    file: Option<String>,
    error: Option<String>,
}

impl ProgressPayload {
    fn new(id: &str, status: &str, percent: f64) -> Self {
        Self {
            id: id.to_string(),
            status: status.to_string(),
            percent,
            speed: None,
            eta: None,
            total: None,
            file: None,
            error: None,
        }
    }

    fn file(mut self, file: Option<String>) -> Self {
        self.file = file;
        self
    }

    fn error(mut self, msg: impl Into<String>) -> Self {
        self.error = Some(msg.into());
        self
    }
}

/* ============================================================
   أدوات مساعدة
   ============================================================ */

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn run_capture(exe: &Path, args: &[&str]) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hidden(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("تعذّر تشغيل {}: {e}", exe.display()))?;
    Ok((
        out.status.success(),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let finder = "where.exe";
    #[cfg(not(target_os = "windows"))]
    let finder = "which";

    let out = hidden(Command::new(finder).arg(name))
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(PathBuf::from)
}

fn exe_name(stem: &str) -> String {
    if cfg!(windows) {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

fn find_tool(tools_dir: &Path, stem: &str) -> Option<PathBuf> {
    let local = tools_dir.join(exe_name(stem));
    if local.is_file() {
        return Some(local);
    }
    find_in_path(&exe_name(stem))
}

fn probe_version(exe: &Path, args: &[&str]) -> Option<String> {
    let (ok, stdout, _) = run_capture(exe, args).ok()?;
    if !ok {
        return None;
    }
    let line = stdout.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(line.chars().take(90).collect())
}

fn app_tools_dir() -> PathBuf {
    match std::env::var("LOCALAPPDATA") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v).join("Nazzil").join("bin"),
        _ => std::env::temp_dir().join("nazzil-bin"),
    }
}

fn default_download_dir() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join("Downloads").join("Nazzil")
}

/* ============================================================
   تحقق وتسمية
   ============================================================ */

fn validate_url(raw: &str) -> Result<String, String> {
    let url = raw.trim();
    if url.len() < 10 || url.len() > 2048 {
        return Err("الرابط قصير أو طويل زيادة.".into());
    }
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("الرابط لازم يبدأ بـ http أو https.".into());
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("الرابط فيه فراغات أو رموز غير صالحة.".into());
    }
    Ok(url.to_string())
}

fn sanitize_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("معرّف التنزيل غير صالح.".into());
    }
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("معرّف التنزيل غير صالح.".into());
    }
    Ok(id.to_string())
}

fn friendly_error(raw: &str) -> String {
    let text = raw.trim();
    let last = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .last()
        .unwrap_or("");
    let low = last.to_ascii_lowercase();
    let known = if low.contains("unsupported url") {
        "الرابط غير مدعوم من الأداة."
    } else if low.contains("video unavailable") || low.contains("this video is unavailable") {
        "المقطع غير متاح أو محذوف."
    } else if low.contains("private video") || low.contains("this video is private") {
        "المقطع خاص."
    } else if low.contains("sign in") || low.contains("login") || low.contains("cookies") {
        "المقطع يحتاج تسجيل دخول. جرّب رابط عام."
    } else if low.contains("age") && low.contains("confirm") {
        "المقطع مقيّد بالعمر ويحتاج حساب."
    } else if low.contains("timed out") || low.contains("unable to download webpage") {
        "تعذّر الوصول للموقع. تحقق من الاتصال."
    } else if low.contains("requested format is not available") {
        "الجودة المطلوبة غير متوفرة لهذا المقطع."
    } else if low.contains("geo") && low.contains("block") {
        "المقطع محجوب جغرافياً."
    } else if low.contains("http error 404") {
        "الرابط غير موجود (404)."
    } else if low.contains("http error 403") {
        "الموقع رفض الطلب (403)."
    } else if low.contains("ffmpeg") && low.contains("not found") {
        "ffmpeg مو موجود. اضغط «تجهيز الأدوات»."
    } else {
        return format!(
            "فشل التنزيل: {}",
            if last.is_empty() { "خطأ غير معروف" } else { last }
        );
    };
    known.to_string()
}

/* ============================================================
   فحص الأدوات وتثبيتها
   ============================================================ */

fn tools_status(tools_dir: &Path) -> ToolsStatus {
    let yt = find_tool(tools_dir, "yt-dlp");
    let ff = find_tool(tools_dir, "ffmpeg");
    ToolsStatus {
        yt_dlp: yt.as_ref().map(|p| p.to_string_lossy().to_string()),
        ffmpeg: ff.as_ref().map(|p| p.to_string_lossy().to_string()),
        yt_dlp_version: yt.as_deref().and_then(|p| probe_version(p, &["--version"])),
        ffmpeg_version: ff.as_deref().and_then(|p| probe_version(p, &["-version"])),
        tools_dir: tools_dir.to_string_lossy().to_string(),
        download_dir: default_download_dir().to_string_lossy().to_string(),
    }
}

fn ps_quote(s: &str) -> String {
    s.replace('\'', "''")
}

fn download_file(url: &str, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let _ = fs::remove_file(dest);

    if let Some(curl) = find_in_path("curl.exe").or_else(|| find_in_path("curl")) {
        let mut cmd = Command::new(curl);
        cmd.args([
            "-L",
            "--fail",
            "--silent",
            "--show-error",
            "--retry",
            "3",
            "--retry-delay",
            "2",
            "-o",
        ])
        .arg(dest)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
        hidden(&mut cmd);
        let out = cmd.output().map_err(|e| e.to_string())?;
        if out.status.success() && dest.is_file() {
            return Ok(());
        }
        let msg = String::from_utf8_lossy(&out.stderr);
        let _ = fs::remove_file(dest);
        return Err(format!("تعذّر تنزيل الأدوات: {}", msg.trim()));
    }

    let script = format!(
        "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '{}' -OutFile '{}' -UseBasicParsing",
        ps_quote(url),
        ps_quote(&dest.to_string_lossy())
    );
    let (ok, _, err) = run_capture(
        Path::new("powershell"),
        &["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script],
    )?;
    if ok && dest.is_file() {
        Ok(())
    } else {
        let _ = fs::remove_file(dest);
        Err(format!("تعذّر تنزيل الأدوات: {}", err.trim()))
    }
}

fn extract_zip(zip: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    if let Some(tar) = find_in_path("tar.exe") {
        if let Ok((true, _, _)) = run_capture(&tar, &["-xf", &zip.to_string_lossy(), "-C", &dest.to_string_lossy()]) {
            return Ok(());
        }
    }
    let script = format!(
        "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
        ps_quote(&zip.to_string_lossy()),
        ps_quote(&dest.to_string_lossy())
    );
    let (ok, _, err) = run_capture(
        Path::new("powershell"),
        &["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script],
    )?;
    if ok {
        Ok(())
    } else {
        Err(format!("تعذّر فك ضغط الأدوات: {}", err.trim()))
    }
}

fn find_file_recursive(root: &Path, file_name: &str) -> Option<PathBuf> {
    let mut stack = vec![root.to_path_buf()];
    let mut seen = 0usize;
    while let Some(dir) = stack.pop() {
        if seen > 5000 {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.file_name().and_then(|n| n.to_str()).map(|n| n.eq_ignore_ascii_case(file_name)).unwrap_or(false) {
                return Some(path);
            }
        }
    }
    None
}

fn ensure_tools(tools_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(tools_dir).map_err(|e| format!("تعذّر تجهيز مجلد الأدوات: {e}"))?;

    if find_tool(tools_dir, "yt-dlp").is_none() {
        let tmp = tools_dir.join("yt-dlp.download");
        download_file(YTDLP_URL, &tmp)?;
        let size = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
        if size < 1_000_000 {
            let _ = fs::remove_file(&tmp);
            return Err("ملف yt-dlp اللي نزل صغير/خربان.".into());
        }
        let dest = tools_dir.join(exe_name("yt-dlp"));
        let _ = fs::remove_file(&dest);
        fs::rename(&tmp, &dest).map_err(|e| format!("تعذّر تثبيت yt-dlp: {e}"))?;
    }

    if find_tool(tools_dir, "ffmpeg").is_none() {
        let zip = tools_dir.join("ffmpeg.zip");
        let extract = tools_dir.join("_ffmpeg_tmp");
        let _ = fs::remove_dir_all(&extract);
        download_file(FFMPEG_URL, &zip)?;
        let result = (|| -> Result<(), String> {
            extract_zip(&zip, &extract)?;
            let ffmpeg = find_file_recursive(&extract, "ffmpeg.exe")
                .ok_or_else(|| "ما لكينا ffmpeg داخل الحزمة.".to_string())?;
            fs::copy(&ffmpeg, tools_dir.join("ffmpeg.exe")).map_err(|e| e.to_string())?;
            if let Some(ffprobe) = find_file_recursive(&extract, "ffprobe.exe") {
                let _ = fs::copy(ffprobe, tools_dir.join("ffprobe.exe"));
            }
            Ok(())
        })();
        let _ = fs::remove_file(&zip);
        let _ = fs::remove_dir_all(&extract);
        result?;
    }

    Ok(())
}

/* ============================================================
   جلب معلومات الرابط
   ============================================================ */

fn parse_media_info(bytes: &[u8]) -> Result<MediaInfo, String> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "ما كدرنا نقرأ معلومات الرابط.".to_string())?;

    let first_entry = value
        .get("entries")
        .and_then(|e| e.as_array())
        .and_then(|arr| arr.first())
        .filter(|v| !v.is_null());
    let v = first_entry.unwrap_or(&value);

    let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let title = v
        .get("title")
        .and_then(|x| x.as_str())
        .or_else(|| v.get("fulltitle").and_then(|x| x.as_str()))
        .unwrap_or("بدون عنوان")
        .to_string();
    let uploader = v
        .get("uploader")
        .and_then(|x| x.as_str())
        .or_else(|| v.get("channel").and_then(|x| x.as_str()))
        .or_else(|| v.get("creator").and_then(|x| x.as_str()))
        .or_else(|| v.get("uploader_id").and_then(|x| x.as_str()))
        .unwrap_or("")
        .to_string();
    let duration = v
        .get("duration")
        .and_then(|x| x.as_f64())
        .or_else(|| v.get("duration").and_then(|x| x.as_u64()).map(|x| x as f64))
        .unwrap_or(0.0);
    let mut thumbnail = v
        .get("thumbnail")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    if thumbnail.is_none() {
        thumbnail = v
            .get("thumbnails")
            .and_then(|x| x.as_array())
            .and_then(|arr| {
                arr.iter()
                    .rev()
                    .find_map(|t| t.get("url").and_then(|u| u.as_str()).map(String::from))
            });
    }
    let webpage_url = v
        .get("webpage_url")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let extractor = v
        .get("extractor_key")
        .and_then(|x| x.as_str())
        .or_else(|| v.get("extractor").and_then(|x| x.as_str()))
        .unwrap_or("")
        .to_string();

    if title.is_empty() && id.is_empty() {
        return Err("ما لكينا معلومات لهذا الرابط.".into());
    }

    Ok(MediaInfo {
        id,
        title,
        uploader,
        duration,
        thumbnail,
        webpage_url,
        extractor,
    })
}

fn fetch_info_blocking(tools_dir: &Path, url: &str) -> Result<MediaInfo, String> {
    let yt = find_tool(tools_dir, "yt-dlp")
        .ok_or_else(|| "أداة yt-dlp مو مثبتة بعد. اضغط «تجهيز الأدوات».".to_string())?;
    let mut cmd = Command::new(yt);
    cmd.args([
        "--dump-single-json",
        "--no-playlist",
        "--no-warnings",
        "--no-color",
        "--skip-download",
        "--socket-timeout",
        "20",
    ])
    .arg(url)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    hidden(&mut cmd);
    let out = cmd.output().map_err(|e| format!("تعذّر تشغيل yt-dlp: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(friendly_error(&stderr));
    }
    parse_media_info(&out.stdout)
}

/* ============================================================
   بناء أوامر التنزيل
   ============================================================ */

fn push_all(args: &mut Vec<String>, items: &[&str]) {
    for item in items {
        args.push((*item).to_string());
    }
}

fn build_download_args(req: &DownloadRequest, ffmpeg: Option<&Path>) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    push_all(
        &mut args,
        &[
            "--newline",
            "--no-warnings",
            "--no-playlist",
            "--no-color",
            "--no-mtime",
            "--windows-filenames",
            "--progress",
            "--retry",
            "3",
            "--fragment-retries",
            "3",
            "--socket-timeout",
            "20",
            "-P",
            &req.dir,
            "-o",
            "%(title).100s [%(id)s].%(ext)s",
        ],
    );

    let has_ffmpeg = ffmpeg.is_some();

    if req.kind == "audio" {
        if req.audio_format != "m4a" && has_ffmpeg {
            push_all(&mut args, &["-x", "--audio-format", "mp3", "--audio-quality", "0"]);
        } else {
            push_all(&mut args, &["-f", "ba[ext=m4a]/ba"]);
        }
    } else {
        let height = match req.quality.as_str() {
            "1080" => Some(1080),
            "720" => Some(720),
            "480" => Some(480),
            _ => None,
        };
        let format = match (height, has_ffmpeg) {
            (Some(h), true) => format!(
                "bv*[height<={h}][ext=mp4]+ba[ext=m4a]/bv*[height<={h}]+ba/b[height<={h}]/b"
            ),
            (Some(h), false) => format!("b[ext=mp4][height<={h}]/b[height<={h}]/b"),
            (None, true) => "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b".to_string(),
            (None, false) => "b[ext=mp4]/b".to_string(),
        };
        push_all(&mut args, &["-f", &format]);
        if has_ffmpeg {
            push_all(&mut args, &["--merge-output-format", "mp4"]);
        }
    }

    if let Some(ff) = ffmpeg {
        if let Some(parent) = ff.parent() {
            push_all(&mut args, &["--ffmpeg-location", &parent.to_string_lossy()]);
        }
    }

    push_all(&mut args, &["--print", "after_move:filepath"]);
    args.push(req.url.clone());
    args
}

fn parse_progress_line(line: &str) -> Option<(f64, Option<String>, Option<String>, Option<String>)> {
    let rest = line.strip_prefix("[download]")?.trim();
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    let first = *tokens.first()?;
    let percent = first.strip_suffix('%')?.parse::<f64>().ok()?;
    if !(0.0..=100.0).contains(&percent) {
        return None;
    }
    let mut speed = None;
    let mut eta = None;
    let mut total = None;
    for (i, token) in tokens.iter().enumerate() {
        match *token {
            "at" if i + 1 < tokens.len() => {
                if tokens[i + 1] != "Unknown" {
                    speed = Some(tokens[i + 1].to_string());
                }
            }
            "ETA" if i + 1 < tokens.len() => {
                eta = Some(tokens[i + 1].trim_end_matches(')').to_string());
            }
            "of" if i + 1 < tokens.len() => {
                if tokens[i + 1] == "~" && i + 2 < tokens.len() {
                    total = Some(tokens[i + 2].to_string());
                } else {
                    total = Some(tokens[i + 1].to_string());
                }
            }
            _ => {}
        }
    }
    Some((percent, speed, eta, total))
}

fn quoted_path(line: &str) -> Option<String> {
    let start = line.find('"')?;
    let rest = &line[start + 1..];
    let end = rest.rfind('"')?;
    if end == 0 {
        return None;
    }
    Some(rest[..end].to_string())
}

fn looks_like_path(line: &str) -> bool {
    line.contains(":\\") || line.starts_with("\\\\") || line.starts_with('/')
}

/* ============================================================
   مهمة التنزيل
   ============================================================ */

#[allow(clippy::too_many_arguments)]
fn run_download_job(
    app: AppHandle,
    yt: PathBuf,
    args: Vec<String>,
    req: DownloadRequest,
    pids: Arc<Mutex<HashMap<String, u32>>>,
    cancelled: Arc<Mutex<HashSet<String>>>,
) {
    let id = req.id.clone();
    let emit = |payload: ProgressPayload| {
        let _ = app.emit("nazzil-progress", payload);
    };

    if cancelled.lock().unwrap().remove(&id) {
        emit(ProgressPayload::new(&id, "cancelled", 0.0));
        return;
    }

    emit(ProgressPayload::new(&id, "queued", 0.0));

    let mut cmd = Command::new(&yt);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hidden(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            emit(ProgressPayload::new(&id, "error", 0.0).error(format!("تعذّر تشغيل yt-dlp: {e}")));
            return;
        }
    };

    pids.lock().unwrap().insert(id.clone(), child.id());

    // الإلغاء ممكن يوصل بنفس اللحظة اللي تنفتح بيها العملية.
    if cancelled.lock().unwrap().remove(&id) {
        let _ = child.kill();
        pids.lock().unwrap().remove(&id);
        emit(ProgressPayload::new(&id, "cancelled", 0.0));
        return;
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let err_lines: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let err_handle = stderr.map(|stream| {
        let sink = err_lines.clone();
        thread::spawn(move || {
            for line in BufReader::new(stream).lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let mut list = sink.lock().unwrap();
                list.push(trimmed.to_string());
                if list.len() > 40 {
                    list.remove(0);
                }
            }
        })
    });

    let mut last_percent = 0.0_f64;
    let mut dest: Option<String> = None;
    let mut final_path: Option<String> = None;

    if let Some(stream) = stdout {
        for line in BufReader::new(stream).lines() {
            let Ok(line) = line else { break };
            let text = line.trim();
            if text.is_empty() {
                continue;
            }

            if let Some((percent, speed, eta, total)) = parse_progress_line(text) {
                last_percent = percent;
                emit(ProgressPayload {
                    speed,
                    eta,
                    total,
                    ..ProgressPayload::new(&id, "downloading", percent).file(dest.clone())
                });
                continue;
            }

            if let Some(rest) = text.strip_prefix("[download] Destination: ") {
                dest = Some(rest.trim().to_string());
                continue;
            }

            if let Some(rest) = text.strip_prefix("[download] ") {
                if let Some(file) = rest.strip_suffix(" has already been downloaded") {
                    dest = Some(file.trim().to_string());
                    continue;
                }
            }

            if text.starts_with("[Merger]")
                || text.starts_with("[ExtractAudio]")
                || text.starts_with("[VideoConvertor]")
                || text.starts_with("[FixupM3u8]")
                || text.starts_with("[Metadata]")
                || text.starts_with("[EmbedThumbnail]")
            {
                if let Some(path) = quoted_path(text) {
                    dest = Some(path);
                } else if let Some(rest) = text
                    .strip_prefix("[ExtractAudio] Destination: ")
                    .or_else(|| text.strip_prefix("[VideoConvertor] Destination: "))
                {
                    dest = Some(rest.trim().to_string());
                }
                emit(
                    ProgressPayload::new(&id, "processing", last_percent.max(99.0))
                        .file(dest.clone()),
                );
                continue;
            }

            if !text.starts_with('[') && looks_like_path(text) {
                final_path = Some(text.to_string());
            }
        }
    }

    let status = child.wait();

    if let Some(handle) = err_handle {
        let _ = handle.join();
    }

    let was_cancelled = cancelled.lock().unwrap().remove(&id);
    pids.lock().unwrap().remove(&id);

    if was_cancelled {
        emit(ProgressPayload::new(&id, "cancelled", last_percent));
        return;
    }

    match status {
        Ok(exit) if exit.success() => {
            let file = final_path.or(dest);
            emit(ProgressPayload {
                percent: 100.0,
                ..ProgressPayload::new(&id, "done", 100.0).file(file)
            });
        }
        Ok(exit) => {
            let raw = {
                let lines = err_lines.lock().unwrap();
                if lines.is_empty() {
                    format!("خرجت الأداة بالرمز {}", exit.code().unwrap_or(-1))
                } else {
                    lines.join("\n")
                }
            };
            emit(ProgressPayload::new(&id, "error", last_percent).error(friendly_error(&raw)));
        }
        Err(e) => {
            emit(ProgressPayload::new(&id, "error", last_percent).error(format!("خطأ بالعملية: {e}")));
        }
    }
}

/* ============================================================
   أوامر Tauri
   ============================================================ */

#[tauri::command]
fn check_tools(state: State<'_, AppState>) -> ToolsStatus {
    tools_status(&state.tools_dir)
}

#[tauri::command]
async fn setup_tools(state: State<'_, AppState>) -> Result<ToolsStatus, String> {
    let tools_dir = state.tools_dir.clone();
    let result: Result<ToolsStatus, String> = tauri::async_runtime::spawn_blocking(move || {
        ensure_tools(&tools_dir)?;
        Ok(tools_status(&tools_dir))
    })
    .await
    .map_err(|e| e.to_string())?;
    result
}

#[tauri::command]
async fn fetch_info(state: State<'_, AppState>, url: String) -> Result<MediaInfo, String> {
    let url = validate_url(&url)?;
    let tools_dir = state.tools_dir.clone();
    let result: Result<MediaInfo, String> =
        tauri::async_runtime::spawn_blocking(move || fetch_info_blocking(&tools_dir, &url))
            .await
            .map_err(|e| e.to_string())?;
    result
}

#[tauri::command]
fn start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    req: DownloadRequest,
) -> Result<(), String> {
    let url = validate_url(&req.url)?;
    let id = sanitize_id(&req.id)?;
    let kind = match req.kind.as_str() {
        "video" => "video",
        "audio" => "audio",
        _ => return Err("نوع التنزيل غير معروف.".into()),
    };
    let quality = match req.quality.as_str() {
        "1080" | "720" | "480" => req.quality.clone(),
        _ => "best".to_string(),
    };
    let audio_format = if req.audio_format == "m4a" { "m4a" } else { "mp3" };
    let dir_raw = req.dir.trim().to_string();
    if dir_raw.is_empty() {
        return Err("اختر مجلد التنزيل أول.".into());
    }
    let dir_path = PathBuf::from(&dir_raw);
    fs::create_dir_all(&dir_path).map_err(|e| format!("تعذّر إنشاء المجلد: {e}"))?;
    if !dir_path.is_dir() {
        return Err("مسار الحفظ مو مجلد صالح.".into());
    }

    let yt = find_tool(&state.tools_dir, "yt-dlp")
        .ok_or_else(|| "أداة yt-dlp مو مثبتة بعد. اضغط «تجهيز الأدوات».".to_string())?;
    let ffmpeg = find_tool(&state.tools_dir, "ffmpeg");

    let clean = DownloadRequest {
        id,
        url,
        kind: kind.to_string(),
        quality,
        audio_format: audio_format.to_string(),
        dir: dir_path.to_string_lossy().to_string(),
    };
    let args = build_download_args(&clean, ffmpeg.as_deref());

    let pids = state.pids.clone();
    let cancelled = state.cancelled.clone();
    let handle = app.clone();
    let job_req = clean.clone();
    thread::spawn(move || {
        run_download_job(handle, yt, args, job_req, pids, cancelled);
    });

    Ok(())
}

#[tauri::command]
fn cancel_download(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.cancelled.lock().unwrap().insert(id.clone());
    let pid = state.pids.lock().unwrap().get(&id).copied();
    if let Some(pid) = pid {
        #[cfg(target_os = "windows")]
        {
            let pid_str = pid.to_string();
            let mut cmd = Command::new("taskkill");
            cmd.args(["/PID", &pid_str, "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            hidden(&mut cmd);
            let _ = cmd.output();
        }
    }
    Ok(())
}

#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if !p.exists() {
        return Err("المسار مو موجود.".into());
    }
    let dir = if p.is_dir() {
        p
    } else {
        p.parent().map(Path::to_path_buf).unwrap_or(p)
    };
    Command::new("explorer.exe")
        .arg(dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_file(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if p.is_file() {
        return Command::new("explorer.exe")
            .arg(format!("/select,{}", p.display()))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string());
    }
    let parent = p.parent().map(Path::to_path_buf).unwrap_or_else(|| p.clone());
    if parent.is_dir() {
        open_folder(parent.to_string_lossy().to_string())
    } else {
        Err("الملف مو موجود.".into())
    }
}

#[tauri::command]
async fn pick_folder(current: String) -> Result<Option<String>, String> {
    let result: Result<Option<String>, String> = tauri::async_runtime::spawn_blocking(move || {
        let script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'اختر مجلد التنزيل'; $d.ShowNewFolderButton = $true; if ($env:NAZZIL_CUR -and (Test-Path -LiteralPath $env:NAZZIL_CUR)) { $d.SelectedPath = $env:NAZZIL_CUR }; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }";
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-Sta", "-ExecutionPolicy", "Bypass", "-Command", script])
            .env("NAZZIL_CUR", &current)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        hidden(&mut cmd);
        let out = cmd.output().map_err(|e| format!("تعذّر فتح نافذة المجلد: {e}"))?;
        if !out.status.success() {
            return Err("تعذّر فتح نافذة اختيار المجلد.".to_string());
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() {
            Ok(None)
        } else {
            Ok(Some(picked))
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    result
}

#[tauri::command]
fn read_clipboard() -> Result<String, String> {
    let (ok, stdout, stderr) = run_capture(
        Path::new("powershell"),
        &[
            "-NoProfile",
            "-Command",
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw",
        ],
    )?;
    if ok {
        Ok(stdout.trim_end_matches(['\r', '\n']).to_string())
    } else {
        Err(format!("تعذّر قراءة الحافظة: {}", stderr.trim()))
    }
}

/* ============================================================
   الإقلاع
   ============================================================ */

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let tools_dir = app_tools_dir();
    let _ = fs::create_dir_all(&tools_dir);
    let _ = fs::create_dir_all(default_download_dir());

    let state = AppState {
        tools_dir,
        pids: Arc::new(Mutex::new(HashMap::new())),
        cancelled: Arc::new(Mutex::new(HashSet::new())),
    };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            check_tools,
            setup_tools,
            fetch_info,
            start_download,
            cancel_download,
            open_folder,
            reveal_file,
            pick_folder,
            read_clipboard
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nazzil");
}

/* ============================================================
   اختبارات
   ============================================================ */

#[cfg(test)]
mod tests {
    use super::*;

    fn req(kind: &str, quality: &str, audio_format: &str) -> DownloadRequest {
        DownloadRequest {
            id: "job1".into(),
            url: "https://www.youtube.com/watch?v=abc".into(),
            kind: kind.into(),
            quality: quality.into(),
            audio_format: audio_format.into(),
            dir: "C:\\Downloads\\Nazzil".into(),
        }
    }

    #[test]
    fn url_validation_accepts_https_and_trims() {
        assert_eq!(
            validate_url("  https://example.com/reel/1  ").unwrap(),
            "https://example.com/reel/1"
        );
    }

    #[test]
    fn url_validation_rejects_junk() {
        assert!(validate_url("").is_err());
        assert!(validate_url("ftp://example.com/x").is_err());
        assert!(validate_url("https://example.com/a b").is_err());
        assert!(validate_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn id_validation_blocks_path_chars() {
        assert!(sanitize_id("job-42_A").is_ok());
        assert!(sanitize_id("..\\evil").is_err());
        assert!(sanitize_id("").is_err());
        assert!(sanitize_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn video_args_with_ffmpeg_merge_mp4() {
        let ff = PathBuf::from("C:\\tools\\ffmpeg.exe");
        let args = build_download_args(&req("video", "720", "mp3"), Some(&ff));
        assert!(args.windows(2).any(|w| w[0] == "-f" && w[1].contains("height<=720")));
        assert!(args.contains(&"--merge-output-format".to_string()));
        assert!(args.windows(2).any(|w| w[0] == "--ffmpeg-location" && w[1] == "C:\\tools"));
        assert_eq!(args.last().unwrap(), "https://www.youtube.com/watch?v=abc");
    }

    #[test]
    fn video_args_without_ffmpeg_single_format() {
        let args = build_download_args(&req("video", "1080", "mp3"), None);
        let f = args.windows(2).find(|w| w[0] == "-f").unwrap();
        assert!(f[1].starts_with("b[ext=mp4][height<=1080]"));
        assert!(!args.contains(&"--merge-output-format".to_string()));
    }

    #[test]
    fn audio_args_mp3_and_m4a() {
        let ff = PathBuf::from("C:\\tools\\ffmpeg.exe");
        let mp3 = build_download_args(&req("audio", "best", "mp3"), Some(&ff));
        assert!(mp3.contains(&"-x".to_string()));
        assert!(mp3.windows(2).any(|w| w[0] == "--audio-format" && w[1] == "mp3"));
        let m4a = build_download_args(&req("audio", "best", "m4a"), Some(&ff));
        assert!(!m4a.contains(&"-x".to_string()));
        assert!(m4a.windows(2).any(|w| w[0] == "-f" && w[1] == "ba[ext=m4a]/ba"));
        let fallback = build_download_args(&req("audio", "best", "mp3"), None);
        assert!(!fallback.contains(&"-x".to_string()));
    }

    #[test]
    fn progress_line_parses_percent_speed_eta() {
        let line = "[download]  23.4% of ~ 10.00MiB at 1.20MiB/s ETA 00:12";
        let (pct, speed, eta, total) = parse_progress_line(line).unwrap();
        assert!((pct - 23.4).abs() < 0.001);
        assert_eq!(speed.as_deref(), Some("1.20MiB/s"));
        assert_eq!(eta.as_deref(), Some("00:12"));
        assert_eq!(total.as_deref(), Some("10.00MiB"));
        assert!(parse_progress_line("[download] Destination: C:\\x.mp4").is_none());
        assert!(parse_progress_line("[info] 50% of nothing").is_none());
    }

    #[test]
    fn progress_line_handles_unknown_speed() {
        let line = "[download]   0.0% of 3.20MiB at Unknown B/s ETA Unknown";
        let (pct, speed, eta, _) = parse_progress_line(line).unwrap();
        assert_eq!(pct, 0.0);
        assert!(speed.is_none());
        assert_eq!(eta.as_deref(), Some("Unknown"));
    }

    #[test]
    fn media_info_reads_core_fields_and_entry() {
        let json = r#"{"id":"abc","title":"مقطع تجريبي","uploader":"قناة","duration":93.5,"thumbnail":"https://img/x.jpg","webpage_url":"https://youtu.be/abc","extractor_key":"Youtube"}"#;
        let info = parse_media_info(json.as_bytes()).unwrap();
        assert_eq!(info.title, "مقطع تجريبي");
        assert_eq!(info.duration, 93.5);
        assert_eq!(info.extractor, "Youtube");

        let playlist = r#"{"entries":[{"id":"e1","title":"أول عنصر","duration":12,"thumbnails":[{"url":"https://img/a.jpg"},{"url":"https://img/b.jpg"}]}]}"#;
        let info = parse_media_info(playlist.as_bytes()).unwrap();
        assert_eq!(info.title, "أول عنصر");
        assert_eq!(info.thumbnail.as_deref(), Some("https://img/b.jpg"));
        assert!(parse_media_info(b"not json").is_err());
    }

    #[test]
    fn error_mapping_is_friendly() {
        assert_eq!(
            friendly_error("ERROR: Unsupported URL: https://example.com/x"),
            "الرابط غير مدعوم من الأداة."
        );
        assert!(friendly_error("ERROR: Private video").contains("خاص"));
        assert!(friendly_error("ERROR: something odd").starts_with("فشل التنزيل"));
    }

    #[test]
    fn quoted_path_reads_merger_output() {
        let line = "[Merger] Merging formats into \"C:\\Users\\Admin\\Downloads\\clip [id].mp4\"";
        assert_eq!(
            quoted_path(line).as_deref(),
            Some("C:\\Users\\Admin\\Downloads\\clip [id].mp4")
        );
        assert!(quoted_path("[Merger] no quotes").is_none());
    }
}
