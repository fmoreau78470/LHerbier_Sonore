import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import ucsData from '../data/ucs_fr.json';
import type {
  ExportDestination,
  ExportRegionRequest,
  Normalization,
  OutputFormat,
  UcsCategory,
} from '../types';
import {
  addKeyword,
  buildFxName,
  buildUcsFileName,
  sanitizeFileNamePart,
  searchCategories,
} from '../utils/ucsHelpers';
import {
  applyPreset,
  deleteCustomPreset,
  describePreset,
  getAllPresets,
  readCurrentExportSettings,
  saveCurrentAsPreset,
  settingsMatch,
} from '../utils/exportPresets';
import type { ExportPreset } from '../utils/exportPresets';
import type { RegionSelection } from './WaveformPlayer';
import AutocompleteInput, { rememberHistory } from './AutocompleteInput';

const CATEGORIES = ucsData as UcsCategory[];
const MAX_KEYWORDS = 5;

/** Extension attendue pour un format de sortie donné. */
function formatExtension(format: OutputFormat, sourcePath: string | null): string {
  if (format === 'flac24') return 'flac';
  if (format === 'source') {
    const ext = sourcePath?.split('.').pop()?.toLowerCase() ?? '';
    if (['wav', 'aiff', 'aif', 'flac', 'caf', 'w64'].includes(ext)) return ext;
    return 'wav';
  }
  return 'wav';
}

interface CatalogPanelProps {
  /** Chemin utilisé pour l'export : la source originale (jamais le WAV temporaire AIFF). */
  exportPath: string | null;
  /** Durée totale de la source (export du fichier entier si aucune région). */
  durationSec: number | null;
  region: RegionSelection | null;
  /** Format de sortie choisi dans Paramètres (sert à l'extension du nom final). */
  outputFormat: OutputFormat;
  /** Racine de la bibliothèque (destination « Arborescence UCS »), réglée dans Paramètres. */
  ucsRoot: string;
  /** Marque la source comme « traitée » dans la liste de gauche. */
  onProcessed: (sourcePath: string) => void;
  /** La source a été renommée sur place (déjà conforme UCS) : recharger le fichier. */
  onRenamed?: (newPath: string) => void;
}

