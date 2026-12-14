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
  const results = categories.filter((cat) => {
    const haystack = normalizeForSearch(
      [cat.catId, cat.category, cat.subcategory, cat.labelFr, ...cat.synonyms].join(' '),
    );
    return terms.every((term) => haystack.includes(term));
  });
  // Tri : correspondance sur le CatID d'abord, puis ordre alphabétique du libellé.
  results.sort((a, b) => {
    const aId = normalizeForSearch(a.catId);
    const bId = normalizeForSearch(b.catId);
    const aIdHit = terms.some((t) => aId.includes(t)) ? 0 : 1;
    const bIdHit = terms.some((t) => bId.includes(t)) ? 0 : 1;
    if (aIdHit !== bIdHit) return aIdHit - bIdHit;
    return a.labelFr.localeCompare(b.labelFr, 'fr');
  });
  return results.slice(0, limit);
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
 * Nettoie un segment destiné au nom de fichier : caractères interdits
 * remplacés, espaces et tirets multiples compactés, accents supprimés
 * en option (case « Supprimer les accents » du panneau de catalogage).
 */
export function sanitizeFileNamePart(value: string, stripAccents = false): string {
  let out = value.trim();
  if (stripAccents) out = removeAccents(out);
  return out
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .trim();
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
 * Génère le nom final au format UCS : CatID_FXName_CreatorID_SourceID.wav.
 * Les segments vides sont proprement omis ; pas d'underscores superflus.
 */
export function buildUcsFileName(parts: {
  catId?: string;
  fxName?: string;
  creatorId?: string;
  sourceId?: string;
  extension?: string;
}): string {
  const segments = [
    sanitizeFileNamePart(parts.catId ?? '').toUpperCase(),
    sanitizeFileNamePart(parts.fxName ?? ''),
    sanitizeFileNamePart(parts.creatorId ?? '').toUpperCase(),
    sanitizeFileNamePart(parts.sourceId ?? ''),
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
