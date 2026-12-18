'use strict';
// Performance benchmarks in a real browser (`npm run test:perf`, after the vitest perf project).
// Same setup as playwright.config.js, but its own port and test dir, so `npm run test:e2e` is
// unchanged. Results are merged into tests/perf/results/latest.json (tests/perf/bench.js).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { defineConfig } = require('@playwright/test');

const PERF_PORT = process.env.E2E_PERF_PORT || '3105';
process.env.E2E_BASE_URL = `http://localhost:${PERF_PORT}`;

module.exports = defineConfig({
  testDir: './tests/e2e-perf',
  globalSetup: './tests/e2e/global-setup.js',
  retries: 0,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL,
    headless: true,
    viewport: { width: 1600, height: 900 },
  },
  webServer: {
    command: 'node backend/server.js',
    url: process.env.E2E_BASE_URL,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { PORT: PERF_PORT, TWO_FA_EMAIL: '', CHATBOT_URL: '' },   // no chatbot service: widget files 404
  },
  projects: [{
    name: 'chrome',
    use: {
      browserName: 'chromium',
      launchOptions: { executablePath: process.env.CHROME_PATH || '/run/current-system/sw/bin/google-chrome-stable' },
    },
  }],
});
