use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::http::{Method, Request, Response, StatusCode};
use percent_encoding::percent_decode_str;
use cpal::traits::{DeviceTrait, HostTrait};

const AUDIO_EXTENSIONS: [&str; 8] = ["wav", "flac", "mp3", "aiff", "aif", "aifc", "ogg", "m4a"];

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
    /// Format de sortie : `source` (comme la source), `wav32f`, `wav24`,
    /// `wav16`, `flac24`. Absent ou inconnu = WAV 24 bits.
    format: Option<String>,
    /// Description libre écrite dans les métadonnées (comment BWF/RIFF).
    comment: Option<String>,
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

/// Commentaire (métadonnée `comment`/ICMT) du fichier, ou None s'il est absent.
#[tauri::command]
async fn read_source_comment(path: String) -> Result<Option<String>, String> {
    // FFprobe peut prendre quelques centaines de millisecondes : hors du fil IPC.
    tauri::async_runtime::spawn_blocking(move || {
        let v = run_ffprobe(&path)?;
        let tags = &v["format"]["tags"];
        Ok(["comment", "COMMENT", "ICMT"]
            .iter()
            .find_map(|key| tags[key].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string))
    })
    .await
    .map_err(|e| format!("lecture du commentaire interrompue : {e}"))?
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
fn is_directory(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// Balayage récursif des dossiers déposés : renvoie tous les fichiers audio
/// importables (extensions AUDIO_EXTENSIONS), dédoublonnés et triés par
/// chemin. Les dossiers cachés (préfixe « . ») et les caches de pics
/// (« peaks ») sont ignorés ; les sous-dossiers illisibles sont passés sans
/// erreur (résultat partiel). Async : un arbre volumineux ne doit pas
/// bloquer le fil IPC.
#[tauri::command]
async fn scan_files(roots: Vec<String>) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out: Vec<FileEntry> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut stack: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
        while let Some(path) = stack.pop() {
            let Ok(meta) = std::fs::metadata(&path) else {
                continue; // racine disparue ou illisible : ignorée
            };
            if meta.is_file() {
                let ext = path
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let key = path.to_string_lossy().to_lowercase();
                if AUDIO_EXTENSIONS.contains(&ext.as_str()) && seen.insert(key) {
                    out.push(FileEntry {
                        name: path
                            .file_name()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_default(),
                        path: path.to_string_lossy().to_string(),
                    });
                }
                continue;
            }
            if !meta.is_dir() {
                continue;
            }
            let Ok(read_dir) = std::fs::read_dir(&path) else {
                continue; // sous-dossier illisible : résultat partiel
            };
            for entry in read_dir.flatten() {
                let child = entry.path();
                let name = entry
                    .file_name()
                    .to_string_lossy()
                    .to_lowercase();
                if name.starts_with('.') || name == "peaks" {
                    continue;
                }
                // file_type ne suit pas les liens symboliques : pas de
                // boucle infinie sur un arbre de liens cycliques.
                match entry.file_type() {
                    Ok(ft) if ft.is_dir() => stack.push(child),
                    Ok(ft) if ft.is_file() => stack.push(child),
                    _ => {}
                }
            }
        }
        out.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));
        Ok(out)
    })
    .await
    .map_err(|e| format!("tâche interrompue : {e}"))?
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

/// Périphérique de sortie : nom système et nombre de voies de sortie.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputDeviceInfo {
    name: String,
    max_output_channels: u16,
}

