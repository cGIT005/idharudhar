// Starts the app on a free port and opens it in the Chrome that is already on the machine.
import { after, before } from 'node:test';
import { chromium } from 'playwright';
import { app } from '../server.mjs';

export function useApp() {
  const opened = {};
  before(async () => {
    await new Promise((ready) => app.listen(0, ready));
    opened.address = `http://localhost:${app.address().port}`;
    opened.browser = await chromium.launch({ channel: 'chrome' });
  });
  after(async () => {
    await opened.browser?.close();
    app.closeAllConnections();
    app.close();
  });
  return opened;
}
