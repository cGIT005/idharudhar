import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useApp } from './open-app.mjs';

const opened = useApp();

test('the page opens in a browser and says what it is', async () => {
  const page = await opened.browser.newPage();
  await page.goto(opened.address);
  assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), 'Split the bill');
  await page.close();
});

test('an address that does not exist says so', async () => {
  const response = await fetch(`${opened.address}/nothing-here`);
  assert.equal(response.status, 404);
  assert.equal(await response.text(), 'This page does not exist.');
});
