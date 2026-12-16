import { defineConfig } from 'vitest/config';

// Experiments are run with vitest only as a TypeScript runner: `npm run experiment`. They are not part of `npm test`.
export default defineConfig({ test: { include: ['experiments/**/*.exp.ts'], environment: 'node', testTimeout: 3_600_000, hookTimeout: 3_600_000, fileParallelism: false } });
