import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// The published site is a distributed copy, so it carries the licence and notices.
const NOTICES = { 'LICENSE.txt': 'LICENSE', 'NOTICE.txt': 'NOTICE', 'THIRD_PARTY_NOTICES.md': 'THIRD_PARTY_NOTICES.md' };

// base './' keeps all asset URLs relative so the build works under any GitHub Pages subpath.
const VERSION = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(VERSION) },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 700 },
  plugins: [
    {
      name: 'licence-notices',
      generateBundle() {
        for (const [fileName, source] of Object.entries(NOTICES)) this.emitFile({ type: 'asset', fileName, source: readFileSync(source) });
      },
    },
  ],
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
