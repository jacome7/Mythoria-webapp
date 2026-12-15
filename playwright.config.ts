import { defineConfig, devices } from '@playwright/test';
import fs from 'fs';

// Central location for the authenticated storage state produced by the auth setup project.
// This file is added to .gitignore so it never leaves the developer machine/CI runtime.
const authFile = 'tests/playwright/.auth/user.json';
const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000';
const auditOnly = process.env.RUN_ANALYTICS_NETWORK_AUDIT === '1';
const skipAuthSetup = process.env.SKIP_AUTH_SETUP === '1' || auditOnly;
const loopbackAudit =
  auditOnly && /^http:\/\/localhost:\d+$/.test(process.env.PLAYWRIGHT_BASE_URL || '');
const chromium = {
  ...devices['Desktop Chrome'],
  ...(process.env.PLAYWRIGHT_CLERK_FIXTURE === '1'
    ? {
        serviceWorkers: 'block' as const,
        launchOptions: {
          executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
          args: [
            '--disable-background-networking',
            ...(!loopbackAudit
              ? [
                  '--proxy-server=http://127.0.0.1:1',
                  // Bypass the fixture's single host and port for both HTTP and the dev WebSocket.
                  `--proxy-bypass-list=<-loopback>;${new URL(baseURL).host}`,
                  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
                ]
              : []),
          ],
        },
      }
    : {}),
};
const sessionTests = /(?:my-stories|navigation|premium-book|webapp-reliability)\.auth\.spec\.ts$/;

// Decide if we need to run the setup project this invocation.
// Conditions: missing file OR REFRESH_AUTH=1 OR file older than AUTH_MAX_AGE_HOURS (default 12)
function needsAuthSetup(): boolean {
  if (skipAuthSetup) return false;
  if (process.env.REFRESH_AUTH === '1') return true;
  if (!fs.existsSync(authFile)) return true;
  try {
    const maxAgeHours = Number(process.env.AUTH_MAX_AGE_HOURS || 12);
    const { mtimeMs } = fs.statSync(authFile);
    const ageMs = Date.now() - mtimeMs;
    return ageMs >= maxAgeHours * 3600_000;
  } catch {
    return true;
  }
}

const includeSetup = needsAuthSetup();
if (skipAuthSetup) {
  console.log('Playwright auth setup disabled by SKIP_AUTH_SETUP=1. Tests run anonymously.');
} else if (!includeSetup) {
  console.log(
    'Playwright auth setup project skipped (existing auth state considered fresh). Set REFRESH_AUTH=1 to force.',
  );
}

const projects = [
  ...(includeSetup
    ? [
        {
          name: 'setup',
          testMatch: /auth\.setup\.ts/,
          use: chromium,
        },
      ]
    : []),
  {
    name: 'chromium',
    testIgnore: sessionTests,
    ...(auditOnly ? { testMatch: /analytics\.audit\.mobile\.spec\.ts$/ } : {}),
    use: chromium,
  },
  ...(skipAuthSetup
    ? []
    : [
        {
          name: 'chromium-session',
          testMatch: sessionTests,
          use: { ...chromium, storageState: authFile },
          ...(includeSetup ? { dependencies: ['setup'] } : {}),
        },
      ]),
];

export default defineConfig({
  testDir: './tests/playwright',
  timeout: 60 * 1000,
  expect: { timeout: 5000 },
  fullyParallel: true,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL,
    trace: 'on-first-retry',
    locale: 'en-US',
  },
  projects,
  // Make the authFile path available to tests that may want to reference it dynamically.
  metadata: { authFile },
});
