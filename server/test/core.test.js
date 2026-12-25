import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findReferences,
  foldText,
  formatReference,
  parseReference,
} from '../../shared/references.js';
import {
  getAddBookSuggestions,
  getAddChapterSuggestions,
  getAddCompletionContext,
  getAddVerseSuggestions,
  parseAddCommand,
} from '../../shared/add-command.js';
import { detectTags } from '../src/services/tags.js';
import { calculateWpm, sermonMetrics } from '../src/services/timing.js';
import { cleanVerseText, countWords, sanitizeHtml, stripHtml } from '../src/lib/html.js';
import { scorePhrase, suggestVerse } from '../src/services/suggest.js';
import { crossReferences } from '../src/providers/crossrefs.js';
import { getStudyNotes } from '../src/providers/commentary.js';
import { renderPrintHtml } from '../src/services/pdf.js';
import { reviewText as reviewLanguageToolText } from '../src/services/languageTool.js';
import { chapter, suggest } from '../../web/src/lib/api.js';
import { buildHolyricsText } from '../../web/src/lib/holyrics.js';
import {
  getYouVersionChapter,
  getYouVersionVersions,
  searchYouVersion,
} from '../src/providers/youversion.js';

test('YouVersion expõe versões autorizadas e lê capítulos com atribuição', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.YVP_APP_KEY;
  const requests = [];
  let youVersionSearchCalls = 0;
  process.env.YVP_APP_KEY = 'test-key';
  globalThis.fetch = async (url, options) => {
    const parsedUrl = new URL(url);
    requests.push({ url: parsedUrl, options });
    if (parsedUrl.hostname === 'api.youversion.com') {
      assert.equal(options.headers['X-YVP-App-Key'], 'test-key');
    }
    let body;
    if (parsedUrl.hostname === 'bolls.life' && parsedUrl.pathname.endsWith('/languages.json')) {
      body = [{
        language: 'Português',
        translations: [
          { short_name: 'ARA', full_name: 'Almeida Revista e Atualizada' },
          { short_name: 'NTLH', full_name: 'Nova Tradução na Linguagem de Hoje' },
          { short_name: 'NAA', full_name: 'Nova Almeida Atualizada' },
        ],
      }];
    } else if (parsedUrl.hostname === 'bolls.life' && parsedUrl.pathname.includes('/v2/find/')) {
      body = { results: [] };
    } else if (parsedUrl.hostname !== 'api.youversion.com') {
      throw new Error(`Host inesperado: ${parsedUrl.hostname}`);
    } else if (parsedUrl.pathname === '/v1/bibles') {
      body = [{ id: 129, localized_abbreviation: 'NVI', localized_title: 'Nova Versão Internacional', language_tag: 'pt' }];
    } else if (parsedUrl.pathname === '/v1/bibles/129') {
      body = { copyright: 'Texto de atribuição de teste.' };
    } else if (parsedUrl.pathname === '/v1/bibles/129/passages/JHN.3') {
      body = { content: '<span class="yv-v" v="16">16</span> Porque Deus amou o mundo.' };
    } else if (parsedUrl.pathname === '/v1/search-verses') {
      youVersionSearchCalls += 1;
      body = { verses: [{ reference: 'JHN.3.16' }] };
    } else {
      throw new Error(`Rota inesperada: ${parsedUrl.pathname}`);
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=0' },
    });
  };

  try {
    const groups = await getYouVersionVersions();
    assert.deepEqual(groups[0].translations.map(({ id, code }) => [id, code]), [['YV_129', 'NVI']]);

    const chapter = await getYouVersionChapter('YV_129', 43, 3);
    assert.equal(chapter.provider, 'youversion');
    assert.equal(chapter.translationLabel, 'NVI');
    assert.equal(chapter.verses[0].text, 'Porque Deus amou o mundo.');
    assert.equal(chapter.attribution, 'Texto de atribuição de teste.');

    const matches = await searchYouVersion('YV_129', '“Porque Deus amou, o mundo!”', { whole: true });
    assert.equal(matches[0].translation, 'YV_129');
    assert.equal(matches[0].translationLabel, 'NVI');
    assert.equal(matches[0].attribution, 'Texto de atribuição de teste.');

    const suggestion = await suggestVerse('Porque Deus amou, o mundo!', {
      translation: 'YV_129',
      whole: true,
    });
    assert.equal(suggestion.match.translation, 'NVI');
    assert.equal(suggestion.match.translationId, 'YV_129');
    assert.equal(suggestion.match.attribution, 'Texto de atribuição de teste.');
    await suggestVerse('Porque Deus amou, o mundo!', { translation: 'YV_129', whole: true });
    assert.equal(youVersionSearchCalls, 3);
    assert.ok(requests.every(({ url }) => url.searchParams.get('bible_id') === null || url.searchParams.get('bible_id') === '129'));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.YVP_APP_KEY;
    else process.env.YVP_APP_KEY = originalKey;
  }
});

