import { HttpError } from '../lib/http.js';

const LANGUAGE_TOOL_URL = 'https://api.languagetool.org/v2/check';
const MAX_REVIEW_LENGTH = 20_000;

export async function reviewText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new HttpError('Escreva algum texto para revisar.', 400, 'empty_text');
  }
  if (text.length > MAX_REVIEW_LENGTH) {
    throw new HttpError('Revise uma seção por vez (limite de 20.000 caracteres).', 413, 'text_too_long');
  }

  const body = new URLSearchParams({ text, language: 'pt-BR' });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let response;
  try {
    response = await fetch(LANGUAGE_TOOL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new HttpError('O revisor demorou demais para responder. Tente novamente.', 504, 'review_timeout');
    }
    throw new HttpError('Não foi possível conectar ao LanguageTool.', 502, 'review_unavailable');
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new HttpError('O serviço de revisão está indisponível. Tente novamente mais tarde.', 502, 'review_unavailable');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError('O serviço de revisão retornou uma resposta inválida.', 502, 'invalid_review_response');
  }
  if (!Array.isArray(result.matches)) {
    throw new HttpError('O serviço de revisão retornou uma resposta inválida.', 502, 'invalid_review_response');
  }

  return {
    matches: result.matches.map((match) => ({
      message: String(match.message || 'Possível problema no texto.'),
      shortMessage: String(match.shortMessage || ''),
      offset: Number(match.offset) || 0,
      length: Number(match.length) || 0,
      replacements: (Array.isArray(match.replacements) ? match.replacements : [])
        .slice(0, 5)
        .map((replacement) => ({ value: String(replacement.value ?? '') })),
      context: {
        text: String(match.context?.text || ''),
        offset: Number(match.context?.offset) || 0,
        length: Number(match.context?.length) || 0,
      },
      rule: {
        issueType: String(match.rule?.issueType || ''),
        category: String(match.rule?.category?.name || ''),
      },
    })),
  };
}
