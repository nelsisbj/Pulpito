import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '../..');

// Carrega .env simples, sem dependências (não sobrescreve variáveis já definidas).
try {
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!match || line.trim().startsWith('#')) continue;
      const key = match[1];
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
} catch {
  /* .env é opcional */
}

export const PORT = process.env.PORT || 4000;
export const HOST = process.env.HOST || '0.0.0.0';
export const DATA_DIR = process.env.PULPITO_DATA_DIR || path.join(ROOT, 'data');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const PDF_DIR = path.join(DATA_DIR, 'pdfs');
export const CHROME_PATH = process.env.CHROME_PATH || '';
export const AUTO_PDF_ENABLED = process.env.PULPITO_AUTO_PDF !== '0';
export const PDF_DELAY_MS = Math.max(1000, Number(process.env.PULPITO_PDF_DELAY_MS) || 12000);
export const PDF_INTERVAL_MS = Math.max(PDF_DELAY_MS, Number(process.env.PULPITO_PDF_INTERVAL_MS) || 180000);
export const DB_FILE = path.join(DATA_DIR, 'pulpito.json');
export const PUBLIC_DIR = path.join(ROOT, 'server', 'public');
export const QUOTES_FILE = path.join(ROOT, 'server', 'src', 'data', 'quotes.json');
export const CROSSREFS_FILE = path.join(ROOT, 'server', 'src', 'data', 'crossrefs.json');
export const SEED_DIR = path.join(ROOT, 'server', 'src', 'data');

export const BIBLE_BASE = process.env.BIBLE_API_BASE || 'https://bolls.life';

// Traduções com texto liberado para uso.
export const BLOCKED_TRANSLATIONS = new Set(['NVIPT', 'NIV', 'NVI']);

export const DEFAULT_TRANSLATION = process.env.DEFAULT_TRANSLATION || 'ARA';
export const DEFAULT_COMPARE = ['ARA', 'NAA', 'NTLH'];
const configuredJwtSecret = process.env.JWT_SECRET || '';
if (process.env.NODE_ENV === 'production' && configuredJwtSecret.length < 32) {
  throw new Error('Defina JWT_SECRET com pelo menos 32 caracteres no ambiente de produção.');
}
export const JWT_SECRET = configuredJwtSecret || 'chave-secreta-pulpito';
export const PUBLIC_URL = process.env.PULPITO_PUBLIC_URL || process.env.PUBLIC_URL || '';
export const ACCESS_PASSWORD = process.env.PULPITO_ACCESS_PASSWORD || process.env.ACCESS_PASSWORD || '';

export const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY || '';
export const SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
export const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || '';