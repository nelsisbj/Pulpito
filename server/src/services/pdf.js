import path from 'node:path';
import fs from 'node:fs';
import { AUTO_PDF_ENABLED, CHROME_PATH, PDF_DELAY_MS, PDF_INTERVAL_MS, PDF_DIR } from '../config.js';
import { pool } from '../db.js';
import { findReferences } from '../../../shared/references.js';
import { escapeHtml, sanitizeHtml, stripHtml } from '../lib/html.js';
import { sermonMetrics } from './timing.js';

let browserInstance = null;
const pendingPdfTimers = new Map();
const lastPdfGenerated = new Map();

function findBrowserExecutable() {
  const candidates = [
    CHROME_PATH,
    process.env.CHROME_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function getBrowser() {
  if (!browserInstance) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
    const { chromium } = await import('playwright-core');
    const options = { args: ['--no-sandbox', '--disable-setuid-sandbox'] };
    const executablePath = findBrowserExecutable();
    const bundledBrowser = chromium.executablePath();
    const attempts = [
      ...(executablePath ? [{ label: executablePath, launch: { executablePath } }] : []),
      ...(fs.existsSync(bundledBrowser) && bundledBrowser !== executablePath
        ? [{ label: 'Chromium instalado pelo Púlpito', launch: { executablePath: bundledBrowser } }]
        : []),
      { label: 'Chromium completo do Playwright', launch: { channel: 'chromium' } },
      { label: 'Chromium do Playwright', launch: {} },
      { label: 'Chrome', launch: { channel: 'chrome' } },
      { label: 'Edge', launch: { channel: 'msedge' } },
    ];
    const errors = [];
    for (const attempt of attempts) {
      try {
        browserInstance = await chromium.launch({ ...options, ...attempt.launch });
        break;
      } catch (err) {
        errors.push(`${attempt.label}: ${err.message}`);
      }
    }
    if (!browserInstance) {
      throw new Error(`Não foi possível iniciar um navegador para gerar o PDF. ${errors.join(' | ')}`);
    }
  }
  return browserInstance;
}

export async function getPdfBrowserStatus() {
  process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
  const { chromium } = await import('playwright-core');
  const bundledBrowser = chromium.executablePath();
  return {
    executable: findBrowserExecutable() || (fs.existsSync(bundledBrowser) ? bundledBrowser : null),
    active: Boolean(browserInstance),
  };
}

export async function closePdfBrowser() {
  for (const timer of pendingPdfTimers.values()) clearTimeout(timer);
  pendingPdfTimers.clear();
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
  }
}

export function schedulePdfBackup(sermon, userId) {
  if (!AUTO_PDF_ENABLED || !sermon?.id) return;
  const id = String(sermon.id);
  const pending = pendingPdfTimers.get(id);
  if (pending) clearTimeout(pending);
  const elapsed = Date.now() - (lastPdfGenerated.get(id) || 0);
  const delay = Math.max(PDF_DELAY_MS, PDF_INTERVAL_MS - elapsed);
  const timer = setTimeout(async () => {
    pendingPdfTimers.delete(id);
    try {
      await renderSermonPdf(id, renderPrintHtml(sermon), userId);
      lastPdfGenerated.set(id, Date.now());
    } catch (err) {
      console.error('[automatic pdf error]', err);
    }
  }, delay);
  timer.unref?.();
  pendingPdfTimers.set(id, timer);
}

// Busca o sermão no PostgreSQL
export async function getSermonById(id, userId = null) {
  const query = userId
    ? 'SELECT * FROM sermons WHERE id = $1 AND user_id = $2'
    : 'SELECT * FROM sermons WHERE id = $1';
  const params = userId ? [id, userId] : [id];
  const res = await pool.query(query, params);
  return res.rows[0] || null;
}

// Atualiza metadados do PDF no sermão (se necessário)
export async function updateSermonPdfPath(id, pdfPath, metadata = {}) {
  await pool.query(
    `UPDATE sermons
     SET content = jsonb_set(
       jsonb_set(COALESCE(content, '{}'::jsonb), '{pdfPath}', to_jsonb($1::text), true),
       '{pdf}', $2::jsonb, true
     )
     WHERE id = $3`,
    [pdfPath, JSON.stringify({ ...metadata, generatedAt: new Date().toISOString() }), id]
  );
}

