import { expect, test } from '@playwright/test';

const PASSWORD = 'Planted-Passw0rd!';
const FORM = '<label>Password <input id="password" type="password"></label>';

test('types a password, then fails an assertion on it', async ({ page }) => {
  await page.setContent(FORM);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel('Password').fill('');
  await page.getByLabel('Password').pressSequentially(PASSWORD);
  await page.keyboard.insertText(PASSWORD);
  await page.fill('#password', 'Planted-Passw0rd!');
  console.log('done typing');
  await expect(page.getByLabel('Password')).toHaveValue('something else', { timeout: 200 });
});

test('cannot fill a disabled field', async ({ page }) => {
  await page.setContent('<input id="password" disabled>');
  await page.fill('#password', 'Planted-Passw0rd!', { timeout: 300 });
});
