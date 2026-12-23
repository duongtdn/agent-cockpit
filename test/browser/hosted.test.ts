import { type Browser, chromium, type Page } from 'playwright';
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

/**
 * Minimizes a page's window and restores it: it loses the focus and has it
 * again, by the browser's own events. Playwright has every page believe it
 * has the focus, which hides them, unless it is told not to.
 */
async function leftAndComeBackTo(page: Page): Promise<void> {
  const browserSide = await page.context().newCDPSession(page);
  await browserSide.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  const { windowId } = await browserSide.send('Browser.getWindowForTarget');
  for (const windowState of ['minimized', 'normal'] as const) {
    await browserSide.send('Browser.setWindowBounds', { windowId, bounds: { windowState } });
  }
  await browserSide.detach();
}

it.each<[string, (site: HostedSite, page: Page) => unknown, number[]]>([
  // Asked with the cookie of now, it is told of the other: with none it would be a 401.
  ['as its window is given the focus', (_site, page) => leftAndComeBackTo(page), [426]],
  ['as its connection drops', (site) => site.cutPages(), []],
])(
  'a page whose browser another person signs in to is told so, and shows nothing of theirs: %s',
  async (_when, happens, answered) => {
    const context = await browser.newContext();
    try {
      for (const [user, question] of [
        ['ann', 'Which color?'],
        ['bob', 'Which size?'],
      ] as const) {
        const agent = site.agent('k1', user);
        await agent.begin();
        await agent.call('ask', { question });
      }
      const anns = await context.newPage();
      const answers: number[] = [];
      anns.on('response', (response) => {
        if (response.url().includes('/follow/channel')) answers.push(response.status());
      });
      await anns.goto(`${site.origin}/sign-in`);
      const items = anns.getByRole('listitem');
      await eventually(async () =>
        expect(await items.allTextContents()).toEqual(['Which color?Send']),
      );

      const bobs = await context.newPage();
      await bobs.goto(`${site.origin}/sign-in?as=bob`);
      await eventually(async () =>
        expect(await bobs.getByRole('listitem').allTextContents()).toEqual(['Which size?Send']),
      );
      expect(await anns.locator('#errors').textContent()).toBe('');
      await happens(site, anns);

      const errors = async () =>
        ((await anns.locator('#errors').textContent()) ?? '')
          .trim()
          .split('\n')
          .map((line) => line && (JSON.parse(line) as { code: string }).code);
      await eventually(async () => expect(await errors()).toEqual(['no-user']));
      expect(answers).toEqual(answered);
      expect(await items.allTextContents()).toEqual(['Which color?Send']);
    } finally {
      await context.close();
    }
  },
);
