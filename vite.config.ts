import { defineConfig } from 'vitest/config';

// base './' keeps all asset URLs relative so the build works under any GitHub Pages subpath.
export default defineConfig({
  base: './',
  build: { target: 'es2022', sourcemap: false },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
