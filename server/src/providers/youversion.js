import { createHash } from 'node:crypto';
import { parseFragment } from 'parse5';
import { BOOKS, BOOK_BY_ID } from '../../../shared/books.js';
import { foldText } from '../../../shared/references.js';
import { cleanVerseHtml, cleanVerseText, escapeHtml } from '../lib/html.js';

const API_BASE = 'https://api.youversion.com/v1';
const USFM_BOOKS = [
  'GEN', 'EXO', 'LEV', 'NUM', 'DEU', 'JOS', 'JDG', 'RUT', '1SA', '2SA',
  '1KI', '2KI', '1CH', '2CH', 'EZR', 'NEH', 'EST', 'JOB', 'PSA', 'PRO',
  'ECC', 'SNG', 'ISA', 'JER', 'LAM', 'EZK', 'DAN', 'HOS', 'JOL', 'AMO',
  'OBA', 'JON', 'MIC', 'NAM', 'HAB', 'ZEP', 'HAG', 'ZEC', 'MAL', 'MAT',
  'MRK', 'LUK', 'JHN', 'ACT', 'ROM', '1CO', '2CO', 'GAL', 'EPH', 'PHP',
  'COL', '1TH', '2TH', '1TI', '2TI', 'TIT', 'PHM', 'HEB', 'JAS', '1PE',
  '2PE', '1JN', '2JN', '3JN', 'JUD', 'REV',
];
const BOOK_ID_BY_USFM = new Map(USFM_BOOKS.map((code, index) => [code, index + 1]));
const responseCache = new Map();
let versionById = new Map();

export class YouVersionError extends Error {
  constructor(message, status = 502, code = 'youversion_error') {
    super(message);
    this.name = 'YouVersionError';
    this.status = status;
    this.code = code;
  }
}

export function hasYouVersionKey() {
  return Boolean(process.env.YVP_APP_KEY?.trim());
}

function cacheLifetime(response) {
  const control = response.headers.get('cache-control') || '';
  if (/\b(private|no-cache|no-store)\b/i.test(control)) {
    return 0;
  }
  const maxAge = /\bmax-age=(\d+)\b/i.exec(control);
  if (!maxAge || response.headers.get('vary')?.trim() === '*') return 0;
  const age = Number(response.headers.get('age')) || 0;
  return Math.max(0, Number(maxAge[1]) - age) * 1000;
}

function responseCacheKey(url, appKey) {
  const fingerprint = createHash('sha256').update(appKey).digest('hex');
  return `${fingerprint}:${url}`;
}

