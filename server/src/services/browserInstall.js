import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CHROME_PATH } from '../config.js';

const require = createRequire(import.meta.url);

export function findBrowserExecutable() {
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

export async function ensureChromiumInstalled() {
  process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
  const { chromium } = await import('playwright-core');
  if (fs.existsSync(chromium.executablePath()) || findBrowserExecutable()) return;

  const playwrightRoot = path.dirname(require.resolve('playwright-core'));
  const result = spawnSync(
    process.execPath,
    [path.join(playwrightRoot, 'cli.js'), 'install', '--no-shell', 'chromium'],
    { env: process.env, stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`A instalação do Chromium terminou com código ${result.status}.`);
  if (!fs.existsSync(chromium.executablePath())) {
    throw new Error('O Chromium não foi encontrado depois da instalação.');
  }
}
