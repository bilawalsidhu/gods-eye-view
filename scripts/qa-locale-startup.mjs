#!/usr/bin/env node
// Run against Vite dev and again against the built preview via QA_BASE_URL.
// Native Node tests cannot detect Chrome rejecting a JS response to a JSON import.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { shippedCatalogLocales } from '../build/localeChunks.js';
import { chromeExecutablePath } from './qa-chrome.mjs';

const base = process.env.QA_BASE_URL || 'http://localhost:4173';
const loading = 'Initializing photorealistic world...';
const catalog = new RegExp(
  `/(?:locales/|assets/)(${shippedCatalogLocales().join('|')})(?:\\.json|-[^/]+\\.js)$`,
);
const browser = await puppeteer.launch({
  executablePath: chromeExecutablePath(),
  headless: true,
});
try {
  for (const lang of ['de', 'ar', 'en']) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    const requested = new Set();
    page.on('request', (request) => {
      const match = new URL(request.url()).pathname.match(catalog);
      if (match) requested.add(match[1]);
    });
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /\[i18n\]|MIME type/i.test(message.text())
      ) {
        errors.push(message.text());
      }
    });
    // Capture the first translated status before the globe replaces it.
    await page.evaluateOnNewDocument(() => {
      const observer = new MutationObserver(() => {
        if (!document.documentElement?.hasAttribute('data-locale-pending')) {
          window.initialStatus =
            document.querySelector('.loader-status')?.textContent;
          observer.disconnect();
        }
      });
      observer.observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ['data-locale-pending'],
      });
    });
    const url = new URL(base);
    url.searchParams.set('lang', lang);
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('html:not([data-locale-pending])');
    const actual = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      status: window.initialStatus,
    }));
    const status =
      lang === 'en'
        ? loading
        : JSON.parse(
            readFileSync(
              new URL(`../src/i18n/locales/${lang}.json`, import.meta.url),
              'utf8',
            ),
          )[loading];
    assert.deepEqual(errors, []);
    assert.deepEqual(actual, {
      lang,
      dir: lang === 'ar' ? 'rtl' : 'ltr',
      status,
    });
    assert.deepEqual([...requested], lang === 'en' ? [] : [lang]);
    console.log(`PASS ${lang} (${actual.dir}) — ${actual.status}`);
    await context.close();
  }
} finally {
  await browser.close();
}