async function requestJson(path, { params = {}, signal } = {}) {
  const appKey = process.env.YVP_APP_KEY?.trim();
  if (!appKey) {
    throw new YouVersionError('A integração YouVersion não está configurada no servidor.', 503, 'youversion_not_configured');
  }

  const url = new URL(`${API_BASE}${path}`);
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(name, String(item));
    } else if (value != null) {
      url.searchParams.set(name, String(value));
    }
  }

  const cacheKey = responseCacheKey(url.toString(), appKey);
  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  const abort = () => controller.abort(signal.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });

  try {
    const response = await fetch(url, {
      headers: {
        'X-YVP-App-Key': appKey,
        'Accept-Language': 'pt-BR',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const statuses = {
        401: ['A chave da YouVersion é inválida ou não está habilitada para a API.', 'youversion_unauthorized'],
        403: ['A versão bíblica não está licenciada para este app na YouVersion.', 'youversion_license_required'],
        404: ['A passagem ou versão não foi encontrada na YouVersion.', 'youversion_not_found'],
        429: ['A YouVersion limitou temporariamente as consultas. Tente novamente mais tarde.', 'youversion_rate_limited'],
      };
      const [message, code] = statuses[response.status] || [
        'A YouVersion não conseguiu atender à consulta agora.',
        'youversion_upstream_error',
      ];
      throw new YouVersionError(message, response.status === 404 ? 404 : response.status === 429 ? 429 : 502, code);
    }

    let value;
    try {
      value = await response.json();
    } catch {
      throw new YouVersionError('A YouVersion retornou uma resposta inválida.', 502, 'youversion_invalid_response');
    }

    const ttl = cacheLifetime(response);
    if (ttl > 0) {
      responseCache.set(cacheKey, { value, expiresAt: Date.now() + ttl });
      if (responseCache.size > 500) {
        const oldest = [...responseCache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
        if (oldest) responseCache.delete(oldest[0]);
      }
    }
    return value;
  } catch (error) {
    if (signal?.aborted) throw signal.reason || error;
    if (error instanceof YouVersionError) throw error;
    if (controller.signal.aborted) {
      throw new YouVersionError('A YouVersion demorou demais para responder. Tente novamente.', 504, 'youversion_timeout');
    }
    throw new YouVersionError('Não foi possível conectar à YouVersion. Tente novamente.', 502, 'youversion_unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function catalogItems(response) {
  return Array.isArray(response) ? response : Array.isArray(response?.data) ? response.data : [];
}

async function loadVersionCatalog() {
  const versions = [];
  versionById = new Map();
  let pageToken;
  const seenPageTokens = new Set();
  do {
    const response = await requestJson('/bibles', {
      params: {
        'language_ranges[]': 'pt',
        page_size: 99,
        page_token: pageToken,
      },
    });
    const data = catalogItems(response);
    for (const item of data) {
      const bibleId = Number(item.id);
      if (!Number.isInteger(bibleId) || bibleId < 1) continue;
      const code = String(item.localized_abbreviation || item.abbreviation || bibleId).trim();
      const id = `YV_${bibleId}`;
      const version = {
        id,
        code,
        name: String(item.localized_title || item.title || code).trim(),
        language: String(item.language_tag || 'pt'),
        provider: 'youversion',
        bibleId,
      };
      versions.push(version);
      versionById.set(id, version);
    }
    const nextPageToken = response?.next_page_token || response?.data?.next_page_token || null;
    if (nextPageToken && seenPageTokens.has(nextPageToken)) {
      throw new YouVersionError('A YouVersion repetiu a página do catálogo.', 502, 'youversion_invalid_pagination');
    }
    if (nextPageToken) seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (pageToken);

  return versions;
}

export async function getYouVersionVersions() {
  if (!hasYouVersionKey()) return [];
  const versions = await loadVersionCatalog();
  return versions.length
    ? [{ language: 'Português (YouVersion)', translations: versions }]
    : [];
}

function versionFor(id) {
  const key = String(id || '').trim().toUpperCase();
  const match = /^YV_(\d{1,10})$/.exec(key);
  if (!match) return null;
  const bibleId = Number(match[1]);
  return versionById.get(key) || {
    id: key,
    code: `YV${bibleId}`,
    name: `Bíblia YouVersion ${bibleId}`,
    bibleId,
  };
}

function unwrap(response) {
  return response?.data && !Array.isArray(response.data) ? response.data : response;
}

function parseVerseHtml(html) {
  const root = parseFragment(String(html || ''));
  const verses = [];
  let current = null;

  const finish = () => {
    if (!current) return;
    const text = cleanVerseText(current.parts.join(' '));
    if (text) verses.push({
      verse: current.verse,
      text,
      html: cleanVerseHtml(escapeHtml(text)),
      comment: '',
    });
    current = null;
  };

  const walk = (node) => {
    if (node.nodeName === '#text') {
      if (current) current.parts.push(node.value);
      return;
    }
    if (node.tagName === 'span') {
      const attrs = new Map((node.attrs || []).map((attr) => [attr.name, attr.value]));
      if (String(attrs.get('class') || '').split(/\s+/).includes('yv-v')) {
        finish();
        const verse = Number(attrs.get('v'));
        current = Number.isInteger(verse) && verse > 0 ? { verse, parts: [] } : null;
        return;
      }
    }
    if (node.tagName === 'br' && current) current.parts.push(' ');
    for (const child of node.childNodes || []) walk(child);
  };

  walk(root);
  finish();
  return verses;
}

function attributionFrom(metadata) {
  const attribution = String(metadata?.copyright || metadata?.promotional_content || '').trim();
  if (!attribution) {
    throw new YouVersionError(
      'A versão não informou a atribuição de direitos exigida para exibir o texto.',
      502,
      'youversion_attribution_missing',
    );
  }
  return attribution;
}

function usfmBook(bookId) {
  return USFM_BOOKS[Number(bookId) - 1] || null;
}

function parsePassageId(passageId) {
  const match = /^([A-Z0-9]{3})\.(\d+)(?:\.(\d+)(?:-(\d+))?)?$/.exec(String(passageId || '').toUpperCase());
  if (!match) return null;
  const bookId = BOOK_ID_BY_USFM.get(match[1]);
  if (!bookId) return null;
  return {
    bookId,
    chapter: Number(match[2]),
    verseStart: match[3] ? Number(match[3]) : null,
    verseEnd: match[4] ? Number(match[4]) : null,
  };
}

function normalizeSearchText(value) {
  return foldText(value)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function loadChapter(version, bookId, chapter, signal) {
  const bookCode = usfmBook(bookId);
  if (!bookCode) {
    throw new YouVersionError('Livro inválido para consulta bíblica.', 400, 'invalid_book');
  }

  const [passageResponse, metadataResponse] = await Promise.all([
    requestJson(`/bibles/${version.bibleId}/passages/${bookCode}.${chapter}`, {
      params: { format: 'html' },
      signal,
    }),
    requestJson(`/bibles/${version.bibleId}`, { signal }),
  ]);
  const passage = unwrap(passageResponse);
  const metadata = unwrap(metadataResponse);
  const verses = parseVerseHtml(passage?.content);
  if (!verses.length) {
    throw new YouVersionError('A YouVersion retornou um capítulo sem marcadores de versículo reconhecíveis.', 502, 'youversion_unparseable_passage');
  }

  const bookName = BOOK_BY_ID.get(bookId)?.name || '';
  return {
    translation: version.id,
    translationLabel: version.code,
    versionName: version.name,
    provider: 'youversion',
    attribution: attributionFrom(metadata),
    book: Number(bookId),
    bookId: Number(bookId),
    bookName,
    chapter: Number(chapter),
    verses,
  };
}

export async function getYouVersionChapter(translation, bookId, chapter, { signal } = {}) {
  const version = versionFor(translation);
  if (!version) return null;
  if (!hasYouVersionKey()) {
    throw new YouVersionError('Configure YVP_APP_KEY nas variáveis do servidor para usar essa versão.', 503, 'youversion_not_configured');
  }
  const book = BOOK_BY_ID.get(Number(bookId));
  const chapterNumber = Number(chapter);
  if (!book) throw new YouVersionError('Livro inválido.', 400, 'invalid_book');
  if (!Number.isInteger(chapterNumber) || chapterNumber < 1 || chapterNumber > book.chapters) {
    throw new YouVersionError(`Capítulo inválido para ${book.name}.`, 400, 'invalid_chapter');
  }
  return loadChapter(version, Number(bookId), chapterNumber, signal);
}

export async function searchYouVersion(translation, query, { limit = 20, whole = false, signal } = {}) {
  const version = versionFor(translation);
  if (!version) return null;
  const text = String(query || '').trim().slice(0, 100);
  if (!text) return [];

  const response = unwrap(await requestJson('/search-verses', {
    params: {
      query: text,
      bible_id: version.bibleId,
      page_size: Math.max(1, Math.min(99, Number(limit) || 20)),
    },
    signal,
  }));
  const results = Array.isArray(response?.verses)
    ? response.verses
    : Array.isArray(response?.data)
      ? response.data
      : Array.isArray(response)
        ? response
        : [];
  const matches = [];
  const chapters = new Map();
  for (const result of results) {
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    const ref = parsePassageId(result.passage_id || result.reference);
    if (!ref) continue;
    const chapterKey = `${ref.bookId}:${ref.chapter}`;
    let chapter = chapters.get(chapterKey);
    if (!chapter) {
      chapter = await loadChapter(version, ref.bookId, ref.chapter, signal);
      chapters.set(chapterKey, chapter);
    }
    const selected = chapter.verses.filter((verse) => (
      verse.verse >= (ref.verseStart || 1) &&
      verse.verse <= (ref.verseEnd || ref.verseStart || Number.MAX_SAFE_INTEGER)
    ));
    const passageText = selected.map((verse) => verse.text).join(' ');
    if (!passageText) continue;
    if (whole) {
      const normalizedQuery = normalizeSearchText(text);
      const normalizedPassage = normalizeSearchText(passageText);
      if (!normalizedQuery || !normalizedPassage.includes(normalizedQuery)) continue;
    }
    matches.push({
      translation: version.id,
      translationLabel: version.code,
      provider: 'youversion',
      attribution: chapter.attribution,
      bookId: ref.bookId,
      bookName: BOOKS[ref.bookId - 1]?.name || '',
      chapter: ref.chapter,
      verseStart: ref.verseStart,
      verseEnd: ref.verseEnd,
      text: passageText,
      html: cleanVerseHtml(escapeHtml(passageText)),
    });
    if (matches.length >= Math.max(1, Number(limit) || 20)) break;
  }
  return matches;
}

export async function randomYouVersionVerse(translation, { signal } = {}) {
  const version = versionFor(translation);
  if (!version) return null;
  const response = unwrap(await requestJson(`/bibles/${version.bibleId}/index`, { signal }));
  const passageIds = [];
  for (const book of response?.books || []) {
    for (const chapter of book.chapters || []) {
      for (const verse of chapter.verses || []) {
        if (verse.passage_id) passageIds.push(verse.passage_id);
      }
    }
  }
  if (!passageIds.length) {
    throw new YouVersionError('A versão não contém versículos disponíveis.', 404, 'youversion_not_found');
  }
  const ref = parsePassageId(passageIds[Math.floor(Math.random() * passageIds.length)]);
  if (!ref) throw new YouVersionError('A YouVersion retornou um índice inválido.', 502, 'youversion_invalid_index');
  const chapter = await loadChapter(version, ref.bookId, ref.chapter, signal);
  const verse = chapter.verses.find((item) => item.verse === ref.verseStart);
  if (!verse) throw new YouVersionError('Versículo não encontrado nesta versão.', 404, 'youversion_not_found');
  return {
    ...chapter,
    verseStart: verse.verse,
    verseEnd: null,
    verses: [verse],
    text: verse.text,
    html: verse.html,
  };
}
