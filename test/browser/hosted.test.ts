import { type Browser, chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { eventually } from '../support/eventually.ts';
import { type HostedSite, startHostedSite } from '../support/hosted-site.ts';
import { resultOf } from '../support/http-agent.ts';

/**
 * A page of an app's own site in a real browser: the site's cookie and the
 * page's origin are the browser's to send, on its requests and its handshake.
 */

let browser: Browser;
let site: HostedSite;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  site = await startHostedSite();
});

afterEach(async () => {
  await site.close();
});

it('a signed-in person’s page follows a request of their agent’s and answers it, and the agent reads the answer', async () => {
  const context = await browser.newContext();
  try {
    const agent = site.agent('k1');
    await agent.begin();
    const page = await context.newPage();
    await page.goto(`${site.origin}/sign-in`);
    const call = await agent.call('ask', { question: 'Which color?' });

    const request = page.getByRole('listitem').filter({ hasText: 'Which color?' });
    // What the page was refused with says more than a list that stays as it is.
    const lists = (count: number) =>
      eventually(async () =>
        expect([await page.locator('#errors').textContent(), await request.count()]).toEqual([
          '',
          count,
        ]),
      );
    await lists(1);
    await request.getByLabel('Answer').fill('Green.');
    await request.getByRole('button', { name: 'Send' }).click();
    await lists(0);

    expect(await resultOf(call)).toMatchObject({ content: [{ text: '{"answer":"Green."}' }] });
    expect(await page.evaluate(() => document.cookie)).toBe('');
  } finally {
    await context.close();
  }
});
