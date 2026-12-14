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

export interface FolderEntry {
  name: string;
  path: string;
}

export interface DirListing {
  folders: FolderEntry[];
  files: FileEntry[];
}

export interface AudioLevels {
  peakDbfs: number | null;
  lufsI: number | null;
}

export type Normalization = 'none' | 'peak' | 'lufs';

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
}

export interface ExportResult {
  outputPath: string;
  peakGainDb: number | null;
  usedLoudnorm: boolean;
  ffmpegStderrTail: string;
}
