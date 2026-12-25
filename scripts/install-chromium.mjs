import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const playwrightRoot = path.dirname(require.resolve('playwright-core'));
const result = spawnSync(
  process.execPath,
  [path.join(playwrightRoot, 'cli.js'), 'install', '--no-shell', 'chromium'],
  {
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0' },
    stdio: 'inherit',
  },
);

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
