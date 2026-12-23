use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
/// Répertoires candidats pour la résolution des binaires externes (ffmpeg,
/// ffprobe…) : le PATH du processus, complété des emplacements d'installation
/// courants. Une app macOS lancée depuis le Finder reçoit un PATH minimal
/// (/usr/bin:/bin:/usr/sbin:/sbin) qui ignore Homebrew — contrairement à
/// `tauri dev` lancé depuis un terminal ; sous Windows, une app lancée depuis
/// l'installateur juste après `winget install Gyan.FFmpeg` peut hériter d'un
/// PATH obsolète.
fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    #[cfg(unix)]
    for extra in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        let dir = PathBuf::from(extra);
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let winget_root = PathBuf::from(&local_app_data).join("Microsoft").join("WinGet");
            let links = winget_root.join("Links");
            if !dirs.contains(&links) {
                dirs.push(links);
            }
            if let Ok(pkgs) = std::fs::read_dir(winget_root.join("Packages")) {
                for pkg in pkgs.flatten() {
                    let pkg_name = pkg.file_name().to_string_lossy().to_ascii_lowercase();
                    if pkg_name.starts_with("gyan.ffmpeg") {
                        if let Ok(subs) = std::fs::read_dir(pkg.path()) {
                            for sub in subs.flatten() {
                                let bin = sub.path().join("bin");
                                if bin.is_dir() && !dirs.contains(&bin) {
                                    dirs.push(bin);
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Ok(program_data) = std::env::var("ProgramData") {
            let choco = PathBuf::from(program_data).join("chocolatey").join("bin");
            if !dirs.contains(&choco) {
                dirs.push(choco);
            }
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let scoop = PathBuf::from(user_profile).join("scoop").join("shims");
            if !dirs.contains(&scoop) {
                dirs.push(scoop);
            }
        }
    }
    dirs
}

/// Résout un nom de programme en chemin exécutable : premier candidat
/// exécutable trouvé dans `candidate_dirs()`. Un nom contenant un séparateur
/// est déjà un chemin et passe tel quel.
fn resolve_program(name: &str) -> String {
    if name.contains('/') || name.contains('\\') {
        return name.to_string();
    }
    #[cfg(windows)]
    let file_name = if name.to_ascii_lowercase().ends_with(".exe") {
        name.to_string()
    } else {
        format!("{name}.exe")
    };
    #[cfg(not(windows))]
    let file_name = name.to_string();

    for dir in candidate_dirs() {
        let candidate = dir.join(&file_name);
        if let Ok(meta) = std::fs::metadata(&candidate) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.is_file() && meta.permissions().mode() & 0o111 != 0 {
                    return candidate.to_string_lossy().into_owned();
                }
            }
            #[cfg(not(unix))]
            {
                if meta.is_file() {
                    return candidate.to_string_lossy().into_owned();
                }
            }
        }
    }
    name.to_string()
}

/// Commande externe masquée : sous Windows, un processus console (ffmpeg,
/// ffprobe…) lancé depuis une application fenêtrée ouvre sinon une invite
/// cmd éphémère à chaque appel.
#[cfg(windows)]
fn new_command(program: &str) -> std::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = std::process::Command::new(resolve_program(program));
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(windows))]
fn new_command(program: &str) -> std::process::Command {
    std::process::Command::new(resolve_program(program))
}
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::http::{Method, Request, Response, StatusCode};
use percent_encoding::percent_decode_str;
#[cfg(not(target_os = "macos"))]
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

/// Champs de métadonnées embarquées, communs à l'export et au renommage.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourceMetadata {
    /// Description libre : contexte (lieu, météo, matériel…).
    comment: Option<String>,
    /// FXName complet (title / INAM).
    title: Option<String>,
    /// CreatorID (artist / IART et origine BWF).
    artist: Option<String>,
    /// SourceID (album / IPRD).
    album: Option<String>,
    /// CatID + catégorie/sous-catégorie (genre / IGNR).
    genre: Option<String>,
    /// Mots clés d'écoute (repris dans le commentaire).
    keywords: Option<Vec<String>>,
    /// CatID officiel (rappel [UCS: …] et référence d'origine BWF).
    cat_id: Option<String>,
    /// Catégorie principale UCS (ex. `Pas`).
    category: Option<String>,
    /// Sous-catégorie UCS (ex. `Humain`).
    subcategory: Option<String>,
    /// Lieu (localisation géographique).
    place: Option<String>,
    /// Enregistreur.
    recorder: Option<String>,
    /// Microphone.
    microphone: Option<String>,
    /// Perspective (Proche / Moyenne / Lointaine…).
    perspective: Option<String>,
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
    /// Filtre passe-haut appliqué en tête de chaîne, en Hz (0 = désactivé).
    /// Retire le vent et les bruits de manipulation avant les mesures de
    /// normalisation ; jamais appliqué au fichier source.
    #[serde(default)]
    high_pass_hz: u32,
    /// Métadonnées embarquées (aplaties dans la requête).
    #[serde(flatten)]
    metadata: SourceMetadata,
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
    let output = new_command("ffprobe")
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