export default function CatalogPanel({
  exportPath,
  durationSec,
  region,
  outputFormat,
  ucsRoot,
  onProcessed,
  onRenamed,
}: CatalogPanelProps) {
  const [catQuery, setCatQuery] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedCat, setSelectedCat] = useState<UcsCategory | null>(null);
  const [fxDescription, setFxDescription] = useState('');
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordDraft, setKeywordDraft] = useState('');
  const [keywordNotice, setKeywordNotice] = useState<string | null>(null);
  const [creatorId, setCreatorId] = useState(() => localStorage.getItem('herbier.creatorId') ?? '');
  const [sourceId, setSourceId] = useState(() => localStorage.getItem('herbier.sourceId') ?? '');
  const [freeDescription, setFreeDescription] = useState('');
  const [place, setPlace] = useState('');
  const [recorder, setRecorder] = useState('');
  const [microphone, setMicrophone] = useState('');
  const [perspective, setPerspective] = useState('');
  const [stripAccents, setStripAccents] = useState(true);
  const [exportStatus, setExportStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  // Coupe-bas actif (Hz, 0 = désactivé) : lu dans les Paramètres, resynchro-
  //nisé par l'événement `herbier:settings` pour le badge d'export.
  const [highPassHz, setHighPassHz] = useState(
    () => Number(localStorage.getItem('herbier.highPassFreq') ?? '0') || 0,
  );
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const keywordInputRef = useRef<HTMLInputElement | null>(null);
  // Menu des préréglages d'export (chevron du bouton d'export).
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [presets, setPresets] = useState<ExportPreset[]>(() => getAllPresets());
  const [currentExportSettings, setCurrentExportSettings] = useState(() =>
    readCurrentExportSettings(),
  );
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const presetMenuRef = useRef<HTMLDivElement | null>(null);

  /** Relecture des préréglages et des réglages courants depuis le localStorage. */
  const refreshPresetState = () => {
    setPresets(getAllPresets());
    setCurrentExportSettings(readCurrentExportSettings());
  };

  // Resynchronisation du coupe-bas quand les Paramètres le modifient.
  useEffect(() => {
    const sync = () =>
      setHighPassHz(Number(localStorage.getItem('herbier.highPassFreq') ?? '0') || 0);
    window.addEventListener('herbier:settings', sync);
    return () => window.removeEventListener('herbier:settings', sync);
  }, []);

  // Le menu reflète toujours les réglages à jour (modale Paramètres, autre
  // application de préréglage) pour marquer correctement le préréglage actif.
  useEffect(() => {
    const sync = () => setCurrentExportSettings(readCurrentExportSettings());
    window.addEventListener('herbier:settings', sync);
    return () => window.removeEventListener('herbier:settings', sync);
  }, []);

  // Menu ouvert : état à jour, fermeture au clic extérieur et sur Échap.
  useEffect(() => {
    if (!presetMenuOpen) return;
    refreshPresetState();
    const onDocMouseDown = (e: MouseEvent) => {
      if (presetMenuRef.current && !presetMenuRef.current.contains(e.target as Node)) {
        setPresetMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPresetMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [presetMenuOpen]);

  /** Applique un préréglage (réglages persistés + notification Paramètres/badge). */
  const choosePreset = (preset: ExportPreset) => {
    applyPreset(preset);
    refreshPresetState();
  };

  /** Applique puis exporte immédiatement avec le préréglage choisi. */
  const exportWithPreset = (preset: ExportPreset) => {
    applyPreset(preset);
    setPresetMenuOpen(false);
    // exportRegion relit le localStorage au démarrage : les valeurs du
    // préréglage viennent d'être écrites, l'export les utilise telles quelles.
    if (!exporting) void exportRegion();
  };

  /** Enregistre les réglages d'export courants comme préréglage personnalisé. */
  const commitPreset = () => {
    if (!presetNameDraft.trim()) return;
    saveCurrentAsPreset(presetNameDraft);
    setPresetNameDraft('');
    setSavingPreset(false);
    refreshPresetState();
  };

  /** Supprime un préréglage personnalisé. */
  const removePreset = (id: string) => {
    deleteCustomPreset(id);
    refreshPresetState();
  };

  const suggestions = useMemo(() => searchCategories(CATEGORIES, catQuery), [catQuery]);

  const fxName = useMemo(
    () => buildFxName(fxDescription, keywords, stripAccents),
    [fxDescription, keywords, stripAccents],
  );
  /** Pas encore de catégorie ni de description : aperçu d'exemple, style atténué. */
  const isSamplePreview = !selectedCat && fxName === '';
  const outputExtension = formatExtension(outputFormat, exportPath);
  const previewName = useMemo(
    () =>
      isSamplePreview
        ? buildUcsFileName({
            catId: 'UNCAT',
            fxName: 'Extrait',
            creatorId,
            sourceId,
            extension: outputExtension,
            stripAccents,
          })
        : buildUcsFileName({
            catId: selectedCat?.catId ?? '',
            fxName,
            creatorId,
            sourceId,
            recorder,
            microphone,
            extension: outputExtension,
            stripAccents,
          }),
    [isSamplePreview, selectedCat, fxName, creatorId, sourceId, recorder, microphone, outputExtension, stripAccents],
  );

  const persistIds = (creator: string, source: string) => {
    localStorage.setItem('herbier.creatorId', creator);
    localStorage.setItem('herbier.sourceId', source);
  };

  /**
   * Pré-remplissage depuis une source déjà conforme UCS : si le nom de la
   * source est `CatID_FXName_CreatorID[_SourceID].ext` et que le CatID existe
   * dans la base, la catégorie, la description, les identifiants (et les mots
   * clés, remis à zéro) sont repris du fichier. Sinon le formulaire reste tel quel.
   */
  const prefilledPathRef = useRef<string | null>(null);
  /** La source courante est déjà conforme UCS : l'export renomme sur place. */
  const [isUcsSource, setIsUcsSource] = useState(false);
  useEffect(() => {
    if (!exportPath || prefilledPathRef.current === exportPath) return;
    prefilledPathRef.current = exportPath;
    // Changement de fichier : le résultat de l'opération précédente
    // (renommage, archivage, export) n'a plus de sens ici.
    setExportStatus(null);
    setIsUcsSource(false);
    const base = exportPath.split(/[\\/]/).pop() ?? '';
    const stem = base.replace(/\.[^.]+$/, '');
    const parts = stem.split('_');
    if (parts.length < 2) return;
    // Le bloc CatID peut porter un suffixe -UserCategory : on teste le bloc
    // entier puis sa préfixe avant le tiret.
    const catBlock = parts[0];
    const candidates = [catBlock, catBlock.split('-')[0]];
    const found =
      CATEGORIES.find((c) => candidates.includes(c.catId)) ??
      CATEGORIES.find((c) =>
        candidates.some((t) => t.toLowerCase() === c.catId.toLowerCase()),
      );
    if (!found) return;
    const tail = parts.slice(1);
    // Segments : FXName_CreatorID[_SourceID[_Enregistreur[_Microphone]]] —
    // l'FXName ne contient jamais d'underscore (nettoyage) : CreatorID est
    // toujours le 2e segment. Le 3e n'est un SourceID que s'il a la forme
    // d'un identifiant (majuscules et chiffres, sans espace) : sinon c'est un
    // segment Enregistreur/Microphone (SourceID absent). Enregistreur et
    // Microphone ne sont de toute façon pas repris du nom : ils sont relus
    // dans les balises du fichier.
    const fxWords = tail.slice(0, 1);
    const creator = tail.length >= 2 ? tail[1] : '';
    const source = tail.length >= 3 && /^[A-Z0-9]+$/.test(tail[2]) ? tail[2] : '';
    const cleanId = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
    setIsUcsSource(true);
    setSelectedCat(found);
    setCatQuery('');
    setFxDescription(fxWords.join(' '));
    setKeywords([]);
    setKeywordDraft('');
    setKeywordNotice(null);
    if (creator) {
      const v = cleanId(creator);
      setCreatorId(v);
      localStorage.setItem('herbier.creatorId', v);
    }
    if (source) {
      const v = cleanId(source);
      setSourceId(v);
      localStorage.setItem('herbier.sourceId', v);
    }
    // Métadonnées individuelles : chaque champ structuré est relu dans sa
    // propre balise (UCS_* en ID3/TXXX ou Vorbis comment) ; la description
    // libre reçoit uniquement le commentaire (ICMT/bext) — jamais les champs
    // structurés. Ignoré si l'utilisateur a déjà changé de fichier entre-temps.
    void invoke<Record<string, string>>('read_source_tags', { path: exportPath })
      .then((tags) => {
        if (prefilledPathRef.current !== exportPath) return;
        // `...` = champ Origine et matériel volontairement laissé vide à
        // l'écriture : traité comme vide pour ne pas pré-remplir ni mémoriser.
        const tag = (key: string) => {
          const v = tags[key]?.trim() ?? '';
          return v === '...' ? '' : v;
        };
        setFreeDescription(tag('comment'));
        setPlace(tag('UCS_Location'));
        setRecorder(tag('UCS_Recorder'));
        setMicrophone(tag('UCS_Microphone'));
        setPerspective(tag('UCS_MicPerspective'));
        const keywordsFromTags = tag('UCS_Keywords')
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, MAX_KEYWORDS);
        setKeywords(keywordsFromTags);
        const artist = cleanId(tag('artist'));
        if (artist) {
          setCreatorId(artist);
          localStorage.setItem('herbier.creatorId', artist);
        }
        const album = cleanId(tag('album'));
        if (album) {
          setSourceId(album);
          localStorage.setItem('herbier.sourceId', album);
        }
      })
      .catch(() => {
        if (prefilledPathRef.current === exportPath) setFreeDescription('');
      });
  }, [exportPath]);

  const commitKeyword = () => {
    const result = addKeyword(keywords, keywordDraft, MAX_KEYWORDS);
    if (result.added) {
      setKeywords(result.list);
      setKeywordDraft('');
      setKeywordNotice(null);
    } else if (result.reason === 'doublon') {
      setKeywordNotice('Mot clé déjà présent.');
    } else if (result.reason === 'limite') {
      setKeywordNotice(`Maximum ${MAX_KEYWORDS} mots clés.`);
    }
  };

  const onKeywordKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      e.preventDefault();
      commitKeyword();
    } else if (e.key === 'Backspace' && keywordDraft === '' && keywords.length > 0) {
      setKeywords((k) => k.slice(0, -1));
      setKeywordNotice(null);
    }
  };

  const exportRegion = async () => {
    if (!exportPath) {
      setExportStatus({ kind: 'err', text: 'Chargez d’abord un fichier audio.' });
      return;
    }
    const hasRegion = region !== null && region.end - region.start >= 0.05;
    if (!hasRegion && (durationSec === null || durationSec <= 0)) {
      setExportStatus({ kind: 'err', text: 'Durée du fichier inconnue : rechargez-le.' });
      return;
    }
    if (!selectedCat) {
      setExportStatus({ kind: 'err', text: 'Choisissez une catégorie UCS (CatID).' });
      return;
    }
    // Chaque clic sur le bouton d'export mémorise les valeurs renseignées
    // dans les historiques d'autocomplétion (sans doublon).
    rememberOriginHistory();
    const metadata = {
      comment: freeDescription,
      title: fxName,
      artist: creatorId,
      album: sourceId,
      genre: `${selectedCat.catId} - ${selectedCat.category}${
        selectedCat.subcategory ? ` (${selectedCat.subcategory})` : ''
      }`,
      keywords,
      catId: selectedCat.catId,
      category: selectedCat.category,
      subcategory: selectedCat.subcategory,
      place,
      recorder,
      microphone,
      perspective,
    };
    // Source déjà conforme UCS : simple renommage sur place (compléter ou
    // corriger le catalogage), sans réencodage — ni format, ni normalisation.
    if (isUcsSource && exportPath) {
      setExporting(true);
      setExportStatus(null);
      try {
        const ext = formatExtension('source', exportPath);
        const newName = buildUcsFileName({
          catId: selectedCat.catId,
          fxName,
          creatorId,
          sourceId,
          recorder,
          microphone,
          extension: ext,
          stripAccents,
        });
        // Les métadonnées complètes sont réécrites dans le fichier (copie de
        // flux, sans réencodage) ; le fichier est déplacé seulement si le nom
        // a changé.
        const result = await invoke<{
          newPath: string;
          metadataUpdated: boolean;
          warning: string | null;
        }>('rename_source', {
          srcPath: exportPath,
          newName,
          metadata,
        });
        onProcessed(exportPath);
        setExportStatus({
          kind: result.warning ? 'err' : 'ok',
          text: result.warning
            ? `Fichier renommé, mais ${result.warning}`
            : `Fichier renommé : ${result.newPath}`,
        });
        onRenamed?.(result.newPath);
      } catch (err) {
        setExportStatus({ kind: 'err', text: `Échec du renommage : ${String(err)}` });
      } finally {
        setExporting(false);
      }
      return;
    }
    // Réglages lus au moment du clic (ils vivent dans les Paramètres).
    const destination: ExportDestination =
      localStorage.getItem('herbier.destination') === 'ucs' ? 'ucs' : 'pick';
    const normalizationEnabled = localStorage.getItem('herbier.normalizeEnabled') !== '0';
    const savedNormalization = localStorage.getItem('herbier.normalization') as Normalization | null;
    const targetDb = Number(localStorage.getItem('herbier.targetDb') ?? '-1');
    // Destination : racine UCS + catégorie de 1er niveau (dossier créé par
    // l'export), ou dossier choisi dans une boîte de dialogue.
    let outputDir: string;
    if (destination === 'ucs') {
      if (!ucsRoot) {
        setExportStatus({
          kind: 'err',
          text: 'Renseignez d’abord la racine UCS dans les Paramètres (bouton en haut à droite).',
        });
        return;
      }
      outputDir = `${ucsRoot.replace(/[\\/]+$/, '')}/${sanitizeFileNamePart(
        selectedCat.category.toUpperCase(),
      )}`;
    } else {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const dir = await open({ directory: true, title: 'Dossier d’export des extraits' });
      if (typeof dir !== 'string') return;
      outputDir = dir;
    }

    setExporting(true);
    setExportStatus(null);
    try {
      const clampFade = (v: number) => Math.max(0, Math.min(200, Math.round(v)));
      const fadeInMs = clampFade(Number(localStorage.getItem('herbier.fadeInMs') ?? '5') || 0);
      const fadeOutMs = clampFade(Number(localStorage.getItem('herbier.fadeOutMs') ?? '5') || 0);
      const highPassHz = Number(localStorage.getItem('herbier.highPassFreq') ?? '0') || 0;
      const request: ExportRegionRequest = {
        srcPath: exportPath,
        startSec: hasRegion ? region.start : 0,
        endSec: hasRegion ? region.end : (durationSec as number),
        fadeInMs,
        fadeOutMs,
        highPassHz,
        normalization: normalizationEnabled
          ? savedNormalization === 'lufs'
            ? 'lufs'
            : 'peak'
          : 'none',
        targetDb: Number.isFinite(targetDb) ? targetDb : -1,
        outputDir,
        outputFileName: previewName,
        format: outputFormat,
        // Métadonnées embarquées (RIFF INFO/BWF, lisibles par Soundly,
        // Soundminer, Reaper).
        ...metadata,
      };
      const result = await invoke<{ outputPath: string }>('export_region', { request });
      onProcessed(exportPath);
      setExportStatus({
        kind: 'ok',
        text: `Extrait exporté (${hasRegion ? 'région' : 'fichier entier'}) : ${result.outputPath}`,
      });
    } catch (err) {
      setExportStatus({ kind: 'err', text: `Échec de l’export : ${String(err)}` });
    } finally {
      setExporting(false);
    }
  };

  /**
   * Archive une source déjà conforme UCS : copie telle quelle (nom inchangé,
   * la source est conservée) vers la destination d'archivage — racine UCS +
   * catégorie de 1er niveau, ou dossier choisi dans une boîte de dialogue.
   */
  const archiveFile = async () => {
    if (!exportPath) {
      setExportStatus({ kind: 'err', text: 'Chargez d’abord un fichier audio.' });
      return;
    }
    const destination: ExportDestination =
      localStorage.getItem('herbier.destination') === 'ucs' ? 'ucs' : 'pick';
    let outputDir: string;
    if (destination === 'ucs') {
      if (!ucsRoot) {
        setExportStatus({
          kind: 'err',
          text: 'Renseignez d’abord la racine UCS dans les Paramètres (bouton en haut à droite).',
        });
        return;
      }
      if (!selectedCat) {
        setExportStatus({
          kind: 'err',
          text: 'Choisissez une catégorie UCS (CatID) pour archiver dans l’arborescence.',
        });
        return;
      }
      outputDir = `${ucsRoot.replace(/[\\/]+$/, '')}/${sanitizeFileNamePart(
        selectedCat.category.toUpperCase(),
      )}`;
    } else {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const dir = await open({ directory: true, title: 'Dossier d’archivage' });
      if (typeof dir !== 'string') return;
      outputDir = dir;
    }
    setExporting(true);
    setExportStatus(null);
    try {
      const result = await invoke<{
        newPath: string;
        metadataUpdated: boolean;
        warning: string | null;
      }>('copy_source', {
        srcPath: exportPath,
        destDir: outputDir,
        // Identifiants du partage d'archive (NAS), réglés dans les Paramètres.
        username: localStorage.getItem('herbier.nasUser') || null,
        password: localStorage.getItem('herbier.nasPassword') || null,
      });
      onProcessed(exportPath);
      setExportStatus({
        kind: result.warning ? 'err' : 'ok',
        text: result.warning
          ? `Fichier copié, mais ${result.warning}`
          : `Fichier archivé (copie) : ${result.newPath}`,
      });
      onRenamed?.(result.newPath);
    } catch (err) {
      setExportStatus({ kind: 'err', text: `Échec de la copie : ${String(err)}` });
    } finally {
      setExporting(false);
    }
  };

  const chooseSuggestion = (cat: UcsCategory) => {
    setSelectedCat(cat);
    setCatQuery('');
    setShowSuggestions(false);
  };

  /** Repart de zéro pour un nouveau catalogage : tout est vidé sauf le CreatorID. */
  const resetCatalog = () => {
    setSelectedCat(null);
    setCatQuery('');
    setShowSuggestions(false);
    setFxDescription('');
    setKeywords([]);
    setKeywordDraft('');
    setKeywordNotice(null);
    setFreeDescription('');
    setPlace('');
    setRecorder('');
    setMicrophone('');
    setPerspective('');
    setSourceId('');
    localStorage.setItem('herbier.sourceId', '');
    setExportStatus(null);
  };

  /** Mémorise les valeurs « Origine et matériel » dans les historiques. */
  const rememberOriginHistory = () => {
    rememberHistory('creator', creatorId);
    rememberHistory('source', sourceId);
    rememberHistory('place', place);
    rememberHistory('recorder', recorder);
    rememberHistory('mic', microphone);
    rememberHistory('perspective', perspective);
  };

  return (
    <aside className="w-[22rem] shrink-0 panel flex flex-col min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold tracking-wide">Catalogage UCS</h2>
        <button
          className="btn text-xs"
          onClick={resetCatalog}
          title="Vider la catégorie, la description, les mots clés, la description libre et le SourceID (le CreatorID est conservé)"
        >
          Réinitialiser
        </button>
      </div>

      {/* CatID */}
      <div className="relative">
        <span className="label">Catégorie (CatID)</span>
        {selectedCat ? (
          <div
            className="flex items-center justify-between rounded-lg px-3 py-2"
            style={{ background: 'var(--accent-soft)', border: '1px solid var(--border)' }}
          >
            <div>
              <div className="text-sm font-semibold" style={{ color: 'var(--accent-strong)' }}>
                {selectedCat.catId}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-soft)' }}>
                {selectedCat.labelFr}
              </div>
            </div>
            <button
              className="text-sm"
              style={{ color: 'var(--text-faint)' }}
              title="Changer de catégorie"
              onClick={() => setSelectedCat(null)}
            >
              ×
            </button>
          </div>
        ) : (
          <input
            className="input"
            placeholder="Rechercher : pluie, gravier, ambiance…"
            value={catQuery}
            onChange={(e) => {
              setCatQuery(e.target.value);
              setShowSuggestions(true);
              setActiveSuggestion(0);
            }}
            onFocus={() => setShowSuggestions(true)}
            onKeyDown={(e) => {
              if (!showSuggestions) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveSuggestion((i) => Math.min(i + 1, suggestions.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveSuggestion((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter' && suggestions[activeSuggestion]) {
                e.preventDefault();
                chooseSuggestion(suggestions[activeSuggestion]);
              } else if (e.key === 'Escape') {
                setShowSuggestions(false);
              }
            }}
            onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
          />
        )}
        {showSuggestions && !selectedCat && catQuery.trim() !== '' && (
          <div
            className="absolute z-10 mt-1 w-full rounded-lg overflow-y-auto"
            style={{ background: 'var(--bg-elev)', border: '1px solid var(--border)', maxHeight: 220 }}
          >
            {suggestions.length === 0 && (
              <div className="px-3 py-2 text-xs" style={{ color: 'var(--text-faint)' }}>
                Aucune catégorie trouvée.
              </div>
            )}
            {suggestions.map((cat, i) => (
              <div
                key={cat.catId}
                className={`suggestion ${i === activeSuggestion ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => chooseSuggestion(cat)}
              >
                <span
                  className="text-xs font-semibold px-1.5 py-0.5 rounded"
                  style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--accent-strong)' }}
                >
                  {cat.catId}
                </span>
                <span className="text-xs text-right flex-1" style={{ color: 'var(--text-soft)' }}>
                  {cat.labelFr}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* FXName */}
      <div>
        <span className="label">Description courte (FXName)</span>
        <input
          className="input"
          placeholder="ex. pluie fine sur les feuilles"
          value={fxDescription}
          onChange={(e) => setFxDescription(e.target.value)}
        />
        <label className="flex items-center gap-2 mt-2 text-xs" style={{ color: 'var(--text-soft)' }}>
          <input
            type="checkbox"
            checked={stripAccents}
            onChange={(e) => setStripAccents(e.target.checked)}
          />
          Supprimer les accents du nom de fichier
        </label>
      </div>

      {/* Mots clés d'écoute */}
      <div>
        <span className="label">Mots clés d’écoute (max {MAX_KEYWORDS})</span>
        <div
          className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-lg cursor-text"
          style={{ background: 'var(--bg-input)', border: '1px solid var(--border)' }}
          onClick={() => keywordInputRef.current?.focus()}
        >
          {keywords.map((word, i) => (
            <span key={`${word}-${i}`} className="chip">
              {word}
              <button
                title="Retirer"
                onClick={(e) => {
                  e.stopPropagation();
                  setKeywords((k) => k.filter((_, j) => j !== i));
                  setKeywordNotice(null);
                }}
              >
                ×
              </button>
            </span>
          ))}
          <input
            ref={keywordInputRef}
            className="flex-1 min-w-[8rem] bg-transparent outline-none text-sm px-1 py-0.5"
            style={{ color: 'var(--text)' }}
            placeholder={keywords.length === 0 ? 'Valider avec Entrée ou ,' : ''}
            value={keywordDraft}
            onChange={(e) => setKeywordDraft(e.target.value)}
            onKeyDown={onKeywordKeyDown}
          />
        </div>
        {keywordNotice && (
          <p className="text-xs mt-1" style={{ color: 'var(--danger)' }}>
            {keywordNotice}
          </p>
        )}
      </div>

      {/* Identifiants */}
      <div className="grid grid-cols-2 gap-3">
        <AutocompleteInput
          storageKey="creator"
          label="CreatorID"
          placeholder="MPR"
          maxLength={8}
          inputClassName="input uppercase"
          value={creatorId}
          onChange={(v) => {
            const clean = v.toUpperCase().replace(/[^A-Z0-9]/g, '');
            setCreatorId(clean);
            persistIds(clean, sourceId);
          }}
        />
        <AutocompleteInput
          storageKey="source"
          label="SourceID (optionnel)"
          placeholder="Projet ou session (ex. SOLOGNE)"
          maxLength={12}
          inputClassName="input uppercase"
          value={sourceId}
          onChange={(v) => {
            const clean = v.toUpperCase().replace(/[^A-Z0-9]/g, '');
            setSourceId(clean);
            persistIds(creatorId, clean);
          }}
        />
      </div>

      {/* Origine et matériel : écrites dans les métadonnées à l'export. */}
      <div>
        <span className="label">Origine et matériel</span>
        <div className="grid grid-cols-2 gap-3 mt-1">
          <AutocompleteInput
            storageKey="place"
            label="Lieu"
            placeholder="..."
            value={place}
            onChange={setPlace}
          />
          <AutocompleteInput
            storageKey="recorder"
            label="Enregistreur"
            placeholder="..."
            value={recorder}
            onChange={setRecorder}
          />
          <AutocompleteInput
            storageKey="mic"
            label="Microphone"
            placeholder="..."
            value={microphone}
            onChange={setMicrophone}
          />
          <AutocompleteInput
            storageKey="perspective"
            label="Perspective"
            placeholder="..."
            value={perspective}
            onChange={setPerspective}
            suggestions={['Proche', 'Moyenne', 'Lointaine']}
          />
        </div>
      </div>

      {/* Description libre */}
      <div>
        <span className="label">Description libre (écrite dans les métadonnées WAV)</span>
        <textarea
          className="textarea"
          placeholder="Lieu précis, météo, moment de la journée, micro/enregistreur utilisé…"
          value={freeDescription}
          onChange={(e) => setFreeDescription(e.target.value)}
        />
      </div>

      {/* Réglages de traitement : destination, format, normalisation et fondus
          vivent dans les Paramètres (bouton de l'en-tête). */}
      </div>

      {/* Pied épinglé : aperçu du nom final + export. */}
      <div className="flex flex-col gap-3 p-4 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
        <div>
          <span className="label">Nom final</span>
          <div
            className="filename-preview"
            style={isSamplePreview ? { color: 'var(--text-faint)', fontStyle: 'italic' } : undefined}
          >
            {previewName}
          </div>
        </div>

        {!selectedCat && (
          <p className="text-xs" style={{ color: 'var(--text-faint)' }}>
            Choisissez une catégorie (CatID) pour activer l’export.
          </p>
        )}

        <div className="flex gap-2 items-center">
          {!isUcsSource && highPassHz > 0 && (
            <span
              className="text-xs px-2 py-0.5 rounded whitespace-nowrap"
              style={{
                background: 'var(--accent-soft)',
                border: '1px solid var(--border)',
                color: 'var(--accent-strong)',
              }}
              title="Filtre passe-haut actif (réglage dans les Paramètres) — il sera appliqué à cet export"
            >
              HPF {highPassHz} Hz
            </span>
          )}
          {/* Bouton d'export splité : clic = export avec les réglages
              courants ; chevron = menu des préréglages d'export. */}
          <div className="relative flex-1 flex" ref={presetMenuRef}>
            <button
              className="btn btn-primary flex-1"
              style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0, borderRight: 'none' }}
              onClick={exportRegion}
              disabled={exporting || !exportPath || !selectedCat}
              title={
                isUcsSource
                  ? 'Fichier déjà conforme UCS : il sera renommé sur place (sans réencodage)'
                  : region
                    ? 'Exporter la région sélectionnée'
                    : 'Aucune région tracée : le fichier entier sera exporté'
              }
            >
              {exporting
                ? 'Export en cours…'
                : isUcsSource
                  ? 'Renommer le fichier'
                  : 'Exporter l’extrait'}
            </button>
            <button
              className="btn btn-primary"
              style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: 8, paddingRight: 8 }}
              onClick={() => setPresetMenuOpen((o) => !o)}
              disabled={exporting}
              title="Préréglages d’export (appliquer un réglage enregistré, en créer, en supprimer)"
              aria-haspopup="menu"
              aria-expanded={presetMenuOpen}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="M1 3l4 4 4-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {presetMenuOpen && (
              <div
                className="absolute bottom-full mb-1 w-full rounded-lg overflow-y-auto z-20 flex flex-col"
                role="menu"
                style={{
                  background: 'var(--bg-elev)',
                  border: '1px solid var(--border)',
                  maxHeight: 300,
                  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
                }}
              >
                {presets.map((preset) => {
                  const active = settingsMatch(preset, currentExportSettings);
                  return (
                    <div key={preset.id} className="flex items-stretch" role="none">
                      <button
                        className="suggestion flex-1"
                        role="menuitem"
                        style={{ textAlign: 'left', flexDirection: 'column', alignItems: 'stretch', gap: 2 }}
                        title={`Appliquer ce préréglage (réglages d'export des Paramètres) : ${describePreset(preset)}`}
                        onClick={() => choosePreset(preset)}
                      >
                        <span
                          className="text-xs font-medium"
                          style={active ? { color: 'var(--accent-strong)' } : undefined}
                        >
                          {preset.name}
                          {active ? ' — actif' : ''}
                        </span>
                        <span className="text-[10px]" style={{ color: 'var(--text-faint)' }}>
                          {describePreset(preset)}
                        </span>
                      </button>
                      <button
                        className="text-xs px-2"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-soft)' }}
                        title={`Exporter immédiatement avec « ${preset.name} »`}
                        onClick={() => exportWithPreset(preset)}
                      >
                        Export
                      </button>
                      {preset.custom && (
                        <button
                          className="text-sm px-2"
                          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-faint)' }}
                          title="Supprimer ce préréglage personnalisé"
                          onClick={() => removePreset(preset.id)}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
                <div style={{ borderTop: '1px solid var(--border)' }}>
                  {savingPreset ? (
                    <div className="flex items-center gap-1 p-2" onClick={(e) => e.stopPropagation()}>
                      <input
                        className="input flex-1 text-xs"
                        autoFocus
                        placeholder="Nom du préréglage"
                        maxLength={40}
                        value={presetNameDraft}
                        onChange={(e) => setPresetNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitPreset();
                          } else if (e.key === 'Escape') {
                            setSavingPreset(false);
                            setPresetNameDraft('');
                          }
                        }}
                      />
                      <button
                        className="btn text-xs"
                        onClick={commitPreset}
                        disabled={!presetNameDraft.trim()}
                      >
                        Enregistrer
                      </button>
                      <button
                        className="btn text-xs"
                        onClick={() => {
                          setSavingPreset(false);
                          setPresetNameDraft('');
                        }}
                      >
                        Annuler
                      </button>
                    </div>
                  ) : (
                    <button
                      className="w-full text-left px-3 py-2 text-xs"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-soft)' }}
                      title="Enregistrer les réglages d’export actuels (Paramètres) comme nouveau préréglage"
                      onClick={() => {
                        setSavingPreset(true);
                        setPresetNameDraft('');
                      }}
                    >
                      Nouveau préréglage (réglages actuels)…
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
          {isUcsSource && (
            <button
              className="btn flex-1"
              onClick={() => void archiveFile()}
              disabled={exporting || !exportPath}
              title="Copier le fichier tel quel (nom inchangé, source conservée) vers la destination d’archivage (réglage « destination » des Paramètres)"
            >
              Archiver
            </button>
          )}
        </div>
        {exportStatus && (
          <p
            className="text-xs leading-relaxed"
            style={{ color: exportStatus.kind === 'ok' ? 'var(--ok)' : 'var(--danger)' }}
          >
            {exportStatus.text}
          </p>
        )}
      </div>
    </aside>
  );
}