test('LanguageTool recebe texto em pt-BR e devolve sugestões normalizadas', async () => {
  const originalFetch = globalThis.fetch;
  const replacements = Array.from({ length: 6 }, (_, index) => ({ value: `opção ${index + 1}` }));
  let requestBody;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://api.languagetool.org/v2/check');
    requestBody = new URLSearchParams(options.body);
    return new Response(
      JSON.stringify({
        matches: [
          {
            message: 'Verifique a concordância.',
            shortMessage: 'Concordância',
            offset: 4,
            length: 5,
            replacements,
            context: { text: 'Um frase incorreta.', offset: 3, length: 5 },
            rule: { issueType: 'grammar', category: { name: 'Gramática' } },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const result = await reviewLanguageToolText('Uma frase incorreta.');
    assert.equal(requestBody.get('language'), 'pt-BR');
    assert.equal(requestBody.get('text'), 'Uma frase incorreta.');
    assert.deepEqual(result.matches[0], {
      message: 'Verifique a concordância.',
      shortMessage: 'Concordância',
      offset: 4,
      length: 5,
      replacements: [
        { value: 'opção 1' },
        { value: 'opção 2' },
        { value: 'opção 3' },
        { value: 'opção 4' },
        { value: 'opção 5' },
      ],
      context: { text: 'Um frase incorreta.', offset: 3, length: 5 },
      rule: { issueType: 'grammar', category: 'Gramática' },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LanguageTool rejeita texto vazio ou acima do limite sem chamar o serviço', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error('fetch não deveria ser chamado');
  };

  try {
    await assert.rejects(reviewLanguageToolText('  '), { status: 400, code: 'empty_text' });
    await assert.rejects(reviewLanguageToolText('a'.repeat(20_001)), {
      status: 413,
      code: 'text_too_long',
    });
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cliente da Bíblia envia versão, livro e capítulo no contrato do painel', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const calls = [];
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response('{"verses":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    await chapter('ARA', 43, 3);
    const url = new URL(calls[0].url, 'http://localhost');
    assert.equal(url.pathname, '/api/bible/chapter');
    assert.equal(url.searchParams.get('translation'), 'ARA');
    assert.equal(url.searchParams.get('book'), '43');
    assert.equal(url.searchParams.get('chapter'), '3');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  }
});

test('cliente envia busca entre aspas como frase exata na versão escolhida', async () => {
  const originalFetch = globalThis.fetch;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const calls = [];
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response('{"match":null}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    await suggest('Não vivam como vivem', 'NTLH', undefined, { whole: true });
    const url = new URL(calls[0], 'http://localhost');
    assert.equal(url.pathname, '/api/bible/suggest');
    assert.equal(url.searchParams.get('translation'), 'NTLH');
    assert.equal(url.searchParams.get('whole'), '1');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  }
});

test('interpreta referências em português', () => {
  const ref = parseReference('João 3:16');
  assert.equal(ref.bookId, 43);
  assert.equal(ref.chapter, 3);
  assert.equal(ref.verseStart, 16);
  assert.equal(ref.canonical, 'João 3:16');
});

test('resolve livros numerados e abreviações', () => {
  assert.equal(parseReference('1 João 4:8').bookId, 62);
  assert.equal(parseReference('1Jo 4:8').bookId, 62);
  assert.equal(parseReference('Rm 8:28-30').bookId, 45);
  assert.deepEqual(
    [parseReference('Rm 8:28-30').verseStart, parseReference('Rm 8:28-30').verseEnd],
    [28, 30],
  );
});

test('interpreta o comando /add com versículo, intervalo e lista', () => {
  assert.deepEqual(parseAddCommand('/add GN 3:16'), {
    bookId: 1,
    chapter: 3,
    references: ['Gênesis 3:16'],
  });
  assert.deepEqual(parseAddCommand('/add 43 3:16'), {
    bookId: 43,
    chapter: 3,
    references: ['João 3:16'],
  });
  assert.deepEqual(parseAddCommand('/add tg 1:1-3,5,7-8'), {
    bookId: 59,
    chapter: 1,
    references: ['Tiago 1:1-3', 'Tiago 1:5', 'Tiago 1:7-8'],
  });
  assert.deepEqual(parseAddCommand('/add 43 3:16-18,20,22-23'), {
    bookId: 43,
    chapter: 3,
    references: ['João 3:16-18', 'João 3:20', 'João 3:22-23'],
  });
  assert.equal(parseAddCommand('texto comum'), null);
});

test('sugere livros, capítulos e versículos por prefixo no comando /add', () => {
  assert.deepEqual(
    getAddBookSuggestions('G').map(({ label, value }) => [label, value]),
    [
      ['Gálatas', 'Gl'],
      ['Gênesis', 'Gn'],
    ],
  );
  assert.deepEqual(
    getAddChapterSuggestions(1, '10').map((item) => item.value),
    ['10'],
  );
  assert.deepEqual(
    getAddVerseSuggestions(Array.from({ length: 32 }, (_, index) => index + 1), '3')
      .map((item) => item.value),
    ['3', '30', '31', '32'],
  );
  assert.deepEqual(
    getAddVerseSuggestions([5, 6, 15, 16, 17, 18], '1', 16).map((item) => item.value),
    ['16', '17', '18'],
  );
  assert.equal(getAddCompletionContext('/add G').kind, 'book');
  assert.equal(getAddCompletionContext('/add G ').replaceLength, 2);
  assert.equal(getAddCompletionContext('/add gn 10 ').replaceLength, 3);
  assert.deepEqual(
    getAddCompletionContext('/add gn 10'),
    {
      command: '/add gn 10',
      kind: 'verse',
      bookId: 1,
      bookName: 'Gênesis',
      chapter: 10,
      prefix: '',
      replaceLength: 2,
      minimum: 1,
      chapterInReplacement: true,
      forceList: true,
    },
  );
  assert.deepEqual(
    getAddCompletionContext('/add tg 1:5-1'),
    {
      command: '/add tg 1:5-1',
      kind: 'verse',
      bookId: 59,
      bookName: 'Tiago',
      chapter: 1,
      prefix: '1',
      replaceLength: 1,
      minimum: 5,
      chapterInReplacement: false,
      forceList: false,
      complete: true,
    },
  );
});

test('rejeita referências inválidas no comando /add', () => {
  assert.throws(() => parseAddCommand('/add zz 3:16'), /Livro inválido/);
  assert.throws(() => parseAddCommand('/add 43 22:16'), /Capítulo inválido/);
  assert.throws(() => parseAddCommand('/add 43 3:0'), /intervalo de versículos é inválido/);
  assert.throws(() => parseAddCommand('/add 43 3:18-16'), /intervalo de versículos é inválido/);
  assert.throws(() => parseAddCommand('/add 43 3:16,x'), /Versículos inválidos/);
});

test('desambigua "Jó" e "João" pela quantidade de capítulos', () => {
  assert.equal(parseReference('Jó 42:1').bookId, 18);
  assert.equal(parseReference('Jo 3:16').bookId, 43);
});

test('aceita capítulo sem versículo e separador com ponto', () => {
  const chapter = parseReference('Salmos 23');
  assert.equal(chapter.bookId, 19);
  assert.equal(chapter.chapter, 23);
  assert.equal(chapter.verseStart, null);
  assert.equal(parseReference('Gênesis 1.1').verseStart, 1);
});

test('ignora possíveis referências com capítulo fora dos limites do livro', () => {
  assert.equal(parseReference('Os 50'), null);
  assert.deepEqual(findReferences('Lemos os 50, versículos depois.'), []);
  assert.equal(parseReference('Os 14').bookId, 28);
});

test('não confunde abreviação de livro com palavra seguida de capítulo', () => {
  assert.deepEqual(findReferences('Os 2 guerreiros'), []);
  assert.deepEqual(findReferences('Os 2, guerreiros'), []);
  assert.equal(findReferences('Os 2').length, 1);
  assert.equal(findReferences('Os 2:1 guerreiros').length, 1);
});

test('rejeita texto que não é referência', () => {
  assert.equal(parseReference('a graça que transforma'), null);
  assert.equal(parseReference(''), null);
});

test('encontra referências no meio do texto', () => {
  const text = 'Leia João 3:16 e depois Rm 8:28 para meditar.';
  const refs = findReferences(text);
  assert.equal(refs.length, 2);
  assert.equal(refs[0].ref.bookId, 43);
  assert.equal(text.slice(refs[1].start, refs[1].end), 'Rm 8:28');
});

test('foldText preserva o comprimento (índices 1:1)', () => {
  const input = 'Ação, coração e fé';
  assert.equal(foldText(input).length, input.length);
});

test('formata referências com faixa', () => {
  assert.equal(
    formatReference({ bookId: 45, chapter: 8, verseStart: 28, verseEnd: 30 }),
    'Romanos 8:28-30',
  );
});

test('detecta temas pelo conteúdo e pelo tema declarado', () => {
  const body = '<p>A graça de Deus nos alcança. A graça é suficiente, e a graça transforma.</p>';
  const tags = detectTags(body, { theme: 'graça e salvação' });
  assert.equal(tags[0].label, 'Graça');
  assert.ok(tags.some((tag) => tag.label === 'Salvação'));
  assert.ok(tags[0].score >= 3);
});

test('conta palavras ignorando HTML', () => {
  assert.equal(countWords('<p>Deus é amor.</p>'), 3);
  assert.equal(stripHtml('<p>Deus <b>é</b> amor.</p>'), 'Deus é amor.');
});

test('estima duração com fator de pausa', () => {
  const metrics = sermonMetrics(
    {
      sections: {
        introduction: { html: '<p>' + Array(50).fill('palavra').join(' ') + '</p>' },
        developments: [{ id: 'd1', title: 'Ponto', html: '<p>' + Array(50).fill('palavra').join(' ') + '</p>' }],
        conclusion: { html: '<p>' + Array(50).fill('palavra').join(' ') + '</p>' },
      },
    },
    150,
    1.1,
  );
  assert.equal(metrics.words, 150);
  assert.equal(metrics.rawMinutes, 1);
  assert.equal(metrics.minutes, 1.1);
});

test('calcula palavras por minuto', () => {
  assert.equal(calculateWpm({ words: 300, seconds: 120 }), 150);
  assert.equal(calculateWpm({ words: 10, seconds: 5 }), null);
  assert.equal(calculateWpm({ words: 100, seconds: 5 }), null);
});

test('sanitiza HTML removendo scripts, eventos e spans visuais', () => {
  const html = sanitizeHtml(
    '<p onclick="alert(1)">Oi <script>alert(1)</script><b>mundo</b> <span class="verse-ref" data-ref="João 3:16">João 3:16</span></p>',
  );
  assert.ok(!html.includes('script'));
  assert.ok(!html.includes('onclick'));
  assert.ok(!html.includes('data-ref'));
  assert.ok(html.includes('<b>mundo</b>'));
  assert.ok(html.includes('João 3:16'));
});

test('limpa aspas externas e marcadores de nota dos versículos', () => {
  assert.equal(cleanVerseText("'Porque Deus amou o mundo.'"), 'Porque Deus amou o mundo.');
  assert.equal(cleanVerseText('Texto ⓐ com nota'), 'Texto com nota');
});

test('pontuação de citação', () => {
  const verse = 'Porque Deus amou o mundo de tal maneira que deu o seu Filho unigênito.';
  assert.equal(scorePhrase('Porque Deus amou o mundo', verse), 1);
  assert.ok(scorePhrase('Deus amou o mundo', verse) > 0.9);
  assert.ok(scorePhrase('totalmente outra coisa', verse) < 0.5);
});

test('autocompletar busca na tradução selecionada sem consultar ARA como fallback', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({
      results: [{
        translation: 'NAA',
        book: 43,
        chapter: 3,
        verse: 16,
        text: 'trecho exclusivo para validar a busca na tradução selecionada',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const result = await suggestVerse('trecho exclusivo para validar', { translation: 'NAA' });
    assert.equal(result.match.translation, 'NAA');
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/v2\/find\/NAA\?/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('autocompletar identifica a passagem pela ARA e mostra o texto da versão selecionada', async () => {
  const originalFetch = globalThis.fetch;
  const translation = `T${Date.now()}`;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify([
      { verse: 16, text: 'Deus amou tanto o mundo que entregou seu Filho.' },
      { verse: 17, text: 'Ele veio para salvar o mundo.' },
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const result = await suggestVerse('Porque Deus amou', { translation });
    assert.equal(result.match.ref, 'João 3:16-17');
    assert.equal(result.match.translation, translation);
    assert.match(result.match.text, /Deus amou tanto o mundo/);
    assert.equal(calls.length, 1);
    assert.match(calls[0], new RegExp(`/get-chapter/${translation}/43/3/`));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('busca entre aspas consulta várias versões e retorna a tradução em que encontrou o trecho', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const requestUrl = new URL(String(url));
    calls.push(requestUrl);
    if (requestUrl.pathname.endsWith('/languages.json')) {
      return new Response(JSON.stringify([{
        language: 'Português',
        translations: [
          { short_name: 'ARA', full_name: 'Almeida Revista e Atualizada' },
          { short_name: 'NTLH', full_name: 'Nova Tradução na Linguagem de Hoje' },
          { short_name: 'NAA', full_name: 'Nova Almeida Atualizada' },
        ],
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    const translation = requestUrl.pathname.split('/').pop();
    if (translation === 'ARA') {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return new Response(JSON.stringify({
        results: [{
          translation,
          book: 45,
          chapter: 13,
          verse: 13,
          text: 'Não vivam como os que vivem de qualquer maneira.',
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (translation === 'NTLH') await new Promise((resolve) => setTimeout(resolve, 15));
    return new Response(JSON.stringify({
      results: translation === 'NTLH'
        ? [{
            translation,
            book: 45,
            chapter: 12,
            verse: 2,
            text: 'Não vivam como vivem as pessoas deste mundo.',
          }]
        : [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const result = await suggestVerse('Não vivam como vivem', { translation: 'ARA', whole: true });
    assert.equal(result.match.ref, 'Romanos 12:2');
    assert.equal(result.match.translation, 'NTLH');
    assert.match(result.match.text, /Não vivam como vivem/);
    const findCalls = calls.filter((url) => /\/v2\/find\//.test(url.pathname));
    assert.ok(findCalls.length > 1);
    assert.ok(findCalls.every((url) => url.searchParams.get('match_whole') === 'true'));
    assert.ok(findCalls.some((url) => url.pathname.endsWith('/NTLH')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('referências cruzadas de João 3:16 incluem Romanos 5:8', async () => {
  const refs = await crossReferences({ bookId: 43, chapter: 3, verseStart: 16, verseEnd: null });
  assert.ok(refs.length > 0);
  assert.ok(refs.some((item) => item.canonical === 'Romanos 5:8'));
});

test('notas de estudo existem para João 3:16', async () => {
  const notes = await getStudyNotes({ bookId: 43, chapter: 3, verseStart: 16, verseEnd: null });
  assert.equal(notes[0].title, 'O amor que se dá');
  assert.ok(notes[0].body.length > 80);
});

test('gera HTML de impressão com seções e referências', () => {
  const html = renderPrintHtml(
    {
      title: 'Sermão de teste',
      theme: 'graça',
      tags: ['Graça'],
      sections: {
        introduction: { html: '<p>Leia João 3:16.</p>' },
        developments: [{ title: 'Ponto um', html: '<p>Porque Deus amou o mundo.</p>' }],
        conclusion: { html: '<p>Amém.</p>' },
      },
    },
    { wpm: 150 },
  );
  assert.ok(html.includes('Sermão de teste'));
  assert.ok(html.includes('Introdução'));
  assert.ok(html.includes('Ponto um'));
  assert.ok(html.includes('Referências citadas'));
  assert.ok(html.includes('Púlpito · Manuscrito'));
  assert.ok(html.includes('@media print'));
  assert.ok(!html.includes('<script>'));
});

test('prepara o sermão em blocos de projeção para Holyrics', () => {
  const output = buildHolyricsText({
    title: 'A esperança',
    theme: 'Fé e coragem',
    sections: {
      introduction: { html: '<p>Deus está conosco &amp; nos sustenta.</p>' },
      developments: [{ title: 'Primeiro ponto', html: '<p>Uma mensagem para projetar.</p>' }],
      conclusion: { html: '<p>Amém.</p>' },
    },
  });
  assert.equal(
    output,
    'A esperança\nFé e coragem\n\nIntrodução\nDeus está conosco & nos sustenta.\n\nPrimeiro ponto\nUma mensagem para projetar.\n\nConclusão\nAmém.',
  );
  assert.ok(output.split('\n\n').every((slide) => slide.split('\n').length <= 4));

  const longText = buildHolyricsText({
    title: 'Sermão longo',
    sections: {
      introduction: { html: `<p>${Array(40).fill('palavra').join(' ')}</p>` },
    },
  });
  assert.ok(longText.includes('Introdução (continuação)'));
  assert.ok(longText.split('\n\n').every((slide) => slide.split('\n').length <= 4));
});
