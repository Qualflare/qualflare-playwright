import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { execa } from 'execa';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const playwrightVersion: string = JSON.parse(
  fs.readFileSync(new URL('../../node_modules/@playwright/test/package.json', import.meta.url), 'utf8'),
).version;

/** `TestCase.tags` — the @tokens Playwright parses out of titles — only exists
 * from 1.42. Below that the reporter deliberately reports no native tags
 * rather than refusing to install; see docs/LIMITATIONS.md. */
const SUPPORTS_NATIVE_TAGS = (() => {
  const [major, minor] = playwrightVersion.split('.').map(Number);
  return (major ?? 0) > 1 || ((major ?? 0) === 1 && (minor ?? 0) >= 42);
})();

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const fixtureConfig = path.join(here, 'fixtures/playwright-project/playwright.config.ts');

/** Runs the fixture project through a REAL `playwright test` process, with the
 * reporter loaded from the BUILT dist/ (see the fixture's config), and returns
 * the report it wrote. `reject: false` because several fixture specs fail by
 * design — the assertions are about the written report, never the exit code. */
async function runFixture(outputDir: string, extraArgs: string[] = []) {
  const result = await execa('npx', ['playwright', 'test', '--config', fixtureConfig, ...extraArgs], {
    cwd: repoRoot,
    env: { ...process.env, QUALFLARE_TEST_OUTPUT_DIR: outputDir },
    reject: false,
  });

  if (!fs.existsSync(outputDir)) {
    throw new Error(
      `playwright run produced no ${outputDir} — it likely failed to start. exit code: ${result.exitCode}\n` +
        `--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  }
  const reports = fs.readdirSync(outputDir).filter((f) => f.endsWith('.json'));
  if (reports.length === 0) {
    throw new Error(
      `playwright run wrote no report into ${outputDir}. exit code: ${result.exitCode}\n` +
        `--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  }
  return { result, reports };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON read back from disk, asserted field-by-field
function readReport(outputDir: string, file: string): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return JSON.parse(fs.readFileSync(path.join(outputDir, file), 'utf8')) as any;
}

describe('qualflare-playwright against a real playwright run', () => {
  let outputDir: string;

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualflare-playwright-integration-'));
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it(
    'writes one Collect report matching the wire contract, with attachments routed correctly',
    async () => {
      const { reports } = await runFixture(outputDir);

      // Exactly one report per process, however many specs ran.
      expect(reports).toHaveLength(1);
      const collect = readReport(outputDir, reports[0]!);

      expect(collect.framework).toBe('playwright');
      expect(collect.platform).toBe('web');
      expect(collect.branch).toBeNull();
      expect(collect.commit).toBeNull();
      // `metadata` is required for qualflare-cli's format detection, not
      // decoration — without it the CLI falls back to filename matching and a
      // file named *playwright* routes to the wrong parser entirely.
      expect(collect.metadata).toMatchObject({ cliName: 'qualflare-playwright' });
      expect(typeof collect.metadata.version).toBe('string');
      // A top-level `config` key is Playwright-JSON's detector signature and
      // would make the CLI mis-identify this format.
      expect(collect.config).toBeUndefined();
      // Real browserName, not the project name.
      expect(collect.browser).toBe('chromium');

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const allCases: any[] = collect.suites.flatMap((s: any) => s.cases);
      expect(allCases.length).toBeGreaterThan(0);
      // One Suite per spec file, named relative to Playwright's rootDir (the
      // common base of its testDirs) with POSIX separators — so the same spec
      // reported from a Windows and a Linux runner is ONE suite, and no CI
      // agent's absolute directory layout leaks into the report.
      for (const suite of collect.suites) {
        expect(suite.category).toBe('playwright');
        expect(suite.name).toMatch(/^[a-z-]+\.spec\.ts$/);
        expect(path.isAbsolute(suite.name)).toBe(false);
      }

      // The titles of the describe blocks, which Qualflare names a test by.
      const sameName = allCases.filter((c) => c.name === 'renders').map((c) => c.properties.fullTitle);
      expect(sameName).toEqual([undefined, 'Cart › renders', 'Cart › empty › renders']);

      const passing = allCases.find((c) => c.name === 'passes normally');
      expect(passing).toBeDefined();
      expect(passing.status).toBe('passed');
      expect(passing.retryCount).toBe(0);

      const failing = allCases.find((c) => c.name === 'fails with a recognizable error message');
      expect(failing.status).toBe('failed');
      expect(failing.error).toContain('qualflare-playwright-integration-test-marker');
      // error.snippet is included but must be ANSI-stripped, or it renders as
      // escape soup in a web UI.
      // eslint-disable-next-line no-control-regex
      expect(failing.error).not.toMatch(/\[/);

      // A flaky test collapses into ONE case, not one per attempt.
      const flaky = allCases.filter((c) => c.name === 'is flaky and eventually passes');
      expect(flaky).toHaveLength(1);
      expect(flaky[0].status).toBe('passed');
      expect(flaky[0].retryCount).toBe(1);
      expect(flaky[0].isFlaky).toBe(true);

      // test.fail() declares a failure expected, so Playwright reports
      // outcome 'expected' — that is a PASS, with the error text kept.
      const expectedFailure = allCases.find((c) => c.name === 'fails on purpose and is therefore expected');
      expect(expectedFailure.status).toBe('passed');

      const skipped = allCases.find((c) => c.name === 'is skipped statically');
      expect(skipped.status).toBe('skipped');
      // The test after a skipped one still runs and is reported.
      expect(allCases.find((c) => c.name === 'runs after a skipped test').status).toBe('passed');

      // Attachment routing: the three paths behave differently on purpose.
      const browserCase = allCases.find((c) => c.name.startsWith('fails while a page is open'));
      expect(browserCase).toBeDefined();
      const byName = (n: string) => browserCase.attachments.find((a: { name: string }) => a.name === n);

      // A screenshot now travels the same way a video does: written into
      // outputDir and referenced by name, never base64 in the report.
      const screenshot = byName('screenshot');
      expect(screenshot.mimeType).toBe('image/png');
      expect(screenshot.content).toBeUndefined();
      expect(typeof screenshot.localImagePath).toBe('string');
      expect(screenshot.localVideoPath).toBeUndefined();
      const shotPath = path.join(outputDir, screenshot.localImagePath);
      expect(fs.existsSync(shotPath)).toBe(true);
      expect(screenshot.fileSize).toBe(fs.statSync(shotPath).size);
      // The file has to be a real PNG, not just named one: the upload endpoint
      // cross-checks the extension against the MIME type it is handed.
      expect(fs.readFileSync(shotPath).subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      expect(screenshot.storageKey).toBeUndefined();

      const video = byName('video');
      expect(video.mimeType).toBe('video/webm');
      expect(video.content).toBeUndefined(); // never inlined
      expect(typeof video.localVideoPath).toBe('string');
      // localVideoPath is relative to the report file's own directory, and the
      // CLI is the only thing that uploads it — so the file must really exist.
      const videoPath = path.join(outputDir, video.localVideoPath);
      expect(fs.existsSync(videoPath)).toBe(true);
      expect(video.fileSize).toBe(fs.statSync(videoPath).size);
      // storageKey is the server's to assign; a reporter setting it would be
      // claiming an upload it never performed.
      expect(video.storageKey).toBeUndefined();

      // Traces are attached now that the upload endpoint's MIME allowlist
      // accepts application/zip. Like videos they are copied into outputDir
      // and referenced by path, never inlined — a trace is far past the inline
      // budget. Whether one is UPLOADED is the CLI's call
      // (--upload-artifacts=trace); the reporter's job is to write it.
      const everyAttachmentName = allCases.flatMap((c) => (c.attachments ?? []).map((a: { name: string }) => a.name));
      expect(everyAttachmentName).toContain('trace');

      const trace = allCases
        .flatMap((c) => c.attachments ?? [])
        .find((a: { name: string }) => a.name === 'trace');
      expect(trace.mimeType).toBe('application/zip');
      expect(trace.localTracePath).toMatch(/\.zip$/);
      expect(trace.content).toBeUndefined();
      expect(trace.storageKey).toBeUndefined();
      const tracePath = path.join(outputDir, trace.localTracePath);
      expect(fs.existsSync(tracePath)).toBe(true);
      expect(trace.fileSize).toBe(fs.statSync(tracePath).size);

      // The author-facing metadata API.
      const meta = allCases.find((c) => c.name.startsWith('exercises the author-facing metadata calls'));
      expect(meta.labels).toEqual([{ name: 'epic', value: 'Integration Testing' }]);
      expect(meta.links).toEqual([
        { type: 'issue', name: 'example issue', url: 'https://example.com/issue/1' },
      ]);
      expect(meta.priority).toBe('high');
      expect(meta.description).toContain('Exercises the qualflare.* metadata API');
      // qualflare.tag() works on every supported Playwright version...
      expect(meta.tags).toEqual(expect.arrayContaining(['qualflare-playwright-self-test']));
      // ...while Playwright's own @-tag from the title needs 1.42+.
      if (SUPPORTS_NATIVE_TAGS) {
        expect(meta.tags).toEqual(expect.arrayContaining(['@smoke']));
      } else {
        expect(meta.tags).not.toContain('@smoke');
      }
      // parameter() outside any step lands in Case.properties...
      expect(meta.properties['outside-step-param']).toBe('outside-value');
      // ...and inside qualflare.step() lands on that step.
      const manualStep = meta.steps.find((s: { name: string }) => s.name === 'a manual step');
      expect(manualStep.parameters).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'inside-step-param', value: 'inside-value' })]),
      );
      // qualflare.step() delegates to test.step(), so it must appear exactly
      // once — not doubled by also synthesizing one from the runtime message.
      expect(meta.steps.filter((s: { name: string }) => s.name === 'a manual step')).toHaveLength(1);
      expect(meta.attachments).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'note', mimeType: 'text/plain' })]),
      );

      // Step nesting survives as parentIndex, which is what lets the server
      // rebuild the tree (case_run_steps.parent_id).
      const nested = allCases.flatMap((c) => c.steps ?? []).filter((s: { parentIndex?: number }) => s.parentIndex !== undefined);
      expect(nested.length).toBeGreaterThan(0);

      // Every video file on disk must be referenced by the report. A retried
      // test reaches onTestEnd once per attempt, and only the final attempt's
      // attachments are reported — so without discarding superseded attempts,
      // the earlier one's video is copied and orphaned here forever.
      const videosOnDisk = fs.readdirSync(outputDir).filter((f) => f.endsWith('.webm'));
      const videosReferenced = new Set(
        allCases.flatMap((c) => (c.attachments ?? []).map((a: { localVideoPath?: string }) => a.localVideoPath)).filter(Boolean),
      );
      expect(videosOnDisk.length).toBe(videosReferenced.size);
      expect(new Set(videosOnDisk)).toEqual(videosReferenced);

      // An oversized attachment must be SKIPPED, never fatal: inlining it
      // would push the body past /collect's 10MB limit and lose the launch.
      const oversized = allCases.find((c) => c.name === 'an oversized attachment is skipped, not fatal');
      expect(oversized).toBeDefined();
      expect(oversized.status).toBe('passed');
      const oversizedNames = (oversized.attachments ?? []).map((a: { name: string }) => a.name);
      expect(oversizedNames).not.toContain('too-big');
      expect(oversizedNames).toContain('small-enough');

      // pw:api steps are filtered out by default — one browser test emits
      // hundreds and they would bury everything legible.
      const apiSteps = allCases.flatMap((c) => c.steps ?? []).filter((s: { keyword?: string }) => s.keyword === 'pw:api');
      expect(apiSteps).toHaveLength(0);
    },
    180_000,
  );

  it(
    'converts Playwright’s 1-based --shard into a 0-based shardIndex, one report per shard',
    async () => {
      await runFixture(outputDir, ['--shard=1/2']);
      await runFixture(outputDir, ['--shard=2/2']);

      const reports = fs.readdirSync(outputDir).filter((f) => f.endsWith('.json'));
      // Both shards share one outputDir and must not overwrite each other —
      // that co-location is exactly what `qf collect <dir>` merges.
      expect(reports).toHaveLength(2);

      const shardIndices = reports
        .map((f) => readReport(outputDir, f))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .flatMap((c: any) => c.suites.flatMap((s: any) => s.cases.map((tc: any) => tc.shardIndex)));

      // Playwright's --shard=1/2 is the FIRST shard; ours is 0-based, so this
      // must be {0,1} and never {1,2}.
      expect(new Set(shardIndices)).toEqual(new Set([0, 1]));
    },
    240_000,
  );

  it(
    'makes no network calls at all',
    async () => {
      // Asserted against the built bundle rather than a mock HTTP server.
      // Both sibling packages use a mock server for this, but theirs
      // implements POST /api/v1/attachments/upload-url — an endpoint the real
      // API did not serve, so the mock quietly asserted against a fiction.
      // Grepping the shipped bundle for call sites cannot drift that way.
      const bundles = ['dist/index.js', 'dist/reporter/index.js'].map((f) =>
        fs.readFileSync(path.join(repoRoot, f), 'utf8'),
      );
      for (const bundle of bundles) {
        expect(bundle).not.toMatch(/\bfetch\s*\(/);
        expect(bundle).not.toMatch(/require\(['"]node:https?['"]\)/);
        expect(bundle).not.toMatch(/from\s*['"]node:https?['"]/);
        expect(bundle).not.toMatch(/\bundici\b/);
      }
    },
    30_000,
  );

  it(
    'keeps typed values out of the report',
    async () => {
      const config = path.join(here, 'fixtures/playwright-project/secrets.config.ts');
      await execa('npx', ['playwright', 'test', '--config', config], {
        cwd: repoRoot,
        env: { ...process.env, QUALFLARE_TEST_OUTPUT_DIR: outputDir },
        reject: false,
      });
      const file = fs.readdirSync(outputDir).find((name) => name.endsWith('.json'))!;
      const raw = fs.readFileSync(path.join(outputDir, file), 'utf8');
      const cases = readReport(outputDir, file).suites.flatMap((s: { cases: unknown[] }) => s.cases);
      // Text attachments (Playwright's error context) are base64 in the report.
      const inline = cases
        .flatMap((c: { attachments?: { content?: string }[] }) => c.attachments ?? [])
        .map((a: { content?: string }) => Buffer.from(a.content ?? '', 'base64').toString());

      expect(cases).toHaveLength(3);
      expect(raw + inline.join()).not.toContain('Planted-Passw0rd!');
      // 1.53 is where titles became `Fill "value" <locator>`. Older titles carry no value, so
      // one that an error or the page repeats cannot be recognised there (README, "What is sent").
      const names = cases.flatMap((c: { steps?: { name: string }[] }) => (c.steps ?? []).map((s) => s.name));
      const [major, minor] = playwrightVersion.split('.').map(Number);
      if (major === 1 && minor! >= 53) {
        expect(raw + inline.join()).not.toMatch(/ant\\*"?\\*Quote|PlantEnter77/);
        expect(names).toContain("Fill \"••••••\" getByLabel('Password')");
      }
    },
    120_000,
  );
});
