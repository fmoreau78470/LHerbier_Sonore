/**
 * Vérification des mises à jour : la dernière version publiée est lue sur
 * l'API GitHub Releases du dépôt. Rien n'est téléchargé ni installé —
 * l'utilisateur ouvre la page des versions lui-même.
 */

const GITHUB_REPO = 'fmoreau78470/LHerbier_Sonore';
export const RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
const LATEST_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const LAST_CHECK_KEY = 'herbier.lastUpdateCheck';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface UpdateInfo {
  /** Version publiée plus récente que la version courante, sinon null. */
  latestVersion: string;
  /** Notes de publication (première ligne du corps, pour l'info-bulle). */
  notes: string;
}

/** Compare deux versions semver simples (« 0.1.17 »). */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/**
 * Vérifie la dernière version publiée. Retourne null si rien de plus récent,
 * en cas d'erreur réseau, ou si une vérification a déjà eu lieu il y a moins
 * de 24 h (horodatage en localStorage) — sauf si `force` est demandé.
 */
export async function checkForUpdate(
  currentVersion: string,
  force = false,
): Promise<UpdateInfo | null> {
  if (!force) {
    const last = Number(localStorage.getItem(LAST_CHECK_KEY) ?? '0');
    if (Number.isFinite(last) && Date.now() - last < CHECK_INTERVAL_MS) return null;
  }
  const res = await fetch(LATEST_API_URL, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: { tag_name?: string; name?: string; body?: string } = await res.json();
  localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
  const tag = data.tag_name ?? data.name ?? '';
  if (!tag || !isNewerVersion(tag, currentVersion)) return null;
  const notes = (data.body ?? '').split('\n').find((l) => l.trim() !== '') ?? '';
  return { latestVersion: tag.replace(/^v/i, ''), notes };
}
