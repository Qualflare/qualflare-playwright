import { describe, expect, it } from 'vitest';

import { fullTitle } from '../../src/reporter/case-builder.js';

/** `TestCase.titlePath()`: the root, the project, the file, the describe titles and the title. */
const inFile = (...titles: string[]) => ({ titlePath: () => ['', 'chromium', 'cart.spec.ts', ...titles] });

describe('fullTitle', () => {
  it('joins the describe titles and the title', () => {
    expect(fullTitle(inFile('Cart', 'empty', 'renders'))).toBe('Cart › empty › renders');
  });

  it('is absent outside a describe block', () => {
    expect(fullTitle(inFile('renders'))).toBeUndefined();
  });

  it('leaves out a describe block without a title', () => {
    expect(fullTitle(inFile('', 'Cart', 'renders'))).toBe('Cart › renders');
    expect(fullTitle(inFile('', 'renders'))).toBeUndefined();
  });
});
