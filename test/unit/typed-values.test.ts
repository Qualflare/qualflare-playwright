import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveConfig, type QualflarePlaywrightOptions } from '../../src/config/resolve-config.js';
import { AttachmentBudget } from '../../src/reporter/attachment-reader.js';
import { buildCase } from '../../src/reporter/case-builder.js';

const PASSWORD = 'Planted-Passw0rd!';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- structural TestStep fake
function step(title: string, category = 'pw:api', error?: string, steps: any[] = []): any {
  return { title, category, duration: 1, steps, ...(error ? { error: { message: error } } : {}) };
}

/** One failed test with `steps`, as the reporter sees it at the end of a run. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- structural TestStep fake
function build(steps: any[], options: QualflarePlaywrightOptions = {}, error: Record<string, unknown> = {}) {
  const config = resolveConfig(
    { includeApiSteps: true, branch: null, commit: null, ...options },
    { detectCi: () => ({}) },
  );
  const failure = {
    message: `expect(locator).toHaveValue failed\nExpected: "x"\nReceived: "${PASSWORD}"`,
    stack: `Error: Received: "${PASSWORD}"\n    at login.spec.ts:9:3`,
    snippet: `> 9 |   await page.fill('#password', '${PASSWORD}');`,
    ...error,
  };
  const result = (retry: number) => ({
    retry,
    workerIndex: 0,
    status: 'failed',
    duration: 1,
    startTime: new Date(0),
    error: failure,
    steps,
    stdout: [`typed ${PASSWORD}\n`],
    stderr: [],
    attachments: [],
  });
  const attachment = {
    name: 'error-context',
    mimeType: 'text/markdown',
    content: Buffer.from(`- textbox "Password": ${PASSWORD}\n`).toString('base64'),
  };
  const test = {
    id: 't1',
    title: 'logs in',
    results: [result(0), result(1)],
    outcome: () => 'unexpected',
    location: { file: '/repo/login.spec.ts', line: 1, column: 1 },
    titlePath: () => ['', 'chromium', 'login.spec.ts', 'logs in'],
    parent: { project: () => undefined },
  };
  const testCase = buildCase(
    test as never,
    config,
    new Map([['t1:1', [attachment]]]),
    new AttachmentBudget(1_000_000),
  )!;
  const inline = Buffer.from(testCase.attachments![0]!.content!, 'base64').toString();
  return { testCase, text: JSON.stringify(testCase) + inline };
}

describe('typed values', () => {
  afterEach(() => vi.unstubAllEnvs());

  const steps = () => [
    step(`Fill "${PASSWORD}" getByLabel('Password')`),
    step(`Type "${PASSWORD}" locator('#password')`),
    step(`Insert "${PASSWORD}"`),
    step('Press "Enter" getByLabel(\'Password\')'),
    step(`log in with ${PASSWORD}`, 'test.step'),
    step(`Fill "${PASSWORD}" the password box`, 'pw:api', `Timeout\nCall log:\n  - fill("${PASSWORD}")`),
  ];

  it('are nowhere in the case by default, while locators and actions stay', () => {
    const { testCase, text } = build(steps());

    expect(text).not.toContain(PASSWORD);
    expect(testCase.steps!.map((s) => s.name)).toEqual([
      'Fill "••••••" getByLabel(\'Password\')',
      'Type "••••••" locator(\'#password\')',
      'Insert "••••••"',
      'Press "Enter" getByLabel(\'Password\')',
      'log in with ••••••',
      'Fill "••••••" the password box',
    ]);
    expect(testCase.steps!.at(-1)!.error).toBe('Timeout\nCall log:\n  - fill("••••••")');
    expect(testCase.error).toContain('Received: "••••••"');
    expect(testCase.attempts![0]!.snippet).toContain("page.fill('#password', '••••••')");
  });

  it('covers the titles of Playwright before 1.53', () => {
    const { testCase, text } = build([
      step(`locator.getByLabel('Password').fill(${PASSWORD})`),
      step(`locator.getByLabel('Password').pressSequentially(${PASSWORD})`),
      step(`keyboard.type(${PASSWORD})`),
      step(`page.type(#password, ${PASSWORD})`),
      step('page.fill(#password)'),
    ]);

    expect(text).not.toContain(PASSWORD);
    expect(testCase.steps!.map((s) => s.name)).toEqual([
      "locator.getByLabel('Password').fill(••••••)",
      "locator.getByLabel('Password').pressSequentially(••••••)",
      'keyboard.type(••••••)',
      'page.type(#password, ••••••)',
      'page.fill(#password)',
    ]);
  });

  it('are found in the code frame and call log when no title carries them', () => {
    const { text } = build([step('page.fill(#password)')], {}, {
      message: `page.fill: Timeout\nCall log:\n  -   fill("${PASSWORD}")`,
      stack: 'Error\n    at login.spec.ts:9:3',
    });

    expect(text).not.toContain(PASSWORD);
  });

  it('are hidden in colored errors', () => {
    const colored = `Received: "\u001b[31mPlanted-\u001b[7mPassw0rd!\u001b[27m\u001b[39m"`;
    const { testCase } = build([step(`keyboard.type(${PASSWORD})`), step('expect.toBe', 'expect', colored)]);

    expect(testCase.steps![1]!.error).toBe('Received: "••••••"');
  });

  it('are hidden in value assertions when the step title has no value', () => {
    // locator.fill() before Playwright 1.52: nothing says what was typed.
    const message =
      'expect(locator).toHaveValue(expected)\nExpected string: "unseen-secret-1"\n' +
      'Received string: "\u001b[31munseen-secret-2\u001b[39m"\nCall log:\n  -   unexpected value "unseen-secret-2"';
    const { testCase, text } = build(
      [step("locator.getByLabel('Password').fill"), step('expect.toHaveValue', 'expect', message)],
      {},
      { message, stack: message, snippet: undefined },
    );

    expect(testCase.steps![1]!.error).not.toContain('unseen-secret');
    expect(testCase.error).not.toContain('unseen-secret');
    expect(text.match(/unseen-secret/g)).toBeNull();
  });

  it('are hidden where an assertion prints quotes and backslashes escaped', () => {
    const value = 'Pl"ant\\Quote 42';
    const printed = 'expect(locator).toHaveText(expected)\nReceived: ' + JSON.stringify(`Hello ${value}`);
    const { testCase } = build([step(`Fill "${value}" locator('#a')`), step('expect.toHaveText', 'expect', printed)]);

    expect(testCase.steps![1]!.error).toBe('expect(locator).toHaveText(expected)\nReceived: "Hello ••••••"');
  });

  it('are hidden in source lines that write them escaped', () => {
    const value = 'Pl"ant\\Quote\'s';
    const source = "3 | const quoted = 'Pl\"ant\\\\Quote\\'s';";
    const { testCase } = build([step(`Fill "${value}" locator('#a')`), step('expect.toBe', 'expect', source)]);

    expect(testCase.steps![1]!.error).toBe("3 | const quoted = '••••••';");
  });

  it('are hidden without the Enter or Tab typed after them, keeping the lines apart', () => {
    const repeated = 'rejected PlantEnter77, PlantTab88.\nrejected PlantEnter77\nat login';
    const { testCase } = build([
      step('Type "PlantEnter77\\n" locator(\'#a\')'),
      step('keyboard.type(PlantTab88\t)'),
      step('expect.toBe', 'expect', repeated),
    ]);

    expect(testCase.steps![2]!.error).toBe('rejected ••••••, ••••••.\nrejected ••••••\nat login');
  });

  it('are sent as before with includeTypedValues or its environment variable', () => {
    expect(build(steps(), { includeTypedValues: true }).testCase.steps![0]!.name).toContain(PASSWORD);

    vi.stubEnv('QUALFLARE_INCLUDE_TYPED_VALUES', 'true');
    expect(build(steps()).testCase.error).toContain(PASSWORD);
  });
});
