import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getLocale, setLocale, t } from '../i18n/index.js';
import { LOCALES } from '../i18n/shippedLocales.js';
import {
  measureOverlayEntry,
  paintNativeCard,
  placementVariants,
} from '../overlays/worldOverlayDraw.js';
import { ageChipText, ageChipWidestText, updatedAgoText } from './dataAge.js';

// The longest age each unit shows: 59 s, 59 min, 47 h, and a 999-day-old copy.
const WIDEST_AGES_MS = [59_000, 59 * 60_000, 47 * 3_600_000, 999 * 86_400_000];

// Visible characters: bidi isolates around numbers take no room.
const shownLength = (text) => Array.from(text.replace(/[⁦-⁩]/g, '')).length;

function eachLocale(run) {
  const was = getLocale();
  try {
    for (const locale of LOCALES) {
      setLocale(locale);
      run(locale);
    }
  } finally {
    setLocale(was);
  }
}

test('a chip shows the age in its largest whole unit', () => {
  setLocale('en');
  assert.equal(ageChipText(45_000), '45S AGO');
  assert.equal(ageChipText(3 * 60_000), '3M AGO');
  assert.equal(ageChipText(5 * 3_600_000), '5H AGO');
  assert.equal(ageChipText(3 * 86_400_000), '3D AGO');
  assert.equal(ageChipText(Number.NaN), '');
});

test('a line says when the data was last updated', () => {
  setLocale('en');
  assert.equal(updatedAgoText(3 * 60_000), 'Updated 3 min ago');
  assert.equal(updatedAgoText(Number.NaN), '');
});

test('every locale words the age without the English unit letters', () => {
  eachLocale((locale) => {
    if (locale === 'en') return;
    const chip = ageChipText(3 * 60_000);
    assert.ok(chip, locale);
    assert.notEqual(chip, '3M AGO', locale);
  });
});

test('an age chip fits the layer row chip in every locale', () => {
  // The English chip keeps its 82px minimum (9px mono, about 6.2px a
  // character with spacing, 10px padding each side): nine characters fit.
  // Other languages size the chip to its text, and no age outgrows the
  // widest state chip a row has always shown (es "DESACTUALIZADO", 14).
  eachLocale((locale) => {
    const budget = locale === 'en' ? 9 : 14;
    for (const ms of WIDEST_AGES_MS) {
      const chip = ageChipText(ms);
      assert.ok(
        shownLength(chip) <= budget,
        `${locale} "${chip}" is ${shownLength(chip)} characters`,
      );
    }
  });
});

// A canvas stand-in that measures every character wider than the card's
// 9px mono chip font draws it (5.4px), wide characters twice that.
function measuringContext() {
  const texts = [];
  const width = (text) =>
    Array.from(String(text)).reduce(
      (sum, ch) =>
        sum +
        (/[\u1100-\uffef]/.test(ch) && !/[\u0400-\u06ff]/.test(ch) ? 12 : 6),
      0,
    );
  const noop = () => {};
  return {
    texts,
    font: '',
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    measureText: (text) => ({ width: width(text) }),
    fillText: (text) => texts.push(String(text)),
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arcTo: noop,
    roundRect: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    setLineDash: noop,
  };
}

test('a tracked card shows its whole age or SIGNAL LOST chip in every locale', () => {
  eachLocale((locale) => {
    const chips = [...WIDEST_AGES_MS.map(ageChipText), t('SIGNAL LOST')];
    for (const chip of chips) {
      const ctx = measuringContext();
      // The shortest title a tracked aircraft has, so the card is narrowest.
      const entry = {
        variant: 'tracked',
        title: 'N1',
        status: chip,
        details: ['ALT 3,500 ft'],
        accent: '#38f2ff',
      };
      entry._overlayLayout = measureOverlayEntry(ctx, entry, {});
      const placement = placementVariants({
        anchorX: 300,
        anchorY: 300,
        width: entry._overlayLayout.w,
        height: entry._overlayLayout.h,
        viewportWidth: 800,
        viewportHeight: 600,
        gapY: 22,
        leaderOffsetY: 12,
        preferred: 'above',
      })[0];
      paintNativeCard(ctx, entry, placement, 1, 1, 1, 1, 1);
      assert.ok(
        ctx.texts.includes(chip.toUpperCase()),
        `${locale} chip "${chip}" drawn as ${JSON.stringify(ctx.texts)}`,
      );
    }
  });
});

function paintCard(entry) {
  const ctx = measuringContext();
  entry._overlayLayout = measureOverlayEntry(ctx, entry, {});
  const placement = placementVariants({
    anchorX: 300,
    anchorY: 300,
    width: entry._overlayLayout.w,
    height: entry._overlayLayout.h,
    viewportWidth: 800,
    viewportHeight: 600,
    gapY: 22,
    leaderOffsetY: 12,
    preferred: 'above',
  })[0];
  paintNativeCard(ctx, entry, placement, 1, 1, 1, 1, 1);
  return { texts: ctx.texts, width: entry._overlayLayout.w };
}

// A tracked airliner's full header line: callsign, flight level and speed.
const AIRLINER_HEADER = 'UAL1234 · FL350 · 450 kts';

test('a tracked card cuts its header, never its status, in every locale', () => {
  eachLocale((locale) => {
    const cues = [
      { status: ageChipText(59 * 60_000), line: '' },
      { status: '', line: t('POSITION UNCONFIRMED') },
      {
        status: t('SIGNAL LOST'),
        line: t('No report for {time}', { time: '59 min' }),
      },
      // An emergency takes the chip; the lost signal keeps its own line.
      {
        status: 'EMERGENCY',
        line: t('SIGNAL LOST · {time}', { time: '59 min' }),
      },
    ];
    for (const { status, line } of cues) {
      const { texts } = paintCard({
        variant: 'tracked',
        title: AIRLINER_HEADER,
        status,
        details: [line, 'United Airlines · Boeing 787-9'].filter(Boolean),
        accent: '#38f2ff',
      });
      for (const shown of [status, line].filter(Boolean)) {
        assert.ok(
          texts.includes(shown) || texts.includes(shown.toUpperCase()),
          `${locale} "${shown}" drawn as ${JSON.stringify(texts)}`,
        );
      }
    }
  });
});

test('a tracked card keeps one width while its age chip counts', () => {
  eachLocale((locale) => {
    for (const [from, to] of [
      [9_000, 10_000],
      [9 * 60_000, 10 * 60_000],
      [9 * 3_600_000, 10 * 3_600_000],
    ]) {
      const width = (ms) =>
        paintCard({
          variant: 'tracked',
          title: 'N1',
          status: ageChipText(ms),
          statusSizer: ageChipWidestText(ms),
          details: [],
          accent: '#38f2ff',
        }).width;
      assert.equal(width(from), width(to), `${locale} ${from} → ${to} ms`);
    }
  });
});

test('a vessel card gives the age of its last position a line of its own', () => {
  eachLocale((locale) => {
    const age = updatedAgoText(59 * 60_000);
    const mmsi = 'MMSI 123456789 · POS: 12:34:56Z';
    const { texts } = paintCard({
      variant: 'tracked',
      title: 'EVER GIVEN',
      details: ['CONTAINER SHIP · 14.5KT · 231°', mmsi, age],
      accent: '#38f2ff',
    });
    // The card draws a time as its own run; nothing is cut (no ellipsis).
    const drawn = texts.join('');
    for (const shown of [mmsi, age])
      assert.ok(
        drawn.includes(shown) && !drawn.includes('…'),
        `${locale} "${shown}" drawn as ${JSON.stringify(texts)}`,
      );
  });
});
