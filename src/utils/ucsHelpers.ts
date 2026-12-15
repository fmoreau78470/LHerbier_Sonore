import type { UcsCategory } from '../types';

/** Supprime les diacritiques (é -> e, ç -> c, à -> a...). */
export function removeAccents(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Normalisation pour la recherche : minuscules + sans accents. */
export function normalizeForSearch(value: string): string {
  return removeAccents(value).toLowerCase().trim();
}

/**
 * Recherche tolérante aux accents et à la casse dans la base UCS.
 * Tous les termes saisis doivent correspondre (ET logique), dans le CatID,
 * la catégorie, la sous-catégorie, le libellé ou les synonymes.
 * Priorisation : correspondance exacte ou préfixe sur le CatID, puis début
 * du libellé français (ou d'un de ses mots), puis simple inclusion ou
 * synonyme ; à priorité égale, tri alphabétique du libellé.
 */
export function searchCategories(
  categories: UcsCategory[],
  query: string,
  limit = 12,
): UcsCategory[] {
  const terms = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) {
    return categories.slice(0, limit);
  }
  const scored: { cat: UcsCategory; score: number }[] = [];
  for (const cat of categories) {
    const id = normalizeForSearch(cat.catId);
    const label = normalizeForSearch(cat.labelFr);
    const rest = normalizeForSearch([cat.category, cat.subcategory, ...cat.synonyms].join(' '));
    let score = 0;
    let matches = true;
    for (const term of terms) {
      let s: number;
      if (id === term || id.startsWith(term)) {
        s = 0; // exact ou préfixe sur le CatID
      } else if (label.startsWith(term) || ` ${label} `.includes(` ${term} `)) {
        s = 1; // début du libellé français (ou d'un de ses mots)
      } else if (id.includes(term) || label.includes(term) || rest.includes(term)) {
        s = 2; // inclusion, y compris synonymes
      } else {
        matches = false;
        break;
      }
      score = Math.max(score, s);
    }
    if (matches) scored.push({ cat, score });
  }
  scored.sort(
    (a, b) => a.score - b.score || a.cat.labelFr.localeCompare(b.cat.labelFr, 'fr'),
  );
  return scored.slice(0, limit).map((s) => s.cat);
}

/**
 * Ajoute un mot clé à la liste : nettoyage, déduplication (sans accents,
 * insensible à la casse) et plafond à 5 mots clés pour garder un nom lisible.
 * Retourne une nouvelle liste ; `added` indique si le mot a été retenu.
 */
export function addKeyword(
  keywords: string[],
  raw: string,
  max = 5,
): { list: string[]; added: boolean; reason?: 'vide' | 'doublon' | 'limite' } {
  const word = raw.trim().replace(/[,;]+$/, '').replace(/\s+/g, ' ');
  if (!word) return { list: keywords, added: false, reason: 'vide' };
  const key = normalizeForSearch(word);
  if (keywords.some((k) => normalizeForSearch(k) === key)) {
    return { list: keywords, added: false, reason: 'doublon' };
  }
  if (keywords.length >= max) {
    return { list: keywords, added: false, reason: 'limite' };
  }
  return { list: [...keywords, word], added: true };
}

/** Fuse deux listes de mots en évitant les doublons (sans accents, casse ignorée). */
export function mergeKeywords(a: string[], b: string[], max?: number): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const word of [...a, ...b]) {
    const key = normalizeForSearch(word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(word.trim());
  }
  return max !== undefined ? merged.slice(0, max) : merged;
}

/**
 * Nettoie un segment destiné au nom de fichier : séparateurs problématiques
 * remplacés par des espaces, symboles spéciaux supprimés (seuls restent
 * lettres, chiffres, espaces et tirets ; les apostrophes d'élision sont
 * soudées), espaces et tirets multiples compactés, accents supprimés en
 * option (case « Supprimer les accents » du panneau de catalogage).
 */
export function sanitizeFileNamePart(value: string, stripAccents = false): string {
  let out = value.trim();
  if (stripAccents) out = removeAccents(out);
  return out
    .replace(/[<>:"/\\|?*,;+_]+/g, ' ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/^[-\s]+|[-\s]+$/g, '');
}

/**
 * Construit le FXName : description courte suivie des mots clés d'écoute
 * (fusion sans doublon). Les mots de la description déjà présents dans les
 * mots clés ne sont pas répétés.
 */
export function buildFxName(description: string, keywords: string[], stripAccents = false): string {
  const desc = sanitizeFileNamePart(description, stripAccents);
  const words = mergeKeywords(
    desc ? desc.split(/[\s_-]+/).filter(Boolean) : [],
    keywords.map((k) => sanitizeFileNamePart(k, stripAccents)),
  );
  return sanitizeFileNamePart(words.join(' '), stripAccents);
}

/**
 * Génère le nom final au format UCS :
 * CatID_FXName_CreatorID_SourceID_Enregistreur_Microphone.wav — les segments
 * Enregistreur et Microphone (facultatifs) complètent le nom ; les segments
 * vides sont proprement omis ; pas d'underscores superflus.
 */
export function buildUcsFileName(parts: {
  catId?: string;
  fxName?: string;
  creatorId?: string;
  sourceId?: string;
  recorder?: string;
  microphone?: string;
  extension?: string;
  stripAccents?: boolean;
}): string {
  const strip = parts.stripAccents ?? false;
  const segments = [
    // CatID conservé tel quel (format UCS officiel : AMBSubn, pas AMBSUBN).
    sanitizeFileNamePart(parts.catId ?? ''),
    sanitizeFileNamePart(parts.fxName ?? '', strip),
    sanitizeFileNamePart(parts.creatorId ?? '', strip).toUpperCase(),
    sanitizeFileNamePart(parts.sourceId ?? '', strip),
    sanitizeFileNamePart(parts.recorder ?? '', strip),
    sanitizeFileNamePart(parts.microphone ?? '', strip),
  ].filter((s) => s.length > 0);
  const ext = (parts.extension ?? 'wav').replace(/^\./, '');
  return `${segments.join('_')}.${ext}`;
}

/** Formate une durée en secondes vers « m:ss.d ». */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
