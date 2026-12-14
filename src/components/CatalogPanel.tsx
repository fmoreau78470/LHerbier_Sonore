import { useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import ucsData from '../data/ucs_sample_fr.json';
import type { ExportRegionRequest, Normalization, UcsCategory } from '../types';
import {
  addKeyword,
  buildFxName,
  buildUcsFileName,
  searchCategories,
} from '../utils/ucsHelpers';
import type { RegionSelection } from './WaveformPlayer';

const CATEGORIES = ucsData as UcsCategory[];
const MAX_KEYWORDS = 5;

interface CatalogPanelProps {
  audioPath: string | null;
  region: RegionSelection | null;
}

export default function CatalogPanel({ audioPath, region }: CatalogPanelProps) {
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
  const [stripAccents, setStripAccents] = useState(true);
  const [fadeInMs, setFadeInMs] = useState(5);
  const [fadeOutMs, setFadeOutMs] = useState(5);
  const [normalization, setNormalization] = useState<Normalization>('peak');
  const [targetDb, setTargetDb] = useState(-1);
  const [exportStatus, setExportStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const keywordInputRef = useRef<HTMLInputElement | null>(null);

  const suggestions = useMemo(() => searchCategories(CATEGORIES, catQuery), [catQuery]);

  const fxName = useMemo(
    () => buildFxName(fxDescription, keywords, stripAccents),
    [fxDescription, keywords, stripAccents],
  );
  const previewName = useMemo(
    () =>
      buildUcsFileName({
        catId: selectedCat?.catId ?? '',
        fxName,
        creatorId,
        sourceId,
      }),
    [selectedCat, fxName, creatorId, sourceId],
  );

  const persistIds = (creator: string, source: string) => {
    localStorage.setItem('herbier.creatorId', creator);
    localStorage.setItem('herbier.sourceId', source);
  };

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
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      commitKeyword();
    } else if (e.key === 'Backspace' && keywordDraft === '' && keywords.length > 0) {
      setKeywords((k) => k.slice(0, -1));
      setKeywordNotice(null);
    }
  };

  const exportRegion = async () => {
    if (!audioPath || !region || region.end - region.start < 0.05) {
      setExportStatus({ kind: 'err', text: 'Sélectionnez d’abord une région sur la forme d’onde.' });
      return;
    }
    if (!selectedCat) {
      setExportStatus({ kind: 'err', text: 'Choisissez une catégorie UCS (CatID).' });
      return;
    }
    const { open } = await import('@tauri-apps/plugin-dialog');
    const dir = await open({ directory: true, title: 'Dossier d’export des extraits' });
    if (typeof dir !== 'string') return;

    setExporting(true);
    setExportStatus(null);
    try {
      const request: ExportRegionRequest = {
        srcPath: audioPath,
        startSec: region.start,
        endSec: region.end,
        fadeInMs,
        fadeOutMs,
        normalization,
        targetDb,
        outputDir: dir,
        outputFileName: previewName,
      };
      const result = await invoke<{ outputPath: string }>('export_region', { request });
      setExportStatus({ kind: 'ok', text: `Extrait exporté : ${result.outputPath}` });
    } catch (err) {
      setExportStatus({ kind: 'err', text: `Échec de l’export : ${String(err)}` });
    } finally {
      setExporting(false);
    }
  };

  const chooseSuggestion = (cat: UcsCategory) => {
    setSelectedCat(cat);
    setCatQuery('');
    setShowSuggestions(false);
  };

  return (
    <aside className="w-[22rem] shrink-0 overflow-y-auto p-4 panel flex flex-col gap-4">
      <h2 className="text-sm font-semibold tracking-wide">Catalogage UCS</h2>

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
                Aucune catégorie trouvée (échantillon UCS limité).
              </div>
            )}
            {suggestions.map((cat, i) => (
              <div
                key={cat.catId}
                className={`suggestion ${i === activeSuggestion ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => chooseSuggestion(cat)}
              >
                <span className="text-sm font-medium">{cat.catId}</span>
                <span className="text-xs text-right" style={{ color: 'var(--text-soft)' }}>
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
        <div>
          <span className="label">CreatorID</span>
          <input
            className="input uppercase"
            placeholder="MPR"
            maxLength={8}
            value={creatorId}
            onChange={(e) => {
              const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
              setCreatorId(v);
              persistIds(v, sourceId);
            }}
          />
        </div>
        <div>
          <span className="label">SourceID (optionnel)</span>
          <input
            className="input uppercase"
            placeholder="ZOOMF6"
            maxLength={12}
            value={sourceId}
            onChange={(e) => {
              const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
              setSourceId(v);
              persistIds(creatorId, v);
            }}
          />
        </div>
      </div>

      {/* Description libre */}
      <div>
        <span className="label">Description libre (contexte, non exportée)</span>
        <textarea
          className="textarea"
          placeholder="Moment de la journée, ambiance détaillée, micro utilisé…"
          value={freeDescription}
          onChange={(e) => setFreeDescription(e.target.value)}
        />
      </div>

      {/* Export */}
      <div className="flex flex-col gap-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className="label">Fondu entrée (ms)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={200}
              value={fadeInMs}
              onChange={(e) => setFadeInMs(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>
          <div>
            <span className="label">Fondu sortie (ms)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={200}
              value={fadeOutMs}
              onChange={(e) => setFadeOutMs(Math.max(0, Number(e.target.value) || 0))}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className="label">Normalisation</span>
            <select
              className="select"
              value={normalization}
              onChange={(e) => setNormalization(e.target.value as Normalization)}
            >
              <option value="none">Aucune</option>
              <option value="peak">Peak (dBFS)</option>
              <option value="lufs">LUFS intégrée</option>
            </select>
          </div>
          <div>
            <span className="label">Cible (dB)</span>
            <input
              className="input"
              type="number"
              step={0.5}
              value={targetDb}
              disabled={normalization === 'none'}
              onChange={(e) => setTargetDb(Number(e.target.value))}
            />
          </div>
        </div>

        <div>
          <span className="label">Nom final</span>
          <div className="filename-preview">{previewName}</div>
        </div>

        <button
          className="btn btn-primary"
          onClick={exportRegion}
          disabled={exporting || !audioPath}
        >
          {exporting ? 'Export en cours…' : 'Exporter l’extrait'}
        </button>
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