export function renderPrintHtml(sermon, { wpm = 150, autoPrint = false } = {}) {
  const sections = sermon?.sections || {};
  const developments = Array.isArray(sections.developments) ? sections.developments : [];
  const heading = (label, html) => html
    ? `<section><h2>${escapeHtml(label)}</h2><div class="section-content">${sanitizeHtml(html)}</div></section>`
    : '';
  const body = [
    heading('Introdução', sections.introduction?.html),
    ...developments.map((item, index) => heading(item.title || `Ponto ${index + 1}`, item.html)),
    heading('Conclusão', sections.conclusion?.html),
  ].join('');
  const plainText = stripHtml([
    sections.introduction?.html,
    ...developments.flatMap((item) => [item.title, item.html]),
    sections.conclusion?.html,
  ].join(' '));
  const references = [...new Set(findReferences(plainText, { requireVerse: true }).map((item) => item.ref.canonical))];
  const metrics = sermonMetrics(sermon, wpm);
  const tags = Array.isArray(sermon?.tags) ? sermon.tags : [];
  const tagLine = tags.length ? `<p class="tags">${tags.map(escapeHtml).join(' · ')}</p>` : '';
  const referenceList = references.length
    ? `<section class="references"><h2>Referências citadas</h2><p>${references.map(escapeHtml).join(' · ')}</p></section>`
    : '';
  const printScript = autoPrint ? '<script>window.addEventListener("load", () => window.print());</script>' : '';

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(sermon?.title || 'Sermão')} · Púlpito</title><style>
    *{box-sizing:border-box}html{color:#2d2923;background:#fff}body{width:178mm;margin:0 auto;padding:9mm 0 12mm;font:17px/1.72 Georgia,"Times New Roman",serif;color:#2d2923}.document-header{border-bottom:1px solid #d4c8b5;padding:0 0 7mm;margin-bottom:12mm}.brand{font:700 10px/1.2 Arial,sans-serif;letter-spacing:.22em;text-transform:uppercase;color:#a66f34}h1{font-size:31px;line-height:1.12;margin:5mm 0 3mm;font-weight:700;letter-spacing:-.025em}.theme{font:italic 15px/1.45 Georgia,serif;color:#746957}.meta-row{display:flex;gap:6mm;flex-wrap:wrap;margin-top:5mm;font:11px/1.4 Arial,sans-serif;color:#756d61}.meta-row span{border-left:1px solid #d8d1c5;padding-left:5mm}.meta-row span:first-child{border-left:0;padding-left:0}.tags{font:11px/1.5 Arial,sans-serif;color:#7d684f;letter-spacing:.03em;margin:5mm 0 0}section{margin:0 0 10mm;break-inside:auto}h2{font:700 12px/1.35 Arial,sans-serif;letter-spacing:.13em;text-transform:uppercase;color:#95632f;border-bottom:1px solid #e4dccf;padding-bottom:3mm;margin:0 0 5mm;break-after:avoid}.section-content{orphans:3;widows:3}.section-content p{margin:0 0 4mm;text-align:left}.section-content p:last-child{margin-bottom:0}.section-content blockquote{margin:5mm 0;padding:3mm 0 3mm 6mm;border-left:2px solid #b78651;color:#51483d;break-inside:avoid}.section-content ul,.section-content ol{padding-left:6mm;margin:0 0 4mm}.references{border-top:1px solid #d8d1c5;padding-top:5mm;margin-top:12mm}.references h2{border:0;margin-bottom:3mm}.references p{font:12px/1.7 Arial,sans-serif;color:#675f54;margin:0}.shared-note{font:10px Arial,sans-serif;color:#756b5e;margin-top:8mm}@media print{body{padding:0;width:auto}.document-header{break-after:avoid}}
    </style></head><body><header class="document-header"><div class="brand">Púlpito · Manuscrito</div><h1>${escapeHtml(sermon?.title || 'Sem título')}</h1>${sermon?.theme ? `<div class="theme">${escapeHtml(sermon.theme)}</div>` : ''}<div class="meta-row"><span>${metrics.words} palavras</span><span>Cerca de ${metrics.minutes} min</span><span>${Math.round(wpm)} ppm</span></div>${tagLine}</header><main>${body}${referenceList}</main>${printScript}</body></html>`;
}

export async function renderSermonPdf(sermonId, htmlContent, userId = null) {
  const sermon = await getSermonById(sermonId, userId);
  if (!sermon) throw new Error('Sermão não encontrado');

  if (!fs.existsSync(PDF_DIR)) {
    fs.mkdirSync(PDF_DIR, { recursive: true });
  }

  const pdfFileName = `sermon-${sermonId}.pdf`;
  const pdfPath = path.join(PDF_DIR, pdfFileName);

  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    await page.setContent(htmlContent, { waitUntil: 'load', timeout: 30_000 });
    await page.pdf({
      path: pdfPath,
      format: 'A4',
      margin: { top: '20mm', right: '15mm', bottom: '20mm', left: '15mm' },
      printBackground: true,
      preferCSSPageSize: false,
      displayHeaderFooter: false,
    });

    await updateSermonPdfPath(sermonId, pdfFileName, { bytes: fs.statSync(pdfPath).size });
    lastPdfGenerated.set(String(sermonId), Date.now());
    return pdfPath;
  } finally {
    await page.close();
  }
}