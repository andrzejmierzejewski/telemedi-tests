import { defineConfig, devices } from '@playwright/test';
import 'dotenv/config';

export default defineConfig({
  testDir: './tests',

  // The full booking path takes 20-40 s depending on load, so the budgets are generous.
  timeout: 90_000,
  expect: { timeout: 15_000 },

  // Shared environment: run one test at a time and never in parallel.
  fullyParallel: false,
  workers: 1,

  // IMPORTANT: no retries. A retry after a failed login could repeat wrong-password
  // attempts, and 5 of them lock the shared account for 5 minutes for every candidate.
  retries: 0,

  reporter: [['list'], ['html', { open: 'never' }]],

  use: {
    baseURL: process.env.BASE_URL ?? 'https://testyautomatyczne.telemedi.com',
    locale: 'pl-PL',
    timezoneId: 'Europe/Warsaw',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
