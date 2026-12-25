function textFromHtml(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|blockquote|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => decodeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => decodeCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/\u00a0/g, ' ')
    .split(/\n+/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function decodeCodePoint(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function wrapText(text, width = 38) {
  const lines = [];
  let line = '';
  for (const word of String(text || '').split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function slidesForSection(title, html) {
  const paragraphs = textFromHtml(html);
  if (!paragraphs.length) return [];

  const slides = [];
  let heading = title;
  let content = [];
  for (const paragraph of paragraphs) {
    for (const line of wrapText(paragraph)) {
      if (content.length === 3) {
        slides.push([heading, ...content].join('\n'));
        heading = `${title} (continuação)`;
        content = [];
      }
      content.push(line);
    }
  }
  if (content.length) slides.push([heading, ...content].join('\n'));
  return slides;
}

export function buildHolyricsText(sermon) {
  const slides = [];
  const title = wrapText(sermon?.title || 'Sermão');
  const theme = wrapText(sermon?.theme || '');
  const coverLines = [...title, ...theme];
  for (let index = 0; index < coverLines.length; index += 4) {
    slides.push(coverLines.slice(index, index + 4).join('\n'));
  }

  const sections = sermon?.sections || {};
  slides.push(...slidesForSection('Introdução', sections.introduction?.html));
  const developments = Array.isArray(sections.developments) ? sections.developments : [];
  developments.forEach((section, index) => {
    const title = section.title || `Ponto ${index + 1}`;
    slides.push(...slidesForSection(title, section.html));
  });
  slides.push(...slidesForSection('Conclusão', sections.conclusion?.html));

  return slides.join('\n\n');
}