/// Périphériques de sortie audio, dans l'ordre système. Chromium masque les
/// libellés d'enumerateDevices sans permission micro ; cette commande (MMDevice
/// via cpal) donne les vrais noms, à associer par index aux deviceIds de
/// enumerateDevices.
#[tauri::command]
fn list_output_devices() -> Vec<OutputDeviceInfo> {
    let host = cpal::default_host();
    let mut list: Vec<OutputDeviceInfo> = Vec::new();
    if let Ok(devices) = host.output_devices() {
        for d in devices {
            let channels = d.default_output_config().map(|c| c.channels()).unwrap_or(0);
            list.push(OutputDeviceInfo {
                name: d.name().unwrap_or_else(|_| "Périphérique audio".into()),
                max_output_channels: channels,
            });
        }
    }
    list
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
/// Résout « comme la source » : même conteneur et codec réencodable à
/// l'identique (PCM, FLAC, ALAC) ; repli sur WAV 16 bits pour un source
/// lossy (mp3, aac…) afin de ne jamais écrire du PCM sous une extension
/// perdante ou l'inverse.
fn source_format(src_path: &str) -> Result<(String, String), String> {
    const LOSSLESS_CODECS: &[&str] = &["flac", "alac"];
    let probe = run_ffprobe(src_path)?;
    let codec = probe["streams"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|s| s["codec_name"].as_str())
        .unwrap_or("")
        .to_string();
    let container = probe["format"]["format_name"]
        .as_str()
        .unwrap_or("")
        .split(',')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();

    let extension = match container.as_str() {
        "wav" => "wav",
        "aiff" | "aif" => "aiff",
        "flac" => "flac",
        "caf" => "caf",
        "w64" => "w64",
        _ => "",
    };
    let codec_ok = codec.starts_with("pcm_") || LOSSLESS_CODECS.contains(&codec.as_str());
    if codec_ok && !extension.is_empty() {
        Ok((codec, extension.to_string()))
    } else {
        Ok(("pcm_s16le".to_string(), "wav".to_string()))
    }
}

/// Résultat d'un renommage : nouveau chemin et état de la mise à jour du
/// commentaire (le renommage réussit même si la réécriture échoue).
#[derive(serde::Serialize)]
struct RenameResult {
    new_path: String,
    comment_updated: bool,
    warning: Option<String>,
}

/// Réécrit le commentaire (métadonnée `comment`/ICMT) d'un fichier audio sans
/// réencoder : copie de flux ffmpeg vers un fichier temporaire puis remplacement.
fn rewrite_source_comment(path: &Path, comment: &str) -> Result<(), String> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "fichier".to_string());
    let tmp = path.with_file_name(format!(".herbier_tmp_{name}"));
    let _ = std::fs::remove_file(&tmp);
    let output = Command::new("ffmpeg")
        .args(["-y", "-v", "error", "-i"])
        .arg(path)
        .args(["-map", "0", "-c", "copy", "-metadata"])
        .arg(format!("comment={comment}"))
        .arg(&tmp)
        .output()
        .map_err(|e| format!("ffmpeg introuvable dans le PATH : {e}"))?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp);
        let tail = String::from_utf8_lossy(&output.stderr);
        let last = tail.lines().last().unwrap_or("erreur ffmpeg");
        return Err(last.to_string());
    }
    std::fs::remove_file(path).map_err(|e| format!("remplacement impossible : {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("remplacement impossible : {e}"))?;
    Ok(())
}

/// Renomme sur place un fichier source déjà conforme UCS (compléter/modifier
/// le catalogage sans réencoder : ni format, ni normalisation). Si `comment`
/// est fourni, le commentaire des métadonnées est mis à jour (copie de flux).
#[tauri::command]
async fn rename_source(
    src_path: String,
    new_name: String,
    comment: Option<String>,
) -> Result<RenameResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if new_name.contains('/') || new_name.contains('\\') || new_name.contains("..") {
            return Err("nom de fichier invalide".to_string());
        }
        let src = Path::new(&src_path);
        if !src.is_file() {
            return Err("fichier source introuvable".to_string());
        }
        let dir = src
            .parent()
            .ok_or_else(|| "chemin sans dossier parent".to_string())?;
        let dest = dir.join(&new_name);
        if dest.exists() {
            return Err(format!("un fichier nommé « {new_name} » existe déjà dans le dossier"));
        }
        std::fs::rename(src, &dest).map_err(|e| {
            format!("renommage impossible (fichier ouvert dans la lecture ?) : {e}")
        })?;
        let new_path = dest.to_string_lossy().to_string();
        let mut result = RenameResult {
            new_path,
            comment_updated: false,
            warning: None,
        };
        if let Some(text) = comment.as_deref() {
            match rewrite_source_comment(&dest, text) {
                Ok(()) => result.comment_updated = true,
                Err(e) => {
                    result.warning =
                        Some(format!("le commentaire n’a pas pu être mis à jour : {e}"))
                }
            }
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("tâche interrompue : {e}"))?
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

    // Format de sortie : codec + extension. `source` reprend le conteneur et
    // le codec de la source quand ils sont réencodables tels quels (PCM, FLAC,
    // ALAC) ; sinon repli sur WAV 16 bits pour ne jamais écrire du PCM dans
    // une extension lossy (ou l'inverse).
    let (codec, extension) = match request.format.as_deref() {
        Some("flac24") => ("flac".to_string(), "flac".to_string()),
        Some("wav32f") => ("pcm_f32le".to_string(), "wav".to_string()),
        Some("wav16") => ("pcm_s16le".to_string(), "wav".to_string()),
        Some("source") => source_format(&request.src_path)?,
        // `wav24`, valeur absente ou inconnue : WAV 24 bits.
        _ => ("pcm_s24le".to_string(), "wav".to_string()),
    };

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

    let output_file_name = if request
        .output_file_name
        .to_lowercase()
        .ends_with(&format!(".{extension}"))
    {
        request.output_file_name.clone()
    } else {
        // Remplace une extension différente éventuelle (l'aperçu affichait
        // .wav mais le format choisi produit .flac, ou l'inverse).
        let stem = request
            .output_file_name
            .rsplit_once('.')
            .map(|(s, _)| s)
            .unwrap_or(&request.output_file_name);
        format!("{stem}.{extension}")
    };
    let output_path = Path::new(&request.output_dir).join(&output_file_name);
    let output_str = output_path.to_string_lossy().to_string();

    std::fs::create_dir_all(&request.output_dir)
        .map_err(|e| format!("impossible de créer le dossier de destination : {e}"))?;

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
    // Description libre -> métadonnées internes (comment / ICMT pour le WAV).
    if let Some(comment) = request.comment.as_deref() {
        let comment = comment.trim();
        if !comment.is_empty() {
            cmd.args(["-metadata", &format!("comment={comment}")]);
        }
    }
    cmd.args(["-c:a", &codec, &output_str]);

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

/// WebView2 masque les deviceIds des périphériques de sortie tant qu'aucune
/// permission micro n'a été accordée à l'origine. Sur une machine sans
/// périphérique d'entrée, Chromium ne déclenche jamais la demande (getUserMedia
/// échoue en NotFoundError avant), donc on écrit l'exception directement dans
/// les préférences du profil — avant la création de la webview, qui les lit
/// au démarrage. Sans effet si le profil n'existe pas encore (premier lancement).
fn patch_webview_audio_permission() {
    let Ok(local) = std::env::var("LOCALAPPDATA") else { return };
    let path = std::path::Path::new(&local)
        .join("fr.lherbiersonore.app")
        .join("EBWebView")
        .join("Default")
        .join("Preferences");
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    let mut prefs: serde_json::Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => return,
    };
    let exceptions = &mut prefs["profile"]["content_settings"]["exceptions"]["media_stream_mic"];
    let origins = ["http://localhost:5173,*", "http://tauri.localhost,*"];
    if origins
        .iter()
        .all(|o| exceptions.get(o).and_then(|e| e.get("setting")) == Some(&serde_json::json!(1)))
    {
        return;
    }
    for origin in origins {
        exceptions[origin] = serde_json::json!({ "setting": 1 });
    }
    let out = match serde_json::to_string_pretty(&prefs) {
        Ok(s) => s,
        Err(_) => return,
    };
    let _ = std::fs::write(&path, out);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    patch_webview_audio_permission();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("peaks", |_ctx, request, responder| {
            // Lecture/écriture disque hors du fil de la webview.
            std::thread::spawn(move || {
                let resp = peaks_protocol_response(&request);
                responder.respond(resp);
            });
        })
        .on_permission_request(|_webview, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
            _ => tauri::webview::PermissionResponse::Default,
        })
        .invoke_handler(tauri::generate_handler![
            probe_audio,
            prepare_preview,
            is_directory,
            scan_files,
            measure_levels,
            source_stat,
            list_output_devices,
            export_region,
            rename_source,
            read_source_comment
        ])
        .run(tauri::generate_context!())
        .expect("erreur au démarrage de L'Herbier sonore");
}
