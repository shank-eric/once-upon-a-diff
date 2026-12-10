/*
 * The default shot engine of `once-upon story shoot`: Playwright's chromium, a fresh page for each screen (imported only when a shot
 * is wanted, so nothing else pays for it). A shot is a PNG file in a folder this engine owns and removes on `close`, plus the
 * response status and alert text, so the caller can refuse a page that shows an error. It never intercepts or fakes a request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Shooter } from './shot-types.ts';

export async function playwrightShooter(recipe: { ready?: string }): Promise<Shooter> {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'once-upon-shots-'));
  let browser: { close(): Promise<void> } | undefined;
  const close = async () => {
    await browser?.close().catch(() => undefined);
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    const { chromium } = await import('playwright-core');
    const launched = await chromium.launch();
    browser = launched;
    let count = 0;
    return {
      close,
      async shoot(request) {
        const page = await launched.newPage({ viewport: request.viewport });
        try {
          const url = new URL(request.url, recipe.ready).href;
          const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
          const file = path.join(folder, `${(count += 1)}.png`);
          const { width } = request.viewport;
          const tall = request.fullPage
            ? Number(await page.evaluate('document.documentElement.scrollHeight'))
            : 0;
          await page.screenshot({
            path: file,
            ...(tall > request.viewport.height
              ? {
                  fullPage: true,
                  clip: { x: 0, y: 0, width, height: Math.min(tall, request.maxHeight) },
                }
              : {}),
          });
          const alerts = String(
            await page.evaluate(
              "Array.from(document.querySelectorAll('[role=alert], [data-error]')).map((el) => el.innerText).join('\\n')",
            ),
          );
          return { file, status: response?.status() ?? 0, alerts };
        } finally {
          await page.close();
        }
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}
