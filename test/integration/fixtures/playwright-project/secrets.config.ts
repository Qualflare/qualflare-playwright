import { defineConfig } from '@playwright/test';

import base from './playwright.config.js';

// Run on its own by the integration test: what `secrets/` types must be absent
// from the report. API steps are on, so every title is exercised.
const [reporter, options] = (base.reporter as [string, Record<string, unknown>][])[0]!;

export default defineConfig({
  ...base,
  testDir: './secrets',
  retries: 0,
  reporter: [[reporter, { ...options, includeApiSteps: true }]],
  use: { ...base.use, video: 'off', trace: 'off' },
});
