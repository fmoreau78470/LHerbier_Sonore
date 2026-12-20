import { normalizeForSearch } from './ucsHelpers';

/** Entrée d'index UCS utilisée par la recherche et les filtres rapides. */
export interface UcsIndexEntry {
  catId?: string;
  userCategory?: string;
  categoryFr?: string;
  subCategoryFr?: string;
  fxName?: string;
  keywords?: string | readonly string[];
  creatorId?: string;
  sourceId?: string;
  location?: string;
  recorder?: string;
  microphone?: string;
  micPerspective?: string;
  description?: string;
  fileName?: string;
}

export type QuickFilterValue = string | readonly string[] | null | undefined;

/** Filtres applicatifs : plusieurs filtres sont combinés en ET. */
export interface QuickFilters {
  catId?: QuickFilterValue;
  /** Catégorie UCS, libellé ou sous-catégorie. */
  category?: QuickFilterValue;
  microphone?: QuickFilterValue;
  location?: QuickFilterValue;
  sourceId?: QuickFilterValue;
  micPerspective?: QuickFilterValue;
}

export type SearchFilters = QuickFilters;

export type SearchQueryNode =
  | { type: 'term'; value: string; exact: boolean }
  | { type: 'not'; operand: SearchQueryNode }
  | { type: 'and' | 'or'; left: SearchQueryNode; right: SearchQueryNode };

export type SearchQueryInput = string | SearchQueryNode | null | undefined;

type Token =
  | { type: 'term'; value: string; exact: boolean }
  | { type: 'and' | 'or' | 'not' | 'leftParen' | 'rightParen' };

const SEARCH_FIELDS = [
  'catId',
  'userCategory',
  'categoryFr',
  'subCategoryFr',
  'fxName',
  'keywords',
  'creatorId',
  'sourceId',
  'location',
  'recorder',
  'microphone',
  'micPerspective',
  'description',
  'fileName',
] as const;

const CATEGORY_FIELDS = ['catId', 'userCategory', 'categoryFr', 'subCategoryFr'] as const;

function normalizeSearchText(value: string): string {
  return normalizeForSearch(value).replace(/\s+/g, ' ');
}

function toStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

function wordToken(word: string): Token {
  switch (word.toUpperCase()) {
    case 'AND':
    case 'ET':
      return { type: 'and' };
    case 'OR':
    case 'OU':
      return { type: 'or' };
    case 'NOT':
      return { type: 'not' };
    default:
      return { type: 'term', value: word, exact: false };
  }
}

/**
 * Découpe la requête sans exiger qu'elle soit valide. Une guillemet non
 * fermée est donc lue jusqu'à la fin et un signe `-` isolé devient un NOT
 * incomplet, que le parser ignorera.
 */
function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const char = input[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === '(') {
      tokens.push({ type: 'leftParen' });
      index += 1;
      continue;
    }
    if (char === ')') {
      tokens.push({ type: 'rightParen' });
      index += 1;
      continue;
    }
    if (
      char === '-' &&
      (index === 0 || /\s/.test(input[index - 1]) || input[index - 1] === '(')
    ) {
      tokens.push({ type: 'not' });
      index += 1;
      continue;
    }
    if (char === '"') {
      let value = '';
      index += 1;
      while (index < input.length) {
        const current = input[index];
        if (current === '\\' && index + 1 < input.length) {
          value += input[index + 1];
          index += 2;
        } else if (current === '"') {
          index += 1;
          break;
        } else {
          value += current;
          index += 1;
        }
      }
      tokens.push({ type: 'term', value, exact: true });
      continue;
    }

    const start = index;
    while (index < input.length && !/[\s()"]/.test(input[index])) {
      index += 1;
    }
    tokens.push(wordToken(input.slice(start, index)));
  }

  return tokens;
}

