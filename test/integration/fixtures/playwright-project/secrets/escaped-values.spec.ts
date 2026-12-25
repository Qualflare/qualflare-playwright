import { expect, test } from '@playwright/test';

const FORM = '<label>Password <input id="password" type="password"></label>';

test('repeats values with quotes, backslashes and a trailing Enter', async ({ page }) => {
  await page.setContent(`${FORM}<p id="echo"></p>`);
  const quoted = 'Pl"ant\\Quote: {x} 42';
  await page.getByLabel('Password').fill(quoted);
  await page.getByLabel('Password').fill('');
  await page.getByLabel('Password').pressSequentially('PlantEnter77\n');
  await page.locator('#echo').evaluate((el, text) => (el.textContent = `Hello ${text}`), quoted);
  await expect.soft(page.locator('#echo')).toHaveText('nobody', { timeout: 200 });
  throw new Error('rejected PlantEnter77');
});
