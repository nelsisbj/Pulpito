import { BOOKS, BOOK_ALIASES, BOOK_BY_ID } from './books.js';
import { formatReference } from './references.js';

const ADD_PREFIX = /^\/add(?:\s|$)/i;
const fold = (value) =>
  String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\./g, '')
    .trim();

const BOOK_BY_ABBREVIATION = new Map(
  BOOKS.map((book) => [fold(book.abbrev), book.id]),
);
BOOK_BY_ABBREVIATION.set('jo', 43);

export function resolveAddBookCode(code) {
  const value = String(code ?? '').trim();
  if (/^\d+$/.test(value)) return BOOK_BY_ID.has(Number(value)) ? Number(value) : null;
  const normalized = fold(value);
  return BOOK_BY_ABBREVIATION.get(normalized) || BOOK_ALIASES.get(normalized) || null;
}

export function getAddBookSuggestions(prefix) {
  const normalized = fold(prefix);
  if (!normalized) return [];
  return BOOKS
    .filter((book) =>
      [book.abbrev, book.name, ...book.aliases].some((value) => fold(value).startsWith(normalized)),
    )
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
    .map((book) => ({
      value: book.abbrev,
      label: book.name,
      detail: book.abbrev,
      bookId: book.id,
    }));
}

export function getAddChapterSuggestions(bookId, prefix = '') {
  const book = BOOK_BY_ID.get(Number(bookId));
  if (!book) return [];
  const normalized = String(prefix ?? '').trim();
  return Array.from({ length: book.chapters }, (_, index) => String(index + 1))
    .filter((chapter) => chapter.startsWith(normalized))
    .map((chapter) => ({
      value: chapter,
      label: `Capítulo ${chapter}`,
      detail: book.name,
    }));
}

export function getAddVerseSuggestions(verseNumbers, prefix = '', minimum = 1) {
  const normalized = String(prefix ?? '').trim();
  return [...new Set((verseNumbers || []).map(Number))]
    .filter((verse) => Number.isInteger(verse) && verse >= minimum && String(verse).startsWith(normalized))
    .sort((a, b) => a - b)
    .map((verse) => ({
      value: String(verse),
      label: `Versículo ${verse}`,
    }));
}

export function getAddCompletionContext(value) {
  const match = /\/add\b([^\r\n]*)$/i.exec(String(value ?? ''));
  if (!match || !/^\s/.test(match[1])) return null;

  const command = match[0];
  const body = match[1].trimStart();
  if (!body) return null;

  const separator = body.search(/\s/);
  if (separator < 0) {
    return { command, kind: 'book', prefix: body, replaceLength: body.length, appendSpace: true };
  }

  const bookCode = body.slice(0, separator);
  const bookId = resolveAddBookCode(bookCode);
  if (!bookId) {
    const restAfterCode = body.slice(separator);
    const hasFollowingToken = Boolean(restAfterCode.trim());
    const trailingLength = restAfterCode.length - restAfterCode.trimEnd().length;
    return {
      command,
      kind: 'book',
      prefix: bookCode,
      replaceLength: bookCode.length + (hasFollowingToken ? 0 : trailingLength),
      appendSpace: !hasFollowingToken,
    };
  }
  const book = BOOK_BY_ID.get(bookId);

  const rawRest = body.slice(separator).trimStart();
  const rest = rawRest.trimEnd();
  const trailingLength = rawRest.length - rest.length;
  if (!rest) return { command, kind: 'chapter', bookId, bookName: book.name, prefix: '', replaceLength: 0 };

  const chapterMatch = /^(\d*)(?::(.*))?$/.exec(rest);
  if (!chapterMatch) {
    if (!/^\d+$/.test(rest)) return null;
    return {
      command,
      kind: 'chapter',
      bookId,
      bookName: book.name,
      prefix: rest,
      replaceLength: rest.length + trailingLength,
    };
  }

  const chapterPrefix = chapterMatch[1];
  const chapter = Number(chapterPrefix);
  const exactChapter = Boolean(chapterPrefix) && chapter >= 1 && chapter <= book.chapters;
  const chapterSuggestions = getAddChapterSuggestions(bookId, chapterPrefix);

  if (chapterMatch[2] === undefined) {
    if (!exactChapter || chapterSuggestions.length > 1) {
      return {
        command,
        kind: 'chapter',
        bookId,
        bookName: book.name,
        prefix: chapterPrefix,
        replaceLength: chapterPrefix.length + trailingLength,
      };
    }
    return {
      command,
      kind: 'verse',
      bookId,
      bookName: book.name,
      chapter,
      prefix: '',
      replaceLength: chapterPrefix.length + trailingLength,
      minimum: 1,
      chapterInReplacement: true,
      forceList: true,
    };
  }

  if (!exactChapter || !/^[\d,-]*$/.test(chapterMatch[2])) return null;

  const versePart = chapterMatch[2];
  const separatorIndex = Math.max(versePart.lastIndexOf(','), versePart.lastIndexOf('-'));
  const prefix = versePart.slice(separatorIndex + 1);
  const rangeStart = versePart[separatorIndex] === '-'
    ? Number(/(?:^|,)(\d+)-/.exec(versePart)?.[1]) || 1
    : 1;
  return {
    command,
    kind: 'verse',
    bookId,
    bookName: book.name,
    chapter,
    prefix,
    replaceLength: prefix.length + trailingLength,
    minimum: rangeStart,
    chapterInReplacement: false,
    forceList: !prefix || /[,-]$/.test(versePart),
    complete: Boolean(prefix) && !/[,-]$/.test(versePart),
  };
}

export function parseAddCommand(value) {
  const command = String(value ?? '').trim();
  if (!ADD_PREFIX.test(command)) return null;

  const match = /^\/add\s+([^\s]+)\s+(\d{1,3}):(.+)$/i.exec(command);
  if (!match) {
    throw new Error('Formato inválido. Use /add <abreviação-do-livro> <capítulo>:<versículos>.');
  }

  const bookId = resolveAddBookCode(match[1]);
  const book = BOOK_BY_ID.get(bookId);
  if (!book) throw new Error('Livro inválido. Use uma abreviação como gn, tg ou rm.');

  const chapter = Number(match[2]);
  if (chapter < 1 || chapter > book.chapters) {
    throw new Error(`Capítulo inválido para ${book.name}.`);
  }

  const selections = match[3].split(',').map((part) => {
    const verseMatch = /^\s*(\d{1,3})(?:\s*-\s*(\d{1,3}))?\s*$/.exec(part);
    if (!verseMatch) {
      throw new Error('Versículos inválidos. Use números, intervalos com hífen e listas separadas por vírgula.');
    }

    const start = Number(verseMatch[1]);
    const end = verseMatch[2] ? Number(verseMatch[2]) : start;
    if (start < 1 || end < start) {
      throw new Error('O intervalo de versículos é inválido.');
    }

    return formatReference({
      bookId,
      chapter,
      verseStart: start,
      verseEnd: end > start ? end : null,
    });
  });

  return { bookId, chapter, references: selections };
}
