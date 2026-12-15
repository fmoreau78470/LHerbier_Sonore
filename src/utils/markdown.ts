/**
 * Rendu markdown minimal, sans dépendance, pour le mode d'emploi
 * (`public/mode-emploi.md`, servi en local et rendu aussi par GitHub).
 * Le HTML est d'abord échappé : le texte du manuel ne peut pas injecter
 * de balises. Sont pris en charge : titres 1 à 3, séparateurs, citations,
 * listes à puces et numérotées, tableaux, gras, italique, code inline,
 * liens.
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Échappement puis gras, italique, code inline et liens. */
function renderInline(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(
      /\[([^\]]+)\]\(([^)\s]+)\)/g,
      (_m, label: string, url: string) =>
        `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`,
    );
}

function renderTableRow(text: string): string {
  return text
    .split('|')
    .map((cell) => cell.trim())
    .filter((_, i, all) => !(i === 0 && all[0] === '') && !(i === all.length - 1 && all[all.length - 1] === ''))
    .map((cell) => `<td>${renderInline(cell)}</td>`)
    .join('');
}

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  const flushParagraph = (buf: string[]) => {
    if (buf.length) out.push(`<p>${buf.map(renderInline).join('<br>')}</p>`);
    buf.length = 0;
  };

  const paragraph: string[] = [];
  while (i < lines.length) {
    const line = lines[i];

    // Bloc de citation (>/…).
    if (line.startsWith('>')) {
      flushParagraph(paragraph);
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        quote.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${quote.map(renderInline).join('<br>')}</blockquote>`);
      continue;
    }

    // Titres.
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flushParagraph(paragraph);
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Séparateur.
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      flushParagraph(paragraph);
      out.push('<hr>');
      i += 1;
      continue;
    }

    // Tableau : ligne d'en-tête avec « | » suivie d'un séparateur |---|---|.
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flushParagraph(paragraph);
      out.push('<table><thead><tr>' + renderTableRow(line) + '</tr></thead>');
      i += 2;
      const body: string[] = [];
      while (i < lines.length && lines[i].includes('|')) {
        body.push(`<tr>${renderTableRow(lines[i])}</tr>`);
        i += 1;
      }
      out.push('<tbody>' + body.join('') + '</tbody></table>');
      continue;
    }

    // Listes à puces et numérotées.
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      flushParagraph(paragraph);
      const ordered = Boolean(numbered);
      const tag = ordered ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*[-*]\s+(.*)$/) ?? lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
        // Continuer seulement sur le même type de liste.
        const isOrdered = /^\s*\d+[.)]\s+/.test(lines[i]);
        if (!m || isOrdered !== ordered) break;
        items.push(`<li>${renderInline(m[1])}</li>`);
        i += 1;
      }
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    // Ligne vide : fin de paragraphe.
    if (line.trim() === '') {
      flushParagraph(paragraph);
      i += 1;
      continue;
    }

    paragraph.push(line.trim());
    i += 1;
  }
  flushParagraph(paragraph);
  return out.join('\n');
}
