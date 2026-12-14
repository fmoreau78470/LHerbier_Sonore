use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::http::{Method, Request, Response, StatusCode};
use percent_encoding::percent_decode_str;

const AUDIO_EXTENSIONS: [&str; 7] = ["wav", "flac", "mp3", "aiff", "aif", "aifc", "ogg"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioMetadata {
    file_name: String,
    file_path: String,
    duration_sec: f64,
    sample_rate: u32,
    channels: u32,
    bits_per_sample: u32,
    codec: String,
    format: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewResult {
    playable_path: String,
    converted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    name: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    name: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    folders: Vec<FolderEntry>,
    files: Vec<FileEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelsResult {
    peak_dbfs: Option<f64>,
    lufs_i: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    src_path: String,
    start_sec: f64,
    end_sec: f64,
    fade_in_ms: u32,
    fade_out_ms: u32,
    normalization: String,
    target_db: f64,
    output_dir: String,
    output_file_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    output_path: String,
    peak_gain_db: Option<f64>,
    used_loudnorm: bool,
    ffmpeg_stderr_tail: String,
}

fn run_ffprobe(path: &str) -> Result<serde_json::Value, String> {
    let output = Command::new("ffprobe")
        .args([
            "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
            "-select_streams", "a:0", path,
        ])
        .output()
        .map_err(|e| format!("ffprobe introuvable dans le PATH : {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "ffprobe a échoué : {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("réponse ffprobe illisible : {e}"))
}

fn parse_str_number(value: &serde_json::Value) -> f64 {
    value.as_f64().or_else(|| value.as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0)
}

#[tauri::command]
fn probe_audio(path: String) -> Result<AudioMetadata, String> {
    let v = run_ffprobe(&path)?;
    let stream = v["streams"].as_array().and_then(|a| a.first()).cloned().unwrap_or_default();
    let format = &v["format"];
    let duration = parse_str_number(&format["duration"])
        .max(parse_str_number(&stream["duration"]));
    let bits = parse_str_number(&stream["bits_per_sample"])
        .max(parse_str_number(&stream["bits_per_raw_sample"])) as u32;
    let format_name = format["format_name"].as_str().unwrap_or("?").to_string();
    Ok(AudioMetadata {
        file_name: Path::new(&path)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.clone()),
        file_path: path,
        duration_sec: duration,
        sample_rate: parse_str_number(&stream["sample_rate"]) as u32,
        channels: stream["channels"].as_u64().unwrap_or(0) as u32,
        bits_per_sample: bits,
        codec: stream["codec_name"].as_str().unwrap_or("?").to_string(),
        format: format_name.split(',').next().unwrap_or("?").to_string(),
    })
}

#[tauri::command]
async fn prepare_preview(path: String) -> Result<PreviewResult, String> {
    // La conversion AIFF -> WAV peut durer plusieurs secondes : hors du fil IPC.
    tauri::async_runtime::spawn_blocking(move || prepare_preview_impl(path))
        .await
        .map_err(|e| format!("tâche interrompue : {e}"))?
}

fn prepare_preview_impl(path: String) -> Result<PreviewResult, String> {
    let ext = Path::new(&path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    // WebView2 (Chromium) décode WAV, FLAC et MP3 ; l'AIFF nécessite une conversion.
    if !["aiff", "aif", "aifc"].contains(&ext.as_str()) {
        return Ok(PreviewResult { playable_path: path, converted: false });
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let temp = std::env::temp_dir().join(format!("herbier_preview_{stamp}.wav"));
    let output = Command::new("ffmpeg")
        .args([
            "-y", "-v", "error", "-i", &path, "-vn", "-acodec", "pcm_s16le",
            "-ar", "48000", temp.to_str().ok_or("chemin temporaire invalide")?,
        ])
        .output()
        .map_err(|e| format!("ffmpeg introuvable dans le PATH : {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "conversion AIFF échouée : {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(PreviewResult {
        playable_path: temp.to_string_lossy().to_string(),
        converted: true,
    })
}

#[tauri::command]
fn list_dir(dir: String) -> Result<DirListing, String> {
    let read_dir = std::fs::read_dir(&dir).map_err(|e| format!("dossier illisible : {e}"))?;
    let mut folders = Vec::new();
    let mut files = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            folders.push(FolderEntry {
                name,
                path: path.to_string_lossy().to_string(),
            });
        } else {
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
                files.push(FileEntry {
                    name,
                    path: path.to_string_lossy().to_string(),
                });
            }
        }
    }
    folders.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(DirListing { folders, files })
}

#[tauri::command]
fn is_directory(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// Mesure le pic d'échantillon (dBFS, volumedetect) et l'intégrée LUFS-I
/// (loudnorm) en une seule passe FFmpeg. Valeurs non finies (-inf, silence
/// numérique) sont renvoyées en null.
#[tauri::command]
async fn measure_levels(path: String) -> Result<LevelsResult, String> {
    // Async : la passe ffmpeg (plusieurs secondes sur les longs fichiers)
    // doit rester hors du fil IPC, sinon toutes les commandes et tous les
    // protocoles de la webview sont bloqués pendant la mesure.
    tauri::async_runtime::spawn_blocking(move || measure_levels_impl(path))
        .await
        .map_err(|e| format!("tâche interrompue : {e}"))?
}

fn measure_levels_impl(path: String) -> Result<LevelsResult, String> {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner", "-nostats", "-i", &path, "-map", "a:0",
            "-af", "volumedetect,loudnorm=print_format=json", "-f", "null", "-",
        ])
        .output()
        .map_err(|e| format!("ffmpeg introuvable dans le PATH : {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "mesure des niveaux échouée : {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let stderr = String::from_utf8_lossy(&output.stderr);

    let peak = parse_max_volume(&stderr);
    let lufs = parse_loudnorm_input_i(&stderr);
    Ok(LevelsResult { peak_dbfs: peak.filter(|v| v.is_finite()), lufs_i: lufs.filter(|v| v.is_finite()) })
}

fn parse_max_volume(stderr: &str) -> Option<f64> {
    let idx = stderr.find("max_volume:")?;
    let tail = stderr[idx + "max_volume:".len()..].trim();
    tail.split_whitespace()
        .next()
        .and_then(|v| v.trim_end_matches("dB").trim().parse::<f64>().ok())
}

fn parse_loudnorm_input_i(stderr: &str) -> Option<f64> {
    let idx = stderr.find("\"input_i\"")?;
    let open = stderr[..idx].rfind('{')?;
    let close = stderr[idx..].find('}')? + idx;
    let json: serde_json::Value = serde_json::from_str(&stderr[open..=close]).ok()?;
    let value = json.get("input_i")?;
    value.as_f64().or_else(|| value.as_str().and_then(|s| s.parse().ok()))
}

/// Racines de l'arborescence : lecteurs sur Windows, racine "/" ailleurs.
#[tauri::command]
fn list_drives() -> Vec<FolderEntry> {
    #[cfg(windows)]
    {
        let mut drives = Vec::new();
        for letter in b'A'..=b'Z' {
            let root = format!("{}:\\", letter as char);
            if Path::new(&root).is_dir() {
                drives.push(FolderEntry {
                    name: format!("{}:", letter as char),
                    path: root,
                });
            }
        }
        drives
    }
    #[cfg(not(windows))]
    {
        vec![FolderEntry {
            name: "/".to_string(),
            path: "/".to_string(),
        }]
    }
}

// --- Cache de pics, façon REAPER ---
//
// Les crêtes sont stockées à côté de l'audio, dans un dossier `peaks/`, sous
// le nom <fichier>.reapeaks : même emplacement et même format conteneur que
// REAPER (spec Cockos ReaPeaks v1.1/1.2). REAPER et l'application partagent
// donc le même cache.
//
// Transport : protocole personnalisé `peaks://` (même mécanique que
// `asset://`) plutôt que commandes IPC — les réponses brutes volumineuses
// des commandes transitent par le canal d'événements de WebView2 et coûtent
// plusieurs secondes au-delà de quelques centaines de kilo-octets, quand le
// protocole sert les octets en flux. Le Rust ne fait que le portage des
// octets et le stat de la source ; la façade connaît le conteneur et valide
// mtime/taille.
//   GET  peaks://localhost/<chemin source encodé> : renvoie le conteneur du
//        cache avec le stat de la source en en-têtes X-Herbier-*.
//   POST peaks://localhost/<chemin source encodé> : corps = conteneur
//        ReaPeaks complet, écriture atomique dans le cache.

/// Chemin du fichier de pics d'une source : peaks/<nom complet>.reapeaks
/// dans le dossier du fichier audio (convention REAPER par défaut).
fn peaks_path(src: &str) -> Result<PathBuf, String> {
    let path = Path::new(src);
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "chemin source sans dossier parent".to_string())?;
    let name = path
        .file_name()
        .ok_or_else(|| "chemin source sans nom de fichier".to_string())?;
    Ok(parent
        .join("peaks")
        .join(format!("{}.reapeaks", name.to_string_lossy())))
}

/// Réponse du protocole `peaks://` : lecture (GET) ou écriture (POST) du
/// cache, à partir du chemin source encodé dans le chemin d'URL.
fn peaks_protocol_response(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let reply = |status: StatusCode, extra: Vec<(&str, String)>, body: Vec<u8>| {
        let mut builder = Response::builder()
            .status(status)
            .header("Access-Control-Allow-Origin", "*")
            .header(
                "Access-Control-Expose-Headers",
                "X-Herbier-Mtime, X-Herbier-Size, X-Herbier-Read-Ms",
            );
        for (name, value) in extra {
            builder = builder.header(name, value);
        }
        builder
            .body(body)
            .unwrap_or_else(|_| Response::new(Vec::new()))
    };
    // Chemin source : encodé pourcentage dans le chemin d'URL (GET comme POST).
    let encoded = request.uri().path().strip_prefix('/').unwrap_or("");
    let source = percent_decode_str(encoded).decode_utf8_lossy().to_string();
    let cache = if source.is_empty() {
        None
    } else {
        peaks_path(&source).ok()
    };
    let Some(cache) = cache else {
        return reply(StatusCode::BAD_REQUEST, Vec::new(), Vec::new());
    };
    match *request.method() {
        Method::GET => {
            let Some((mtime, size)) = source_meta(&source) else {
                return reply(StatusCode::NOT_FOUND, Vec::new(), Vec::new());
            };
            let t0 = std::time::Instant::now();
            match std::fs::read(&cache) {
                Ok(data) => reply(
                    StatusCode::OK,
                    vec![
                        ("X-Herbier-Mtime", (mtime as u32).to_string()),
                        ("X-Herbier-Size", (size as u32).to_string()),
                        ("X-Herbier-Read-Ms", t0.elapsed().as_millis().to_string()),
                        ("Content-Type", "application/octet-stream".to_string()),
                    ],
                    data,
                ),
                Err(_) => reply(StatusCode::NOT_FOUND, Vec::new(), Vec::new()),
            }
        }
        Method::POST => {
            let payload = request.body();
            // Le contenu doit ressembler à un conteneur ReaPeaks (RPKM/RPKN/RPKL).
            if payload.len() < 18 || !payload.starts_with(b"RPK") {
                return reply(StatusCode::BAD_REQUEST, Vec::new(), Vec::new());
            }
            if let Some(dir) = cache.parent() {
                if let Err(e) = std::fs::create_dir_all(dir) {
                    return reply(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Vec::new(),
                        format!("création du dossier peaks impossible : {e}").into_bytes(),
                    );
                }
            }
            // Écriture atomique : fichier temporaire puis renommage.
            let tmp = cache.with_extension("tmp");
            if let Err(e) = std::fs::write(&tmp, payload) {
                return reply(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Vec::new(),
                    format!("écriture du cache impossible : {e}").into_bytes(),
                );
            }
            if let Err(e) = std::fs::rename(&tmp, &cache) {
                return reply(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Vec::new(),
                    format!("renommage du cache impossible : {e}").into_bytes(),
                );
            }
            reply(StatusCode::NO_CONTENT, Vec::new(), Vec::new())
        }
        _ => reply(StatusCode::METHOD_NOT_ALLOWED, Vec::new(), Vec::new()),
    }
}

/// Stat de la source au format de l'en-tête ReaPeaks : mtime en secondes et
/// taille en octets, tronqués aux 32 bits bas (champs de validité du
/// conteneur, comparés tels quels par REAPER comme par la façade).
#[derive(Serialize)]
pub struct SourceStat {
    pub mtime: u32,
    pub size: u32,
}

#[tauri::command]
fn source_stat(path: String) -> Result<SourceStat, String> {
    let (mtime, size) = source_meta(&path).ok_or_else(|| "fichier source introuvable".to_string())?;
    Ok(SourceStat {
        mtime: mtime as u32,
        size: size as u32,
    })
}

/// (mtime en secondes, taille en octets) de la source, pour l'invalidation.
fn source_meta(path: &str) -> Option<(u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_secs();
    Some((mtime, meta.len()))
}


/// Mesure le pic (max_volume) du segment en dB via le filtre volumedetect.
fn measure_peak_db(src: &str, start: f64, end: f64) -> Result<f64, String> {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner", "-ss", &format!("{start}"), "-t", &format!("{}", end - start),
            "-i", src, "-map", "a", "-af", "volumedetect", "-f", "null", "-",
        ])
        .output()
        .map_err(|e| format!("ffmpeg introuvable : {e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    for line in stderr.lines() {
        if let Some(idx) = line.find("max_volume:") {
            let tail = line[idx + "max_volume:".len()..].trim();
            let value = tail
                .split_whitespace()
                .next()
                .and_then(|v| v.trim_end_matches("dB").trim().parse::<f64>().ok());
            if let Some(db) = value {
                return Ok(db);
            }
        }
    }
    Err("pic non mesuré (volumedetect)".to_string())
}

#[tauri::command]
async fn export_region(request: ExportRequest) -> Result<ExportResult, String> {
    // Export ffmpeg (mesure du pic + encodage) : hors du fil IPC.
    tauri::async_runtime::spawn_blocking(move || export_region_impl(request))
        .await
        .map_err(|e| format!("tâche interrompue : {e}"))?
}

fn export_region_impl(request: ExportRequest) -> Result<ExportResult, String> {
    let duration = request.end_sec - request.start_sec;
    if duration <= 0.0 {
        return Err("la région sélectionnée est vide".to_string());
    }

    let mut filters: Vec<String> = Vec::new();
    let mut peak_gain: Option<f64> = None;

    match request.normalization.as_str() {
        "peak" => {
            let current_peak = measure_peak_db(&request.src_path, request.start_sec, request.end_sec)?;
            let gain = request.target_db - current_peak;
            peak_gain = Some(gain);
            filters.push(format!("volume={gain:.2}dB"));
        }
        "lufs" => {
            // Loudnorm mono-passe (l'integration deux passes restera possible plus tard).
            filters.push(format!(
                "loudnorm=I={:.1}:TP=-1.5:LRA=11",
                request.target_db
            ));
        }
        _ => {}
    }

    let fade_in = request.fade_in_ms as f64 / 1000.0;
    let fade_out = request.fade_out_ms as f64 / 1000.0;
    if fade_in > 0.0 {
        filters.push(format!("afade=t=in:st=0:d={fade_in:.3}"));
    }
    if fade_out > 0.0 {
        let out_start = (duration - fade_out).max(0.0);
        filters.push(format!("afade=t=out:st={out_start:.3}:d={fade_out:.3}"));
    }

    let output_file_name = if request.output_file_name.to_lowercase().ends_with(".wav") {
        request.output_file_name.clone()
    } else {
        format!("{}.wav", request.output_file_name)
    };
    let output_path = Path::new(&request.output_dir).join(&output_file_name);
    let output_str = output_path.to_string_lossy().to_string();

    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-v", "info"])
        .arg("-ss")
        .arg(format!("{}", request.start_sec))
        .arg("-t")
        .arg(format!("{duration}"))
        .args(["-i", &request.src_path, "-vn"]);
    if !filters.is_empty() {
        cmd.args(["-af", &filters.join(",")]);
    }
    cmd.args(["-c:a", "pcm_s24le", &output_str]);

    let output = cmd
        .output()
        .map_err(|e| format!("ffmpeg introuvable dans le PATH : {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: Vec<&str> = stderr.lines().rev().take(6).collect();
        return Err(format!("ffmpeg a échoué : {}", tail.iter().rev().fold(String::new(), |a, l| format!("{a}\n{l}"))));
    }

    Ok(ExportResult {
        output_path: output_str,
        peak_gain_db: peak_gain,
        used_loudnorm: request.normalization == "lufs",
        ffmpeg_stderr_tail: String::new(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("peaks", |_ctx, request, responder| {
            // Lecture/écriture disque hors du fil de la webview.
            std::thread::spawn(move || {
                let resp = peaks_protocol_response(&request);
                responder.respond(resp);
            });
        })
        .invoke_handler(tauri::generate_handler![
            probe_audio,
            prepare_preview,
            list_dir,
            is_directory,
            list_drives,
            measure_levels,
            source_stat,
            export_region
        ])
        .run(tauri::generate_context!())
        .expect("erreur au démarrage de L'Herbier sonore");
}