/// Toutes les balises de métadonnées (RIFF INFO, bext, ID3…) du fichier,
/// pour relire chaque champ structuré individuellement.
#[tauri::command]
async fn read_source_tags(path: String) -> Result<serde_json::Value, String> {
    // FFprobe peut prendre quelques centaines de millisecondes : hors du fil IPC.
    tauri::async_runtime::spawn_blocking(move || {
        let v = run_ffprobe(&path)?;
        Ok(v["format"]["tags"].clone())
    })
    .await
    .map_err(|e| format!("lecture des métadonnées interrompue : {e}"))?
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
    let output = new_command("ffmpeg")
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
async fn measure_levels(
    // Bornes optionnelles : mesure d'une région (normalisation d'écoute)
    // plutôt que du fichier entier.
    path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
) -> Result<LevelsResult, String> {
    // Async : la passe ffmpeg (plusieurs secondes sur les longs fichiers)
    // doit rester hors du fil IPC, sinon toutes les commandes et tous les
    // protocoles de la webview sont bloqués pendant la mesure.
    tauri::async_runtime::spawn_blocking(move || measure_levels_impl(path, start_sec, end_sec))
        .await
        .map_err(|e| format!("tâche interrompue : {e}"))?
}

fn measure_levels_impl(
    path: String,
    start_sec: Option<f64>,
    end_sec: Option<f64>,
) -> Result<LevelsResult, String> {
    let mut cmd = new_command("ffmpeg");
    cmd.args(["-hide_banner", "-nostats"]);
    if let Some(s) = start_sec {
        cmd.arg("-ss").arg(format!("{s}"));
    }
    if let Some(e) = end_sec {
        let dur = (e - start_sec.unwrap_or(0.0)).max(0.0);
        cmd.arg("-t").arg(format!("{dur}"));
    }
    cmd.args([
        "-i", &path, "-map", "a:0",
        "-af", "volumedetect,loudnorm=print_format=json", "-f", "null", "-",
    ]);
    let output = cmd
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
/// libellés d'enumerateDevices sans permission micro ; cette commande donne
/// les vrais noms, à associer par index aux deviceIds de enumerateDevices
/// (Windows), ou à utiliser tels quels (macOS).
#[tauri::command]
fn list_output_devices() -> Vec<OutputDeviceInfo> {
    #[cfg(target_os = "macos")]
    return list_output_devices_coreaudio();

    #[cfg(not(target_os = "macos"))]
    {
        // MMDevice via cpal : l'énumération CoreAudio de cpal omet des
        // périphériques sous macOS récent, mais se comporte bien sous Windows.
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
}

/// Énumération CoreAudio directe : l'équivalent du panneau Son du système.
/// Seuls les périphériques vivants avec au moins une voie de sortie sont
/// retenus ; l'énumération cpal, elle, n'en voit qu'une partie sous macOS.
#[cfg(target_os = "macos")]
fn list_output_devices_coreaudio() -> Vec<OutputDeviceInfo> {
    use coreaudio_sys::*;
    use std::ffi::c_void;

    let mut list: Vec<OutputDeviceInfo> = Vec::new();
    unsafe {
        let system_object: AudioObjectID = kAudioObjectSystemObject;
        let devices_addr = AudioObjectPropertyAddress {
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster,
        };
        let mut size: u32 = 0;
        if AudioObjectGetPropertyDataSize(
            system_object,
            &devices_addr,
            0,
            std::ptr::null(),
            &mut size,
        ) != 0
        {
            return list;
        }
        let count = size / std::mem::size_of::<AudioObjectID>() as u32;
        if count == 0 {
            return list;
        }
        let mut device_ids: Vec<AudioObjectID> = vec![0; count as usize];
        if AudioObjectGetPropertyData(
            system_object,
            &devices_addr,
            0,
            std::ptr::null(),
            &mut size,
            device_ids.as_mut_ptr() as *mut c_void,
        ) != 0
        {
            return list;
        }

        for &id in &device_ids {
            // Périphérique vivant ?
            let alive_addr = AudioObjectPropertyAddress {
                mSelector: kAudioDevicePropertyDeviceIsAlive,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMaster,
            };
            let mut alive: u32 = 0;
            let mut alive_size = std::mem::size_of::<u32>() as u32;
            if AudioObjectGetPropertyData(
                id,
                &alive_addr,
                0,
                std::ptr::null(),
                &mut alive_size,
                &mut alive as *mut u32 as *mut c_void,
            ) != 0
                || alive == 0
            {
                continue;
            }
            // Voies de sortie réellement présentes ?
            let streams_addr = AudioObjectPropertyAddress {
                mSelector: kAudioDevicePropertyStreamConfiguration,
                mScope: kAudioObjectPropertyScopeOutput,
                mElement: kAudioObjectPropertyElementMaster,
            };
            let mut size: u32 = 0;
            if AudioObjectGetPropertyDataSize(id, &streams_addr, 0, std::ptr::null(), &mut size) != 0
                || size < std::mem::size_of::<u32>() as u32
            {
                continue;
            }
            let mut buffers = vec![0u8; size as usize];
            if AudioObjectGetPropertyData(
                id,
                &streams_addr,
                0,
                std::ptr::null(),
                &mut size,
                buffers.as_mut_ptr() as *mut c_void,
            ) != 0
            {
                continue;
            }
            let abl = buffers.as_ptr() as *const AudioBufferList;
            let buffer_count = (*abl).mNumberBuffers as usize;
            let channels: u32 = std::slice::from_raw_parts((*abl).mBuffers.as_ptr(), buffer_count)
                .iter()
                .map(|b| b.mNumberChannels)
                .sum();
            if channels == 0 {
                continue;
            }
            if let Some(name) = coreaudio_device_name(id) {
                list.push(OutputDeviceInfo {
                    name,
                    max_output_channels: channels as u16,
                });
            }
        }
    }
    list
}

/// Nom système (kAudioObjectPropertyName) d'un périphérique CoreAudio.
#[cfg(target_os = "macos")]
unsafe fn coreaudio_device_name(device_id: coreaudio_sys::AudioObjectID) -> Option<String> {
    use core_foundation_sys::string::{kCFStringEncodingUTF8, CFStringGetCString, CFStringRef};

    let name_addr = coreaudio_sys::AudioObjectPropertyAddress {
        mSelector: coreaudio_sys::kAudioObjectPropertyName,
        mScope: coreaudio_sys::kAudioObjectPropertyScopeGlobal,
        mElement: coreaudio_sys::kAudioObjectPropertyElementMaster,
    };
    let mut name_ref: *mut std::ffi::c_void = std::ptr::null_mut();
    let mut name_size = std::mem::size_of::<*mut std::ffi::c_void>() as u32;
    let status = coreaudio_sys::AudioObjectGetPropertyData(
        device_id,
        &name_addr,
        0,
        std::ptr::null(),
        &mut name_size,
        &mut name_ref as *mut *mut std::ffi::c_void as *mut std::ffi::c_void,
    );
    if status != 0 || name_ref.is_null() {
        return None;
    }
    let mut buf = [0i8; 512];
    if CFStringGetCString(
        name_ref as CFStringRef,
        buf.as_mut_ptr(),
        buf.len() as _,
        kCFStringEncodingUTF8,
    ) != 0
    {
        return Some(
            std::ffi::CStr::from_ptr(buf.as_ptr())
                .to_string_lossy()
                .into_owned(),
        );
    }
    None
}

/// Sous macOS, WKWebView ne propose pas setSinkId : la sortie de la webview
/// suit toujours le périphérique par défaut du système. Le choix utilisateur
/// est donc appliqué en modifiant ce défaut via CoreAudio — équivalent du
/// réglage Sortie de Réglages Système → Son, partagé avec les autres apps.
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_default_output_device(name: String) -> Result<(), String> {
    use coreaudio_sys::*;
    use std::ffi::c_void;

    unsafe {
        let system_object: AudioObjectID = kAudioObjectSystemObject;

        // Liste des identifiants de périphériques audio du système.
        let devices_addr = AudioObjectPropertyAddress {
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster,
        };
        let mut size: u32 = 0;
        let status = AudioObjectGetPropertyDataSize(
            system_object,
            &devices_addr,
            0,
            std::ptr::null(),
            &mut size,
        );
        if status != 0 {
            return Err(format!("énumération CoreAudio impossible (status {status})"));
        }
        let count = size / std::mem::size_of::<AudioObjectID>() as u32;
        if count == 0 {
            return Err("aucun périphérique audio détecté".into());
        }
        let mut device_ids: Vec<AudioObjectID> = vec![0; count as usize];
        let status = AudioObjectGetPropertyData(
            system_object,
            &devices_addr,
            0,
            std::ptr::null(),
            &mut size,
            device_ids.as_mut_ptr() as *mut c_void,
        );
        if status != 0 {
            return Err(format!("énumération CoreAudio impossible (status {status})"));
        }

        // Recherche du périphérique dont le nom correspond au choix.
        // Comparaison souple (casse, espaces de bord) : les libellés système
        // changent de formulation selon les versions de macOS, et certains
        // pilotes ajoutent une espace finale (« eqMac Export »).
        let wanted = name.trim().to_lowercase();
        let mut target: Option<AudioObjectID> = None;
        for &id in &device_ids {
            if let Some(device_name) = coreaudio_device_name(id) {
                if device_name.trim().to_lowercase() == wanted {
                    target = Some(id);
                    break;
                }
            }
        }
        let Some(target) = target else {
            return Err(format!("périphérique de sortie introuvable : {name}"));
        };

        // Définition du défaut de sortie système.
        let default_addr = AudioObjectPropertyAddress {
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster,
        };
        let mut target_id = target;
        let status = AudioObjectSetPropertyData(
            system_object,
            &default_addr,
            0,
            std::ptr::null(),
            std::mem::size_of::<AudioObjectID>() as u32,
            &mut target_id as *mut AudioObjectID as *mut c_void,
        );
        if status != 0 {
            return Err(format!("changement de sortie refusé (status {status})"));
        }
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_default_output_device(_name: String) -> Result<(), String> {
    Err("commande réservée à macOS".into())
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
fn measure_peak_db(src: &str, start: f64, end: f64, high_pass_hz: u32) -> Result<f64, String> {
    // Le passe-haut de la mesure doit être celui de l'export : le pic est
    // mesuré sur le signal réellement écrit, une fois le grave retiré.
    let af = if high_pass_hz > 0 {
        format!("highpass=f={high_pass_hz}:poles=2,volumedetect")
    } else {
        "volumedetect".to_string()
    };
    let output = new_command("ffmpeg")
        .args([
            "-hide_banner", "-ss", &format!("{start}"), "-t", &format!("{}", end - start),
            "-i", src, "-map", "a", "-af", &af, "-f", "null", "-",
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

/// Résultat d'un renommage : nouveau chemin et état de la mise à jour des
/// métadonnées (le renommage réussit même si la réécriture échoue).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RenameResult {
    new_path: String,
    metadata_updated: bool,
    warning: Option<String>,
}

/// Réécrit les métadonnées d'un fichier audio sans réencoder : copie de flux
/// ffmpeg vers un fichier temporaire puis remplacement. Le contenu ffmetadata
/// (déjà construit) remplace les métadonnées existantes du fichier.
fn rewrite_source_metadata(path: &Path, ffmeta: &str, is_wav: bool) -> Result<(), String> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "fichier".to_string());
    let meta_tmp = path.with_file_name(format!(".herbier_meta_{name}.txt"));
    let audio_tmp = path.with_file_name(format!(".herbier_tmp_{name}"));
    std::fs::write(&meta_tmp, ffmeta)
        .map_err(|e| format!("écriture des métadonnées impossible : {e}"))?;
    let mut cmd = new_command("ffmpeg");
    cmd.args(["-y", "-v", "error", "-i"])
        .arg(path)
        .args(["-f", "ffmetadata", "-i"])
        .arg(&meta_tmp)
        .args(["-map_metadata", "1"]);
    if is_wav {
        cmd.args(["-write_bext", "1", "-rf64", "auto"]);
    }
    cmd.args(["-c:a", "copy"]).arg(&audio_tmp);
    let run_result = cmd
        .output()
        .map_err(|e| format!("ffmpeg introuvable dans le PATH : {e}"));
    let _ = std::fs::remove_file(&meta_tmp);
    let output = run_result?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&audio_tmp);
        let tail = String::from_utf8_lossy(&output.stderr);
        let last = tail.lines().last().unwrap_or("erreur ffmpeg");
        return Err(last.to_string());
    }
    std::fs::remove_file(path).map_err(|e| format!("remplacement impossible : {e}"))?;
    std::fs::rename(&audio_tmp, path).map_err(|e| format!("remplacement impossible : {e}"))?;
    // Balises dédiées UCS pour le WAV : chunk ID3v2.3 (le muxer RIFF de
    // ffmpeg n'écrit pas les clés personnalisées).
    if is_wav {
        append_id3_chunks_from_meta(path, ffmeta)?;
    }
    Ok(())
}

/// Extrait les paires UCS_* d'un contenu ffmetadata et les ajoute en chunk
/// ID3v2.3 au fichier WAV.
fn append_id3_chunks_from_meta(path: &Path, ffmeta: &str) -> Result<(), String> {
    let mut frames: Vec<(&str, String)> = Vec::new();
    for line in ffmeta.lines().skip(1) {
        if let Some((key, value)) = line.split_once('=') {
            if key.starts_with("UCS_") {
                // Déséchappement ffmetadata : \x -> x (y compris \ + retour).
                let mut unescaped = String::with_capacity(value.len());
                let mut chars = value.chars();
                while let Some(c) = chars.next() {
                    if c == '\\' {
                        match chars.next() {
                            Some('\n') => unescaped.push('\n'),
                            Some(other) => unescaped.push(other),
                            None => {}
                        }
                    } else {
                        unescaped.push(c);
                    }
                }
                frames.push((Box::leak(key.to_string().into_boxed_str()), unescaped));
            }
        }
    }
    append_id3_chunks(path, &frames).map_err(|e| e.to_string())
}

/// Renomme sur place un fichier source déjà conforme UCS (compléter/modifier
/// le catalogage sans réencoder : ni format, ni normalisation). Si `metadata`
/// est fourni, les métadonnées sont réécrites (copie de flux). Un renommage à
/// nom identique ne déplace pas le fichier : seules les métadonnées sont mises
/// à jour.
#[tauri::command]
async fn rename_source(
    src_path: String,
    new_name: String,
    metadata: Option<SourceMetadata>,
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
        let mut dest = dir.join(&new_name);
        let same_name = dest
            .file_name()
            .zip(src.file_name())
            .map(|(d, s)| d.eq_ignore_ascii_case(s))
            .unwrap_or(false);
        if !same_name {
            // Collision : incrément -01, -02… avant l'extension plutôt qu'une
            // erreur ou un écrasement du fichier existant.
            dest = first_free(&dest);
            std::fs::rename(src, &dest).map_err(|e| {
                format!("renommage impossible (fichier ouvert dans la lecture ?) : {e}")
            })?;
        }
        let new_path = dest.to_string_lossy().to_string();
        let is_wav = dest
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("wav"))
            .unwrap_or(false);
        let mut result = RenameResult {
            new_path,
            metadata_updated: true,
            warning: None,
        };
        if let Some(meta) = metadata.as_ref() {
            result.metadata_updated = match build_ffmetadata(meta, is_wav) {
                Some(ffmeta) => match rewrite_source_metadata(&dest, &ffmeta, is_wav) {
                    Ok(()) => true,
                    Err(e) => {
                        result.warning = Some(format!(
                            "les métadonnées n’ont pas pu être écrites : {e}"
                        ));
                        false
                    }
                },
                // Rien à écrire (tous les champs vides) : pas une erreur.
                None => true,
            };
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("tâche interrompue : {e}"))?
}

/// Copie un fichier vers `dest_dir` sans changer son nom et **sans supprimer
/// la source** (archivage d'une source déjà conforme UCS). Collision :
/// incrément -01, -02… avant l'extension plutôt qu'une erreur ou un
/// écrasement. Si la copie échoue et que des identifiants sont fournis
/// (partage NAS protégé), une connexion Windows est établie (`net use`) puis
/// la copie reprise.
#[tauri::command]
async fn copy_source(
    src_path: String,
    dest_dir: String,
    username: Option<String>,
    password: Option<String>,
) -> Result<RenameResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if dest_dir.contains("..") {
            return Err("dossier de destination invalide".to_string());
        }
        let src = Path::new(&src_path);
        if !src.is_file() {
            return Err("fichier source introuvable".to_string());
        }
        let name = src
            .file_name()
            .ok_or_else(|| "chemin sans nom de fichier".to_string())?;
        let dest = first_free(&Path::new(&dest_dir).join(name));
        let try_copy = |dest: &Path| -> Result<(), std::io::Error> {
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::copy(src, dest).map(|_| ())
        };
        let mut err = try_copy(&dest).err();
        if err.is_some() {
            if let (Some(user), Some(pass)) = (username.as_deref(), password.as_deref()) {
                #[cfg(windows)]
                net_use(&dest_dir, user, pass)?;
                err = try_copy(&dest).err();
            }
            #[cfg(not(windows))]
            let _ = (&username, &password);
        }
        if let Some(e) = err {
            return Err(format!("copie impossible (fichier ouvert dans la lecture ?) : {e}"));
        }
        Ok(RenameResult {
            new_path: dest.to_string_lossy().to_string(),
            metadata_updated: false,
            warning: None,
        })
    })
    .await
    .map_err(|e| format!("tâche interrompue : {e}"))?
}

