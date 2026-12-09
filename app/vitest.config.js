import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.js'],
    projects: [
      {
        test: {
          name: 'api',
          include: ['tests/api/**/*.test.js'],
          environment: 'node',
          globals: true,
        },
      },
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.js'],
          environment: 'jsdom',
          globals: true,
        },
      },
      // Timing benchmarks — not part of `npm test`; run with `npm run test:perf`
      // (budgets in tests/perf/budgets.json, results in tests/perf/results/latest.json)
      {
        test: {
          name: 'perf',
          include: ['tests/perf/**/*.perf.test.js'],
          environment: 'node',
          globals: true,
          testTimeout: 120_000,
          fileParallelism: false,   // timings of one file are not disturbed by another
        },
      },
    ],
  },
})
