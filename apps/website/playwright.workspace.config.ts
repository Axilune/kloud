import { defineConfig } from '@playwright/test'
// These suites intercept every API request; no database or API server is needed.
export default defineConfig({
  testDir: './tests',
  testMatch: [
    'app.spec.ts',
    'apps-projects.spec.ts',
    'databases-backups.spec.ts',
    'deploy-network.spec.ts',
    'enroll-login.spec.ts',
    'login.spec.ts',
    'logs.spec.ts',
    'people-kloud.spec.ts',
    'servers.spec.ts',
    'shadcn.spec.ts',
    'workspace.spec.ts',
  ],
  outputDir: '.cache/connector-workspace-e2e',
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: 'http://localhost:5175',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm dev --port 5175 --strictPort',
    url: 'http://localhost:5175/login',
    reuseExistingServer: false,
  },
})