/// Ouvre une session Windows sur le partage UNC de `dest_dir` (chemin
/// `\\serveur\partage\…`) avec les identifiants fournis. Sans effet sur un
/// chemin local. La connexion n'est pas persistée (fin de session Windows).
#[cfg(windows)]
fn net_use(dest_dir: &str, username: &str, password: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    if password.is_empty() {
        return Err("mot de passe du partage vide : renseignez-le dans les Paramètres".to_string());
    }
    let parts: Vec<&str> = dest_dir.split('\\').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        // Chemin local : les identifiants ne s'appliquent pas.
        return Ok(());
    }
    let server = format!("\\\\{}", parts[0]);
    let share = format!("{}\\{}", server, parts[1]);
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let connect = |share: &str| {
        std::process::Command::new("net")
            .arg("use")
            .arg(share)
            .arg(password)
            .arg(format!("/user:{username}"))
            .arg("/persistent:no")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("commande « net use » indisponible : {e}"))
    };
    // « net use » écrit son message tantôt sur stderr, tantôt sur stdout.
    let message = |out: &std::process::Output| {
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if msg.is_empty() {
            String::from_utf8_lossy(&out.stderr).trim().to_string()
        } else {
            msg
        }
    };
    let out = connect(&share)?;
    if !out.status.success() {
        let msg = message(&out);
        if !msg.contains("1219") {
            return Err(format!(
                "connexion au partage {share} refusée (utilisateur ou mot de passe ?) : {msg}"
            ));
        }
        // Erreur 1219 : une connexion avec un autre identifiant existe déjà
        // vers ce serveur (lecteur mappé…). Windows n'autorise qu'un seul
        // identifiant par serveur : les connexions existantes sont fermées
        // (partage d'abord, puis tout le serveur) et la connexion reprend.
        for target in [&share, server.as_str()] {
            let _ = std::process::Command::new("net")
                .arg("use")
                .arg(target)
                .arg("/delete")
                .arg("/y")
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        let out2 = connect(&share)?;
        if !out2.status.success() {
            return Err(format!(
                "connexion au partage {share} refusée (utilisateur ou mot de passe ?) : {}",
                message(&out2)
            ));
        }
    }
    Ok(())
}

