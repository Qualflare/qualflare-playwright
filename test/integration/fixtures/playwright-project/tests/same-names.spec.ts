import { expect, test } from '@playwright/test';

test('renders', () => {
  expect(1).toBe(1);
});

test.describe('Cart', () => {
  test('renders', () => {
    expect(1).toBe(1);
  });

  test.describe('empty', () => {
    test('renders', () => {
      expect(1).toBe(1);
    });
  });
});