/** Parser descendant : NOT > ET/AND > OU/OR, avec ET implicite. */
class QueryParser {
  private position = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): SearchQueryNode | null {
    return this.parseOr();
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private parseOr(): SearchQueryNode | null {
    let left = this.parseAnd();
    while (this.peek()?.type === 'or') {
      this.position += 1;
      const right = this.parseAnd();
      if (right) {
        left = left ? { type: 'or', left, right } : right;
      }
    }
    return left;
  }

  private parseAnd(): SearchQueryNode | null {
    let left = this.parseUnary();
    while (this.position < this.tokens.length) {
      const token = this.peek();
      if (!token || token.type === 'or' || token.type === 'rightParen') break;

      if (token.type === 'and') {
        this.position += 1;
        const right = this.parseUnary();
        if (right) {
          left = left ? { type: 'and', left, right } : right;
        }
        continue;
      }

      if (token.type === 'term' || token.type === 'leftParen' || token.type === 'not') {
        const right = this.parseUnary();
        if (right) {
          left = left ? { type: 'and', left, right } : right;
        }
        continue;
      }

      // Un opérateur orphelin est ignoré pendant la frappe.
      this.position += 1;
    }
    return left;
  }

  private parseUnary(): SearchQueryNode | null {
    if (this.peek()?.type === 'not') {
      this.position += 1;
      const operand = this.parseUnary();
      return operand ? { type: 'not', operand } : null;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): SearchQueryNode | null {
    const token = this.peek();
    if (!token) return null;

    if (token.type === 'term') {
      this.position += 1;
      return token.value ? { type: 'term', value: token.value, exact: token.exact } : null;
    }

    if (token.type === 'leftParen') {
      this.position += 1;
      const node = this.parseOr();
      if (this.peek()?.type === 'rightParen') this.position += 1;
      // Une parenthèse ouverte non fermée conserve son expression interne.
      return node;
    }

    // Parenthèse fermante ou opérateur sans opérande : récupération tolérante.
    this.position += 1;
    return null;
  }
}

/** Parse une requête, y compris les requêtes partielles en cours de frappe. */
export function parseSearchQuery(input: string): SearchQueryNode | null {
  if (!input) return null;
  return new QueryParser(tokenize(input)).parse();
}

function isWordCharacter(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

/** Recherche une phrase exacte, sans la confondre avec un préfixe de mot. */
function includesExactPhrase(field: string, phrase: string): boolean {
  let from = 0;
  while (from <= field.length - phrase.length) {
    const index = field.indexOf(phrase, from);
    if (index < 0) return false;
    const before = field[index - 1];
    const after = field[index + phrase.length];
    if (!isWordCharacter(before) && !isWordCharacter(after)) return true;
    from = index + 1;
  }
  return false;
}

function searchableFields(entry: UcsIndexEntry): string[] {
  const fields: string[] = [];
  for (const field of SEARCH_FIELDS) {
    const values = toStrings(entry[field]);
    const candidates = field === 'keywords' ? [values.join(' ')] : values;
    for (const value of candidates) {
      const normalized = normalizeSearchText(value);
      if (normalized) fields.push(normalized);
    }
  }
  return fields;
}

function evaluateNode(node: SearchQueryNode, fields: readonly string[]): boolean {
  switch (node.type) {
    case 'term': {
      const term = normalizeSearchText(node.value);
      if (!term) return true;
      return fields.some((field) =>
        node.exact ? includesExactPhrase(field, term) : field.includes(term),
      );
    }
    case 'not':
      return !evaluateNode(node.operand, fields);
    case 'and':
      return evaluateNode(node.left, fields) && evaluateNode(node.right, fields);
    case 'or':
      return evaluateNode(node.left, fields) || evaluateNode(node.right, fields);
    default:
      return true;
  }
}

/**
 * Évalue une requête sur tous les champs d'une entrée. Une requête vide ou
 * incomplète ne filtre pas ; les accents et la casse sont ignorés.
 */
export function evaluateSearchQuery(
  entry: UcsIndexEntry,
  query: SearchQueryInput = '',
): boolean {
  const node = typeof query === 'string' ? parseSearchQuery(query) : query;
  if (!node) return true;
  return evaluateNode(node, searchableFields(entry));
}

function filterValues(value: QuickFilterValue): string[] {
  return toStrings(value)
    .map(normalizeSearchText)
    .filter((item) => item.length > 0);
}

function matchesFilter(actual: unknown, expected: QuickFilterValue): boolean {
  const expectedValues = filterValues(expected);
  if (expectedValues.length === 0) return true;
  const actualValues = toStrings(actual).map(normalizeSearchText);
  return expectedValues.some((expectedValue) => actualValues.includes(expectedValue));
}

function matchesCategory(entry: UcsIndexEntry, expected: QuickFilterValue): boolean {
  const expectedValues = filterValues(expected);
  if (expectedValues.length === 0) return true;
  return CATEGORY_FIELDS.some((field) => matchesFilter(entry[field], expectedValues));
}

/** Vérifie les filtres rapides, combinés en ET ; un tableau vaut un OU. */
export function matchesQuickFilters(
  entry: UcsIndexEntry,
  filters: QuickFilters = {},
): boolean {
  return (
    matchesFilter(entry.catId, filters.catId) &&
    matchesCategory(entry, filters.category) &&
    matchesFilter(entry.microphone, filters.microphone) &&
    matchesFilter(entry.location, filters.location) &&
    matchesFilter(entry.sourceId, filters.sourceId) &&
    matchesFilter(entry.micPerspective, filters.micPerspective)
  );
}

/** Combine la recherche booléenne et les filtres rapides en ET. */
export function matchesUcsIndexEntry(
  entry: UcsIndexEntry,
  query: SearchQueryInput = '',
  filters: QuickFilters = {},
): boolean {
  return matchesQuickFilters(entry, filters) && evaluateSearchQuery(entry, query);
}

/** Filtre une liste d'index UCS en conservant son type d'entrée. */
export function filterUcsIndex<T extends UcsIndexEntry>(
  entries: readonly T[],
  query: SearchQueryInput = '',
  filters: QuickFilters = {},
): T[] {
  const node = typeof query === 'string' ? parseSearchQuery(query) : query;
  return entries.filter(
    (entry) => matchesQuickFilters(entry, filters) && evaluateSearchQuery(entry, node),
  );
}

/** Filtre seulement les filtres rapides, sans requête textuelle. */
export function applyQuickFilters<T extends UcsIndexEntry>(
  entries: readonly T[],
  filters: QuickFilters,
): T[] {
  return entries.filter((entry) => matchesQuickFilters(entry, filters));
}

export const parseQuery = parseSearchQuery;
export const evaluateQuery = evaluateSearchQuery;
export const matchesQuery = evaluateSearchQuery;
export const filterUcsEntries = filterUcsIndex;
