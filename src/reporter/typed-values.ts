import type { TestResult, TestStep } from '@playwright/test/reporter';

import { MASKED_PLACEHOLDER as HIDDEN } from '../shared/parameters.js';
import type { Attachment, Step } from '../shared/types.js';

const MIN_VALUE_LENGTH = 3;

/** `Fill "value" getByLabel('Password')` — Playwright 1.53 and newer. The
 * locator that follows is optional, and `locator.describe()` text can replace
 * it, so the second form takes everything up to the last quote. */
const QUOTED_TITLE = [
  /^((?:Fill|Type|Insert) ")([\s\S]*?)("(?=$| (?:locator|frameLocator|getBy\w+)\())/,
  /^((?:Fill|Type|Insert) ")([\s\S]*)(")/,
];
/** `page.type(#password, value)`: the selector comes first. */
const SELECTOR_CALL_TITLE = /^((?:page|frame)\.(?:fill|type|pressSequentially|insertText)\([^\n]*?, )([\s\S]*)(\))$/;
/** `locator.getByLabel('Password').fill(value)`, `keyboard.type(value)` —
 * before 1.53. `page.fill(selector)` carries no value and is left alone. */
const CALL_TITLE = /^((?!(?:page|frame)\.\w+\()[\s\S]*?\b(?:fill|type|pressSequentially|insertText)\()([\s\S]*)(\))$/;

/** A call log line of an error: `- fill("value")`. */
const CALL_LOG = /\b(?:fill|type)\("([^\n]*)"\)/g;
/** The value written literally in a code frame: `.fill('#password', 'value')`. */
const SOURCE_LITERAL =
  /(\.(?:fill|type|pressSequentially|insertText)\((?:[^\n]*?,\s*)?)(['"`])((?:\\.|(?!\2)[^\\\n])+)\2(?=\s*(?:,\s*\{[^\n]*)?\))/g;

/** What a failed `toHaveValue` prints: the field's content and what it was
 * compared with. */
const ASSERTED_VALUE = /((?:(?:Expected|Received)(?: string| pattern)?:|unexpected value)[ \t]*)"[^\n]*"/g;

// eslint-disable-next-line no-control-regex -- matching ANSI escapes requires the escape byte itself
const ANSI = /\u001b\[[0-9;]*m/g;

const TEXT_ATTACHMENT = /^(text\/|application\/(json|xml))/;

/** Replaces the value in the title of a fill or type API step. */
export function hideInTitle(title: string): string {
  for (const pattern of [...QUOTED_TITLE, SELECTOR_CALL_TITLE, CALL_TITLE]) {
    if (pattern.test(title)) {
      return title.replace(pattern, (_match, before: string, _value, after: string) => before + HIDDEN + after);
    }
  }
  return title;
}

function valueInTitle(title: string): string | undefined {
  for (const pattern of [...QUOTED_TITLE, SELECTOR_CALL_TITLE, CALL_TITLE]) {
    const match = pattern.exec(title);
    if (match) return match[2];
  }
  return undefined;
}

/**
 * Keeps what a test typed out of the text that can repeat it: errors, code
 * frames, output, other step titles and text attachments such as Playwright's
 * error context. The values are read from every attempt's step titles, call
 * logs and code frames, including the steps that are not reported.
 */
export function typedValueFilter(results: readonly TestResult[]) {
  const values = new Set<string>();
  const add = (value: string | undefined): void => {
    if (value === undefined) return;
    // Titles write a line break as "\n".
    for (const written of [value, value.replaceAll('\\n', '\n')]) {
      // Enter or Tab typed after the value is not part of what gets repeated,
      // and each line of a longer text can be repeated on its own.
      const trimmed = written.replace(/^[\r\n\t]+|[\r\n\t]+$/g, '');
      for (const text of [trimmed, ...trimmed.split(/(?:\\[nrt]|[\r\n\t])+/)]) {
        if (text.length < MIN_VALUE_LENGTH || text === HIDDEN) continue;
        // Assertions and source lines write quotes and backslashes escaped.
        const singleQuoted = text.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
        values.add(text).add(JSON.stringify(text).slice(1, -1)).add(singleQuoted);
      }
    }
  };
  const readError = (text: string | undefined): void => {
    const plain = text?.replace(ANSI, '') ?? '';
    for (const match of plain.matchAll(CALL_LOG)) add(match[1]);
    for (const match of plain.matchAll(SOURCE_LITERAL)) add(match[3]);
  };
  const readSteps = (steps: readonly TestStep[]): void => {
    for (const step of steps) {
      if (step.category === 'pw:api') add(valueInTitle(step.title));
      readError(step.error?.message);
      readSteps(step.steps);
    }
  };
  for (const result of results) {
    readSteps(result.steps);
    readError(result.error?.message);
    readError(result.error?.stack);
    readError(result.error?.snippet);
  }

  const patterns = [...values]
    .sort((a, b) => b.length - a.length)
    // Not inside a longer word or a selector: typing "password" keeps "#password".
    .map((v) => new RegExp(`(?<![\\w#.-])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'));

  const hide = (text: string): string => {
    // Colors can split a value in two, so they go first.
    let result = patterns
      .reduce((out, pattern) => out.replace(pattern, HIDDEN), text.replace(ANSI, ''))
      .replace(CALL_LOG, (line, value: string) => line.replace(`"${value}"`, () => `"${HIDDEN}"`))
      .replace(SOURCE_LITERAL, (_match, call: string, quote: string) => `${call}${quote}${HIDDEN}${quote}`);
    if (result.includes('toHaveValue')) {
      result = result.replace(ASSERTED_VALUE, `$1"${HIDDEN}"`);
    }
    return result;
  };

  return {
    hide,
    hideStep(step: Step): Step {
      return {
        ...step,
        name: hide(step.keyword === 'pw:api' ? hideInTitle(step.name) : step.name),
        ...(step.error ? { error: hide(step.error) } : {}),
      };
    },
    hideAttachment(attachment: Attachment): Attachment {
      if (!attachment.content || !TEXT_ATTACHMENT.test(attachment.mimeType ?? '')) return attachment;
      const text = Buffer.from(attachment.content, 'base64').toString('utf8');
      const hidden = hide(text);
      if (hidden === text) return attachment;
      const bytes = Buffer.from(hidden, 'utf8');
      return { ...attachment, content: bytes.toString('base64'), fileSize: bytes.byteLength };
    },
  };
}
