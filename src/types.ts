export interface AudioMetadata {
  fileName: string;
  filePath: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  codec: string;
  format: string;
}

export interface UcsCategory {
  catId: string;
  category: string;
  subcategory: string;
  labelFr: string;
  synonyms: string[];
}

export interface FileEntry {
  name: string;
  path: string;
}

export interface AudioLevels {
  peakDbfs: number | null;
  lufsI: number | null;
}

export type Normalization = 'none' | 'peak' | 'lufs';

/**
 * Format de sortie de l'export :
 * - `source` : même conteneur et même codec PCM/lossless que la source ;
 * - `wav32f` / `wav24` / `wav16` : WAV PCM (32 bits flottant / 24 / 16 bits) ;
 * - `flac24` : FLAC 24 bits.
 */
export type OutputFormat = 'source' | 'wav32f' | 'wav24' | 'wav16' | 'flac24';

/** Mode de destination de l'export. */
export type ExportDestination = 'pick' | 'ucs';

export interface ExportRegionRequest {
  srcPath: string;
  startSec: number;
  endSec: number;
  fadeInMs: number;
  fadeOutMs: number;
  normalization: Normalization;
  targetDb: number;
  outputDir: string;
  outputFileName: string;
  /** Format de sortie (voir OutputFormat) ; absent = WAV 24 bits. */
  format?: OutputFormat;
  /** Filtre passe-haut à l'export, en Hz (0 ou absent = désactivé). */
  highPassHz?: number;
  /** Description libre : contexte (lieu, météo, matériel…). */
  comment?: string;
  /** FXName complet (title / INAM). */
  title?: string;
  /** CreatorID (artist / IART et origine BWF). */
  artist?: string;
  /** SourceID (album / IPRD). */
  album?: string;
  /** CatID + catégorie/sous-catégorie (genre / IGNR). */
  genre?: string;
  /** Mots clés d'écoute (repris dans le commentaire). */
  keywords?: string[];
  /** CatID officiel (rappel [UCS: …] et référence d'origine BWF). */
  catId?: string;
  /** Catégorie principale UCS (balise UCS_Category). */
  category?: string;
  /** Sous-catégorie UCS (balise UCS_SubCategory). */
  subcategory?: string;
  /** Lieu (localisation géographique). */
  place?: string;
  /** Enregistreur. */
  recorder?: string;
  /** Microphone. */
  microphone?: string;
  /** Perspective (Proche / Moyenne / Lointaine…). */
  perspective?: string;
}

export interface ExportResult {
  outputPath: string;
  peakGainDb: number | null;
  usedLoudnorm: boolean;
  ffmpegStderrTail: string;
}
