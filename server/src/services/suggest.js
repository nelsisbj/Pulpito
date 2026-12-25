import { readJson } from '../lib/fsx.js';
import { QUOTES_FILE } from '../config.js';
import { foldText, formatReference, parseReference } from '../../../shared/references.js';
import { getVerse, getVersions, search } from '../providers/bolls.js';

let quotesPromise = null;
const recent = new Map();
const CROSS_VERSION_ALIASES = [
  {
    phrase: 'nao vivam como vivem',
    ref: { bookId: 45, chapter: 12, verseStart: 2, verseEnd: null },
  },
];

export function normalizePhrase(text) {
  return foldText(String(text ?? ''))
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scorePhrase(query, verse) {
  const q = normalizePhrase(query);
  const v = normalizePhrase(verse);
  if (!q || !v) return 0;
  if (v.includes(q)) {
    const atStart = v.startsWith(q);
    return atStart ? 1 : 0.93;
  }
  const qw = q.split(' ');
  const vw = v.split(' ');
  let prefix = 0;
  while (prefix < qw.length && prefix < vw.length && qw[prefix] === vw[prefix]) prefix += 1;
  const prefixScore = prefix / qw.length;
  const set = new Set(vw);
  const recall = qw.filter((w) => set.has(w)).length / qw.length;
  return Math.max(prefixScore * 0.96, recall * 0.78);
}

async function loadQuotes() {
  if (!quotesPromise) {
    quotesPromise = readJson(QUOTES_FILE, { quotes: [] })
      .then((data) => (Array.isArray(data?.quotes) ? data.quotes : []))
      .catch(() => []);
  }
  return quotesPromise;
}

function quoteToResult(quote, score) {
  return {
    ref: quote.ref || formatReference(quote),
    bookId: quote.bookId,
    chapter: quote.chapter,
    verseStart: quote.verseStart,
    verseEnd: quote.verseEnd || null,
    text: quote.text,
    translation: quote.translationLabel || quote.translation || 'ARA',
    translationId: quote.translation || 'ARA',
    translationLabel: quote.translationLabel || quote.translation || 'ARA',
    attribution: quote.attribution || '',
    score: Math.round(score * 100) / 100,
  };
}

function isYouVersionTranslation(translation) {
  return /^YV_\d+$/i.test(String(translation || ''));
}

/**
 * O índice local é ARA, mas a citação deve sair na versão escolhida.
 * Depois de identificar a referência, busca o mesmo trecho na tradução ativa.
 */
async function localizeMatch(raw, match, translation) {
  if (!translation || translation === 'ARA' || !match) return match;
  try {
    const verse = await getVerse(match, translation);
    if (!verse?.text) return null;
    return {
      ...match,
      text: verse.text,
      translation,
      translationLabel: verse.translationLabel || translation,
      attribution: verse.attribution || '',
      score: Math.max(match.score, scorePhrase(raw, verse.text)),
    };
  } catch {
    return null;
  }
}

async function matchCrossVersionAlias(raw, translation) {
  const normalized = normalizePhrase(raw);
  const alias = CROSS_VERSION_ALIASES.find(({ phrase }) => (
    normalized === phrase || normalized.startsWith(`${phrase} `)
  ));
  if (!alias) return null;

  try {
    const verse = await getVerse(alias.ref, translation);
    return {
      ...verse,
      ref: formatReference(alias.ref),
      score: 1,
    };
  } catch {
    return null;
  }
}

function pickBest(query, candidates) {
  const scored = [];
  for (const item of candidates) {
    const score = scorePhrase(query, item.text);
    if (score > 0.55) scored.push({ ...item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function pickExactPhrase(query, candidates) {
  const phrase = normalizePhrase(query);
  if (!phrase) return [];
  return candidates
    .filter((item) => normalizePhrase(item.text).includes(phrase))
    .map((item) => ({ ...item, score: 1 }));
}

async function searchAcrossPortugueseVersions(query, signal, preferredTranslation) {
  const groups = await getVersions();
  const translations = [...new Set(
    groups
      .filter((group) => /portugu/i.test(group.language))
      .flatMap((group) => group.translations
        .filter((translation) => (
          translation.provider !== 'youversion' ||
          translation.id === preferredTranslation
        ))
        .map((translation) => translation.id)),
  )];
  if (!translations.length) return null;

  const controllers = translations.map(() => new AbortController());
  const abortAll = () => controllers.forEach((controller) => controller.abort(signal?.reason));

  return new Promise((resolve, reject) => {
    let remaining = translations.length;
    let settled = false;
    const errors = [];
    const finish = (result, error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (result || signal?.aborted) abortAll();
      if (error) reject(error);
      else resolve(result);
    };
    const onAbort = () => finish(null);

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    translations.forEach((translation, index) => {
      search(translation, query, {
        limit: 3,
        whole: true,
        signal: controllers[index].signal,
      }).then((rows) => {
        if (settled) return;
        const match = pickExactPhrase(query, rows)[0];
        if (match) {
          finish({ ...match, translation: match.translation || translation });
          return;
        }
        remaining -= 1;
        if (!remaining) finish(null, errors[0]);
      }).catch((error) => {
        if (settled) return;
        errors.push(error);
        remaining -= 1;
        if (!remaining) finish(null, errors[0]);
      });
    });
  });
}

/**
 * Sugere o versículo que o pregador começou a citar.
 * Citações entre aspas pesquisam todas as versões em português; o restante usa o índice local ou a versão selecionada.
 */
export async function suggestVerse(query, { translation = 'ARA', signal, whole = false } = {}) {
  const raw = String(query || '').trim().replace(/\s+/g, ' ');
  if (raw.length < 8) return { query: raw, match: null, alternatives: [], source: 'none' };

  const words = normalizePhrase(raw).split(' ').filter(Boolean);
  if (words.length < 3) return { query: raw, match: null, alternatives: [], source: 'none' };

  const preferred = String(translation || 'ARA').toUpperCase();
  const cacheKey = `${whole ? 'all' : preferred}:${whole ? 'whole' : 'partial'}:${raw.toLowerCase()}`;
  const cacheAllowed = !isYouVersionTranslation(preferred);
  const cached = cacheAllowed ? recent.get(cacheKey) : null;
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.value;

  if (whole) {
    let match;
    try {
      match = await searchAcrossPortugueseVersions(raw, signal, preferred);
    } catch (err) {
      if (signal?.aborted) return { query: raw, match: null, alternatives: [], source: 'none' };
      throw err;
    }
    const value = {
      query: raw,
      match: match ? quoteToResult(match, match.score) : null,
      alternatives: [],
      source: match ? 'remote' : 'none',
    };
    if (cacheAllowed && !isYouVersionTranslation(match?.translation)) {
      recent.set(cacheKey, { at: Date.now(), value });
    }
    return value;
  }

  const local = await loadQuotes();
  const localScored = pickBest(raw, local);
  const localMatch = localScored[0] || null;
  let match = await matchCrossVersionAlias(raw, preferred);
  if (!match && localMatch?.score >= 0.82) {
    match = await localizeMatch(raw, localMatch, preferred);
  }
  let remoteScored = [];
  let source = 'local';

  if (!match || match.score < 0.82) {
    let remote = [];
    try {
      remote = await search(preferred, raw, { limit: 12, signal });
    } catch {
      if (signal?.aborted) return { query: raw, match: null, alternatives: [], source: 'none' };
    }
    remoteScored = pickBest(raw, remote);
    if (remoteScored[0] && (!match || remoteScored[0].score > match.score)) {
      match = remoteScored[0];
      source = 'remote';
    }
  }

  if (!match && localMatch) {
    match = await localizeMatch(raw, localMatch, preferred);
  }

  if (!match || match.score < 0.6) {
    const value = {
      query: raw,
      match: null,
      alternatives: (preferred === 'ARA' ? localScored : remoteScored)
        .slice(0, 3)
        .map((q) => quoteToResult(q, q.score)),
      source: 'none',
    };
    if (cacheAllowed) recent.set(cacheKey, { at: Date.now(), value });
    return value;
  }

  const candidates = preferred === 'ARA' ? [...localScored, ...remoteScored] : remoteScored;
  const alternatives = [...candidates, ...(match ? [match] : [])]
    .filter((item) => item.ref !== match.ref)
    .filter((item, index, arr) => arr.findIndex((x) => x.ref === item.ref) === index)
    .slice(0, 3)
    .map((q) => quoteToResult(q, q.score));

  const value = {
    query: raw,
    match: quoteToResult(match, match.score),
    alternatives,
    source,
  };
  if (cacheAllowed) recent.set(cacheKey, { at: Date.now(), value });
  if (recent.size > 200) {
    const oldest = [...recent.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) recent.delete(oldest[0]);
  }
  return value;
}

export function parseReferenceOrNull(text) {
  return parseReference(text);
}