#[tauri::command]
async fn export_region(request: ExportRequest) -> Result<ExportResult, String> {
    // Export ffmpeg (mesure du pic + encodage) : hors du fil IPC.
    tauri::async_runtime::spawn_blocking(move || export_region_impl(request))
        .await
        .map_err(|e| format!("tâche interrompue : {e}"))?
}

/// Échappe une valeur pour le format ffmetadata (=, ;, #, \ et saut de ligne
/// sont préfixés d'une barre oblique inverse) : apostrophes, virgules et
/// caractères accentués passent tels quels.
fn escape_ffmetadata(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '=' | ';' | '#' | '\\' | '\n') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Renvoie la valeur trimmée d'un champ optionnel, ou None si vide.
fn clean_field(value: &Option<String>) -> Option<&str> {
    value.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Métadonnées embarquées (compatibles Soundly, Soundminer, Reaper) : RIFF
/// INFO/BWF pour le WAV, Vorbis comments pour le FLAC. Renvoie le contenu
/// d'un fichier ffmetadata, ou None s'il n'y a rien à écrire. `is_wav` ajoute
/// les champs propres au chunk BWF (`bext`) : origine et référence d'origine.
fn build_ffmetadata(metadata: &SourceMetadata, is_wav: bool) -> Option<String> {
    let title = clean_field(&metadata.title);
    let artist = clean_field(&metadata.artist);
    let album = clean_field(&metadata.album);
    let genre = clean_field(&metadata.genre);
    let cat_id = clean_field(&metadata.cat_id);
    let comment = clean_field(&metadata.comment);

    let keywords: Vec<String> = metadata
        .keywords
        .as_ref()
        .map(|list| {
            list.iter()
                .map(|k| k.trim())
                .filter(|k| !k.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    // Chaque information vit dans sa balise dédiée : le commentaire (ICMT) et
    // le champ description du chunk BWF (bext) reçoivent UNIQUEMENT la
    // description libre — jamais les champs structurés « Origine et matériel ».
    if title.is_none()
        && artist.is_none()
        && album.is_none()
        && genre.is_none()
        && cat_id.is_none()
        && comment.is_none()
        && clean_field(&metadata.category).is_none()
        && clean_field(&metadata.subcategory).is_none()
        && clean_field(&metadata.place).is_none()
        && clean_field(&metadata.recorder).is_none()
        && clean_field(&metadata.microphone).is_none()
        && clean_field(&metadata.perspective).is_none()
        && keywords.is_empty()
    {
        return None;
    }

    let mut meta = String::from(";FFMETADATA1\n");
    let mut add = |key: &str, value: &str| {
        meta.push_str(key);
        meta.push('=');
        meta.push_str(&escape_ffmetadata(value));
        meta.push('\n');
    };
    if let Some(v) = title {
        add("title", v);
    }
    if let Some(v) = artist {
        add("artist", v);
    }
    if let Some(v) = album {
        add("album", v);
    }
    if let Some(v) = genre {
        add("genre", v);
    }
    if let Some(v) = comment {
        // comment -> ICMT (RIFF INFO), description -> champ `description` du
        // chunk BWF (bext) : la description libre seule.
        add("comment", v);
        add("description", v);
    }
    // Balises dédiées UCS : Vorbis comments pour le FLAC ; pour le WAV, le
    // muxer RIFF ignore les clés personnalisées — elles sont écrites dans un
    // chunk ID3v2.3 par `append_id3_chunks` (frames TXXX).
    if let Some(v) = cat_id {
        add("UCS_CatID", v);
    }
    if let Some(v) = clean_field(&metadata.category) {
        add("UCS_Category", v);
    }
    if let Some(v) = clean_field(&metadata.subcategory) {
        add("UCS_SubCategory", v);
    }
    if !keywords.is_empty() {
        add("UCS_Keywords", &keywords.join(", "));
    }
    // Champs « Origine et matériel » : `...` quand non renseignés, pour que
    // la balise reste visible (colonne vide repérable dans Soundminer/Reaper).
    add("UCS_Location", clean_field(&metadata.place).unwrap_or("..."));
    add("UCS_Recorder", clean_field(&metadata.recorder).unwrap_or("..."));
    add("UCS_Microphone", clean_field(&metadata.microphone).unwrap_or("..."));
    add(
        "UCS_MicPerspective",
        clean_field(&metadata.perspective).unwrap_or("..."),
    );
    if is_wav {
        // Chunk BWF : origine (CreatorID ou nom de l'application) et référence
        // d'origine (CatID + SourceID, tronquée à 32 caractères par la norme).
        add("originator", artist.unwrap_or("L'Herbier sonore"));
        if let Some(cat) = cat_id {
            let mut reference = cat.to_string();
            if let Some(src) = album {
                reference.push_str(src);
            }
            reference.truncate(32);
            add("originator_reference", &reference);
        }
    }
    Some(meta)
}

/// Paires TXXX (description, valeur) des champs structurés UCS. Les champs
/// « Origine et matériel » non renseignés sont écrits `...` (balise visible,
/// traitée comme vide à la relecture).
fn ucs_id3_frames(metadata: &SourceMetadata) -> Vec<(&'static str, String)> {
    let keywords: Option<String> = metadata.keywords.as_ref().and_then(|list| {
        let joined: Vec<&str> =
            list.iter().map(|k| k.trim()).filter(|k| !k.is_empty()).collect();
        if joined.is_empty() { None } else { Some(joined.join(", ")) }
    });
    let pairs: [(&'static str, Option<&str>); 8] = [
        ("UCS_CatID", clean_field(&metadata.cat_id)),
        ("UCS_Category", clean_field(&metadata.category)),
        ("UCS_SubCategory", clean_field(&metadata.subcategory)),
        ("UCS_Location", Some(clean_field(&metadata.place).unwrap_or("..."))),
        ("UCS_Recorder", Some(clean_field(&metadata.recorder).unwrap_or("..."))),
        ("UCS_Microphone", Some(clean_field(&metadata.microphone).unwrap_or("..."))),
        (
            "UCS_MicPerspective",
            Some(clean_field(&metadata.perspective).unwrap_or("...")),
        ),
        ("UCS_Keywords", keywords.as_deref()),
    ];
    pairs
        .into_iter()
        .filter_map(|(key, value)| value.map(|v| (key, v.to_string())))
        .collect()
}

/// Encode un entier en « synchsafe » (ID3v2.4) : 4 octets de 7 bits chacun,
/// bit de poids fort à 0.
fn syncsafe(value: u32) -> [u8; 4] {
    [
        ((value >> 21) & 0x7F) as u8,
        ((value >> 14) & 0x7F) as u8,
        ((value >> 7) & 0x7F) as u8,
        (value & 0x7F) as u8,
    ]
}

/// Construit une étiquette ID3v2.4 : une frame TXXX (texte libre) par paire,
/// textes en UTF-8. Tailles (étiquette et frames) en synchsafe — c'est le
/// format que FFmpeg, Reaper et Soundminer savent tous relire.
fn build_id3v2_tag(frames: &[(&str, String)]) -> Vec<u8> {
    let mut body = Vec::new();
    for (description, value) in frames {
        let mut data = vec![0x03u8]; // encodage : UTF-8 (v2.4 uniquement)
        data.extend_from_slice(description.as_bytes());
        data.push(0x00);
        data.extend_from_slice(value.as_bytes());
        data.push(0x00);
        body.extend_from_slice(b"TXXX");
        body.extend_from_slice(&syncsafe(data.len() as u32));
        body.extend_from_slice(&[0x00, 0x00]); // indicateurs
        body.extend_from_slice(&data);
    }
    let mut tag = Vec::with_capacity(10 + body.len());
    tag.extend_from_slice(b"ID3");
    tag.extend_from_slice(&[0x04, 0x00]); // version 2.4
    tag.push(0x00); // indicateurs
    tag.extend_from_slice(&syncsafe(body.len() as u32));
    tag.extend_from_slice(&body);
    tag
}

/// Ajoute un chunk RIFF `id3 ` en fin de fichier WAV (lu par Reaper,
/// Soundminer, ffprobe…). Aligné sur 2 octets (octet de bourrage exclu de la
/// taille déclarée, conformément à la norme RIFF).
fn append_id3_chunks(path: &Path, frames: &[(&str, String)]) -> std::io::Result<()> {
    if frames.is_empty() {
        return Ok(());
    }
    use std::io::Write;
    let tag = build_id3v2_tag(frames);
    let mut file = std::fs::OpenOptions::new().append(true).open(path)?;
    file.write_all(b"id3 ")?;
    file.write_all(&(tag.len() as u32).to_le_bytes())?;
    file.write_all(&tag)?;
    if tag.len() % 2 == 1 {
        file.write_all(&[0x00])?;
    }
    Ok(())
}

/// Premier chemin libre : si `path` existe déjà, un incrément -01, -02… est
/// inséré avant l'extension (aucun fichier n'est jamais écrasé).
fn first_free(path: &Path) -> std::path::PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let dir = path.parent().unwrap_or(Path::new(".")).to_path_buf();
    for n in 1..1000u32 {
        let candidate = dir.join(format!("{stem}-{n:02}.{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    path.to_path_buf()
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
    let is_wav = extension == "wav";

    let mut filters: Vec<String> = Vec::new();
    let mut peak_gain: Option<f64> = None;

    // Passe-haut (coupe-bas) en tête de chaîne, filtre Butterworth sans
    // résonance : le vent et les bruits de manipulation sous la coupure sont
    // retirés avant tout le reste, l'énergie infrasonore ne fausse ni les
    // fondus ni la mesure de normalisation.
    if request.high_pass_hz > 0 {
        filters.push(format!("highpass=f={}:poles=2", request.high_pass_hz));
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

    // Normalisation en bout de chaîne : elle mesure et corrige le signal
    // filtré. Pour Peak, la passe de mesure `volumedetect` applique le même
    // passe-haut afin que le gain atteigne exactement la cible dBFS.
    match request.normalization.as_str() {
        "peak" => {
            let current_peak = measure_peak_db(
                &request.src_path,
                request.start_sec,
                request.end_sec,
                request.high_pass_hz,
            )?;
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
    // Collision : l'incrément -01, -02… est ajouté avant l'extension plutôt
    // que d'écraser un export précédent de même nom.
    let output_path = first_free(&Path::new(&request.output_dir).join(&output_file_name));
    let output_str = output_path.to_string_lossy().to_string();

    std::fs::create_dir_all(&request.output_dir)
        .map_err(|e| format!("impossible de créer le dossier de destination : {e}"))?;

    let mut cmd = new_command("ffmpeg");
    cmd.args(["-y", "-v", "info"])
        .arg("-ss")
        .arg(format!("{}", request.start_sec))
        .arg("-t")
        .arg(format!("{duration}"))
        .args(["-i", &request.src_path]);

    // Métadonnées (title, artist, album, genre, commentaire structuré, BWF)
    // passées par un fichier ffmetadata temporaire : les sauts de ligne de la
    // description et tous les caractères spéciaux y sont sûrs, sans échappement
    // de la ligne de commande. `-write_bext`/`-rf64` n'existent que pour le WAV.
    // Le fichier ffmetadata est une seconde entrée : les options de sortie
    // (-vn, -af, -c:a…) doivent venir APRÈS cette entrée, sans quoi ffmpeg
    // les applique (et les refuse) sur l'entrée ffmetadata.
    let mut metadata_file: Option<std::path::PathBuf> = None;
    if let Some(meta) = build_ffmetadata(&request.metadata, is_wav) {
        let meta_path =
            Path::new(&request.output_dir).join(".herbier_ffmetadata.txt");
        std::fs::write(&meta_path, meta)
            .map_err(|e| format!("écriture des métadonnées impossible : {e}"))?;
        cmd.args(["-f", "ffmetadata", "-i"]).arg(&meta_path);
        metadata_file = Some(meta_path);
    }

    cmd.arg("-vn");
    if !filters.is_empty() {
        cmd.args(["-af", &filters.join(",")]);
    }
    if metadata_file.is_some() {
        cmd.args(["-map_metadata", "1"]);
        if is_wav {
            cmd.args(["-write_bext", "1", "-rf64", "auto"]);
        }
    }
    cmd.args(["-c:a", &codec, &output_str]);

    let run_result = cmd
        .output()
        .map_err(|e| format!("ffmpeg introuvable dans le PATH : {e}"));
    if let Some(meta_path) = metadata_file {
        let _ = std::fs::remove_file(&meta_path);
    }
    let output = run_result?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: Vec<&str> = stderr.lines().rev().take(6).collect();
        return Err(format!("ffmpeg a échoué : {}", tail.iter().rev().fold(String::new(), |a, l| format!("{a}\n{l}"))));
    }

    // Balises dédiées UCS pour le WAV : chunk ID3v2.3 en fin de fichier (le
    // muxer RIFF de ffmpeg n'écrit pas les clés personnalisées).
    if is_wav {
        append_id3_chunks(Path::new(&output_str), &ucs_id3_frames(&request.metadata))
            .map_err(|e| format!("écriture des balises UCS impossible : {e}"))?;
    }

    Ok(ExportResult {
        output_path: output_str,
        peak_gain_db: peak_gain,
        used_loudnorm: request.normalization == "lufs",
        ffmpeg_stderr_tail: String::new(),
    })
}

// --- Indexation UCS ---
//
// Index persistant des sources UCS, en deux passes :
// 1. passe rapide : parcours récursif des extensions audio (AUDIO_EXTENSIONS),
//    stat (mtime + size) et découpage du nom de fichier UCS
//    `CatID[-UserCategory]_FXName_CreatorID_SourceID_Recorder_Microphone.ext`,
//    avec drapeaux de cohérence (nom UCS, balises, dossier) ;
// 2. passe métadonnées : lecture ffprobe des balises `UCS_*` et du commentaire,
//    UNIQUEMENT pour les entrées nouvelles ou modifiées (mtime/size), ou en cas
//    de réindexation forcée.
//
// Le cache est un JSON dans le dossier de données applicatives Tauri, indexé
// par chemin : les entrées dont le fichier a disparu sont purgées, celles dont
// mtime/size ne correspondent plus (ou en erreur de lecture) sont réindexées.

/// Champs du nom de fichier UCS.
struct UcsNameParts {
    cat_id: String,
    user_category: Option<String>,
    fx_name: String,
    creator_id: String,
    source_id: String,
    recorder: String,
    microphone: String,
}

/// Entrée de l'index UCS (aussi le format des entrées du cache persisté).
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct UcsIndexEntry {
    path: String,
    file_name: String,
    parent_dir: String,
    mtime: u64,
    size: u64,
    /// Nom conforme `CatID[-UserCategory]_FXName_CreatorID_SourceID_Recorder_Microphone`.
    is_ucs_named: bool,
    cat_id: Option<String>,
    user_category: Option<String>,
    fx_name: Option<String>,
    creator_id: Option<String>,
    source_id: Option<String>,
    recorder: Option<String>,
    microphone: Option<String>,
    /// Au moins une balise `UCS_*` présente dans le fichier (passe métadonnées).
    has_ucs_tags: bool,
    /// Le dossier parent ne correspond ni au CatID ni à la catégorie utilisateur du nom.
    folder_mismatch: bool,
    /// Balises `UCS_*` et commentaire lus par ffprobe (passe métadonnées).
    tags: std::collections::BTreeMap<String, String>,
    /// Dernière erreur de lecture des métadonnées, le cas échéant.
    metadata_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UcsIndexResult {
    entries: Vec<UcsIndexEntry>,
    scanned: usize,
    metadata_updated: usize,
    reused: usize,
    purged: usize,
}

/// Analyse le nom `CatID[-UserCategory]_FXName_CreatorID_SourceID_Recorder_Microphone.ext`.
/// Renvoie None si le nom ne comporte pas exactement 6 champs `_` non vides.
fn parse_ucs_file_name(file_name: &str) -> Option<UcsNameParts> {
    let stem = Path::new(file_name).file_stem()?.to_string_lossy().to_string();
    let parts: Vec<&str> = stem.split('_').collect();
    if parts.len() != 6 || parts.iter().any(|p| p.trim().is_empty()) {
        return None;
    }
    let (cat_id, user_category) = match parts[0].split_once('-') {
        Some((cat, user)) => (cat.to_string(), Some(user.to_string())),
        None => (parts[0].to_string(), None),
    };
    Some(UcsNameParts {
        cat_id,
        user_category,
        fx_name: parts[1].to_string(),
        creator_id: parts[2].to_string(),
        source_id: parts[3].to_string(),
        recorder: parts[4].to_string(),
        microphone: parts[5].to_string(),
    })
}

/// Passe rapide : parcours récursif des racines et stat (mtime, size) de
/// chaque fichier audio. Mêmes exclusions que `scan_files` (dossiers cachés,
/// « peaks », liens symboliques non suivis, résultats partiels).
fn scan_audio_files(roots: &[String]) -> Vec<(String, u64, u64)> {
    let mut out: Vec<(String, u64, u64)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut stack: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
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
                if let Some((mtime, size)) = source_meta(&path.to_string_lossy()) {
                    out.push((path.to_string_lossy().to_string(), mtime, size));
                }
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
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.starts_with('.') || name == "peaks" {
                continue;
            }
            match entry.file_type() {
                Ok(ft) if ft.is_dir() => stack.push(child),
                Ok(ft) if ft.is_file() => stack.push(child),
                _ => {}
            }
        }
    }
    out
}

/// Passe métadonnées : balises `UCS_*` (TXXX ID3, Vorbis comments, RIFF INFO…)
/// et commentaire, lus via ffprobe sur les tags du format et du flux audio.
fn probe_ucs_tags(path: &str) -> Result<std::collections::BTreeMap<String, String>, String> {
    let v = run_ffprobe(path)?;
    let mut tags = std::collections::BTreeMap::new();
    let mut collect = |value: &serde_json::Value| {
        if let Some(map) = value.as_object() {
            for (key, val) in map {
                if let Some(s) = val.as_str() {
                    let upper = key.to_ascii_uppercase();
                    if upper.starts_with("UCS_") || upper == "COMMENT" {
                        tags.insert(key.clone(), s.to_string());
                    }
                }
            }
        }
    };
    collect(&v["format"]["tags"]);
    if let Some(stream) = v["streams"].as_array().and_then(|a| a.first()) {
        collect(&stream["tags"]);
    }
    Ok(tags)
}

/// Chemin du cache JSON dans le dossier de données applicatives Tauri.
fn ucs_index_cache_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("dossier de données applicatives introuvable : {e}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("création du dossier de données impossible : {e}"))?;
    Ok(dir.join("ucs_index.json"))
}

type UcsCache = std::collections::HashMap<String, UcsIndexEntry>;

/// Sérialise l'accès au cache UCS (lecture + scan + écriture) : deux appels
/// concurrents à `index_ucs` ne doivent pas partager le même fichier `.tmp`.
static UCS_INDEX_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Compteur atomique pour des noms de fichiers temporaires uniques.
static UCS_TMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn load_ucs_cache(path: &Path) -> UcsCache {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Écriture atomique : fichier temporaire unique puis renommage.
/// Le dossier parent est créé sistematiquement (il peut avoir été supprimé
/// entre deux appels). Le nom `.tmp` inclut PID + timestamp + compteur pour
/// éviter toute collision entre appels concurrents.
fn save_ucs_cache(path: &Path, cache: &UcsCache) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("création du dossier de l'index impossible : {e}"))?;
    }
    let json = serde_json::to_string(cache)
        .map_err(|e| format!("sérialisation de l'index impossible : {e}"))?;
    let pid = std::process::id();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let counter = UCS_TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_file_name(format!(
        ".ucs_index_{pid}_{stamp}_{counter}.tmp"
    ));
    std::fs::write(&tmp, json).map_err(|e| format!("écriture de l'index impossible : {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("remplacement de l'index impossible : {e}"))
}

fn index_ucs_impl(
    app: tauri::AppHandle,
    roots: Vec<String>,
    reindex: bool,
) -> Result<UcsIndexResult, String> {
    let _guard = UCS_INDEX_LOCK
        .lock()
        .map_err(|e| format!("verrou de l'index UCS empoisonné : {e}"))?;
    let cache_path = ucs_index_cache_path(&app)?;
    let mut cache = load_ucs_cache(&cache_path);

    // Passe rapide : stat de tous les fichiers audio des racines.
    let files = scan_audio_files(&roots);
    let seen: std::collections::HashSet<String> =
        files.iter().map(|(p, _, _)| p.clone()).collect();

    // Purge des entrées dont le fichier a disparu.
    let before = cache.len();
    cache.retain(|path, _| seen.contains(path));
    let purged = before - cache.len();

    let mut entries: Vec<UcsIndexEntry> = Vec::new();
    let mut metadata_updated = 0;
    let mut reused = 0;
    for (path, mtime, size) in files {
        let cached = cache.get(&path).cloned();
        let entry = match cached {
            // Entrée valide : mtime/size identiques et dernière lecture OK.
            Some(e) if !reindex && e.mtime == mtime && e.size == size && e.metadata_error.is_none() => {
                reused += 1;
                e
            }
            _ => {
                metadata_updated += 1;
                let file_name = Path::new(&path)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                let parent_dir = Path::new(&path)
                    .parent()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default();
                let mut entry = UcsIndexEntry {
                    path: path.clone(),
                    file_name: file_name.clone(),
                    parent_dir: parent_dir.clone(),
                    mtime,
                    size,
                    ..Default::default()
                };
                // Découpage du nom UCS et drapeaux de cohérence du nom/dossier.
                if let Some(parts) = parse_ucs_file_name(&file_name) {
                    entry.is_ucs_named = true;
                    entry.folder_mismatch = {
                        let folder = Path::new(&parent_dir)
                            .file_name()
                            .map(|s| s.to_string_lossy().to_lowercase())
                            .unwrap_or_default();
                        let cat = parts.cat_id.to_lowercase();
                        let user = parts
                            .user_category
                            .as_deref()
                            .unwrap_or("")
                            .to_lowercase();
                        !folder.is_empty() && folder != cat && folder != user
                    };
                    entry.cat_id = Some(parts.cat_id);
                    entry.user_category = parts.user_category;
                    entry.fx_name = Some(parts.fx_name);
                    entry.creator_id = Some(parts.creator_id);
                    entry.source_id = Some(parts.source_id);
                    entry.recorder = Some(parts.recorder);
                    entry.microphone = Some(parts.microphone);
                }
                // Passe métadonnées (ffprobe) : nouvelles/modifiées uniquement.
                match probe_ucs_tags(&path) {
                    Ok(tags) => {
                        entry.has_ucs_tags = tags
                            .keys()
                            .any(|k| k.to_ascii_uppercase().starts_with("UCS_"));
                        entry.tags = tags;
                    }
                    Err(e) => entry.metadata_error = Some(e),
                }
                entry
            }
        };
        cache.insert(path, entry.clone());
        entries.push(entry);
    }
    entries.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));

    save_ucs_cache(&cache_path, &cache)?;
    Ok(UcsIndexResult {
        scanned: entries.len(),
        entries,
        metadata_updated,
        reused,
        purged,
    })
}

/// Indexe les sources UCS d'une racine (ou de plusieurs chemins fournis), avec
/// cache persistant : seules les entrées nouvelles ou modifiées (mtime/size)
/// subissent la passe métadonnées ffprobe. `reindex` force la passe métadonnées
/// sur toutes les entrées.
#[tauri::command]
async fn index_ucs(
    app: tauri::AppHandle,
    roots: Vec<String>,
    reindex: Option<bool>,
) -> Result<UcsIndexResult, String> {
    tauri::async_runtime::spawn_blocking(move || index_ucs_impl(app, roots, reindex.unwrap_or(false)))
        .await
        .map_err(|e| format!("tâche interrompue : {e}"))?
}

/// Lecture légère du cache UCS existant, sans rescanner les dossiers ni
/// appeler ffprobe. Retourne les `entries` triées par chemin, ou une liste
/// vide si le cache n'existe pas encore ou est illisible.
#[tauri::command]
fn load_ucs_index(app: tauri::AppHandle) -> Result<Vec<UcsIndexEntry>, String> {
    let _guard = UCS_INDEX_LOCK
        .lock()
        .map_err(|e| format!("verrou de l'index UCS empoisonné : {e}"))?;
    let cache_path = ucs_index_cache_path(&app)?;
    let cache = load_ucs_cache(&cache_path);
    let mut entries: Vec<UcsIndexEntry> = cache.into_values().collect();
    entries.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));
    Ok(entries)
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

/// Ouvre une URL (page des versions sur GitHub) dans le navigateur par
/// défaut, quelle que soit la plateforme.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    // Garde-fou : n'autoriser que http(s), jamais un exécutable local.
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(format!("URL non autorisée : {}", url));
    }
    #[cfg(windows)]
    let program = "cmd";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    let mut cmd = new_command(program);
    #[cfg(windows)]
    cmd.args(["/C", "start", "", &url]);
    #[cfg(not(windows))]
    cmd.arg(&url);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Ouverture du navigateur impossible : {}", e))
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
            set_default_output_device,
            export_region,
            rename_source,
            copy_source,
            read_source_tags,
            index_ucs,
            load_ucs_index,
            open_url
        ])
        .run(tauri::generate_context!())
        .expect("erreur au démarrage de L'Herbier sonore");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_trouve_ffprobe_dans_les_candidates() {
        // Sur une machine de développement avec Homebrew, même avec un PATH
        // minimal façon Finder, ffprobe doit être résolu.
        let resolved = resolve_program("ffprobe");
        assert!(
            resolved.contains("ffprobe"),
            "résolution inattendue : {resolved}"
        );
    }

    #[test]
    fn resolve_laisse_les_chemins_tels_quels() {
        assert_eq!(resolve_program("/usr/bin/true"), "/usr/bin/true");
        assert_eq!(resolve_program("C:\\tools\\ffmpeg.exe"), "C:\\tools\\ffmpeg.exe");
    }

    #[test]
    fn resolve_renvoie_le_nom_si_introuvable() {
        // Programme inexistant : le nom repart tel quel (l'appel échouera
        // côté commande, message d'erreur inchangé).
        assert_eq!(resolve_program("binaire-sans-existence-xyz"), "binaire-sans-existence-xyz");
    }
}
