// src/data/commonsVesselPhoto.test.mjs — the Wikidata and Commons answers are
// read into one credited, licensed photo, and nothing but Commons' own
// hosts is ever shown or linked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryMembersUrl,
  imageInfoUrl,
  parseCommonsVesselPhoto,
  plainText,
  readCategoryMembers,
  readImageInfo,
  readWikidataEntity,
  readWikidataSearch,
  vesselPhotoIds,
  wikidataEntityUrl,
  wikidataSearchUrl,
} from './commonsVesselPhoto.js';

const TITLE = 'File:Ever Given (ship, 2018) 001.jpg';

const INFO = Object.freeze({
  url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Ever_Given.jpg',
  descriptionurl:
    'https://commons.wikimedia.org/wiki/File:Ever_Given_(ship,_2018)_001.jpg',
  thumburl:
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Ever_Given.jpg/800px-Ever_Given.jpg',
  thumbwidth: 800,
  thumbheight: 533,
  width: 3000,
  height: 2000,
  extmetadata: {
    Artist: {
      value:
        '<a href="//commons.wikimedia.org/wiki/User:Sea">A. Sea &amp; Co</a>',
    },
    LicenseShortName: { value: 'CC BY-SA 4.0' },
    License: { value: 'cc-by-sa-4.0' },
  },
});

const PHOTO = Object.freeze({
  found: true,
  src: INFO.thumburl,
  width: 800,
  height: 533,
  photographer: 'A. Sea & Co',
  licence: 'CC BY-SA 4.0',
  link: INFO.descriptionurl,
});

const pages = (...entries) => ({
  query: {
    pages: entries.map(([title, info]) => ({
      title,
      ...(info && { imageinfo: [info] }),
    })),
  },
});

test('only a seven-digit IMO and a nine-digit MMSI are asked for', () => {
  assert.deepEqual(vesselPhotoIds({ imo: '9811000', mmsi: '353136000' }), {
    imo: '9811000',
    mmsi: '353136000',
  });
  assert.deepEqual(vesselPhotoIds({ imo: 'IMO 9811000', mmsi: '' }), {
    imo: '9811000',
    mmsi: '',
  });
  assert.deepEqual(vesselPhotoIds({ imo: '0', mmsi: '12/../x' }), {
    imo: '',
    mmsi: '',
  });
});

test('the Wikidata search asks the API for the items with one statement', () => {
  const url = new URL(wikidataSearchUrl('P458', '9241061'));
  assert.equal(url.origin + url.pathname, 'https://www.wikidata.org/w/api.php');
  assert.equal(url.searchParams.get('action'), 'query');
  assert.equal(url.searchParams.get('list'), 'search');
  assert.equal(url.searchParams.get('origin'), '*');
  assert.equal(url.searchParams.get('srlimit'), '3');
  assert.equal(url.searchParams.get('srsearch'), 'haswbstatement:P458=9241061');
  assert.match(url.search, /srsearch=haswbstatement%3AP458%3D9241061/);
});

test('a Wikidata search answer must uniquely identify a vessel', () => {
  assert.equal(
    readWikidataSearch({
      query: { search: [{ title: 'Q220419' }] },
    }),
    'Q220419',
  );
  assert.equal(readWikidataSearch({ query: { search: [] } }), null);
  assert.equal(
    readWikidataSearch({
      query: { search: [{ title: 'Q220419' }, { title: 'Q1' }] },
    }),
    null,
  );
  assert.equal(
    readWikidataSearch({ query: { search: [{ title: 'Property:P18' }] } }),
    null,
  );
  assert.equal(readWikidataSearch(null), null);
});

test("a Wikidata item's image and Commons category are read from its claims", () => {
  const url = new URL(wikidataEntityUrl('Q220419'));
  assert.equal(url.searchParams.get('action'), 'wbgetentities');
  assert.equal(url.searchParams.get('ids'), 'Q220419');
  assert.equal(url.searchParams.get('props'), 'claims');
  const claim = (value) => [{ mainsnak: { datavalue: { value } } }];
  const entity = (claims) => ({ entities: { Q220419: { claims } } });
  assert.deepEqual(
    readWikidataEntity(
      entity({
        P18: claim('Ever_Given (ship, 2018) 001.jpg'),
        P373: claim('Ever Given (ship, 2018)'),
        P458: claim('9811000'),
      }),
      'Q220419',
    ),
    {
      image: TITLE,
      category: 'Category:Ever Given (ship, 2018)',
      imos: ['9811000'],
    },
  );
  // An item's image may be a PNG or WebP its editors chose; never an SVG.
  assert.equal(
    readWikidataEntity(entity({ P18: claim('Plan.png') }), 'Q220419').image,
    'File:Plan.png',
  );
  assert.deepEqual(
    readWikidataEntity(entity({ P18: claim('Plan.svg') }), 'Q220419'),
    { image: null, category: null },
  );
  assert.deepEqual(readWikidataEntity(entity({}), 'Q1'), {
    image: null,
    category: null,
  });
});

test('a category lists its photos (JPEG files only) and subcategories sorted by title', () => {
  const url = new URL(categoryMembersUrl('Category:IMO 9811000'));
  assert.equal(
    url.origin + url.pathname,
    'https://commons.wikimedia.org/w/api.php',
  );
  assert.equal(url.searchParams.get('cmtitle'), 'Category:IMO 9811000');
  assert.equal(url.searchParams.get('origin'), '*');
  assert.deepEqual(
    readCategoryMembers({
      query: {
        categorymembers: [
          { ns: 6, title: 'File:b.jpg' },
          { ns: 6, title: 'File:plan.pdf' },
          { ns: 14, title: 'Category:Zeta (ship, 2018)' },
          { ns: 6, title: 'File:a.PNG' },
          { ns: 14, title: 'Category:Ever Given (ship, 2018)' },
          { ns: 6, title: 'File:c.webp' },
          { ns: 6, title: 'File:En_mary_titanic_ar.png' },
          { ns: 6, title: 'File:d.svg' },
          { ns: 6, title: 'File:A.JPEG' },
        ],
      },
    }),
    {
      files: ['File:A.JPEG', 'File:b.jpg'],
      subcategories: [
        'Category:Ever Given (ship, 2018)',
        'Category:Zeta (ship, 2018)',
      ],
    },
  );
});

test('image info asks for the 800 px thumbnail, the size and the licence metadata', () => {
  const url = new URL(imageInfoUrl([TITLE, 'File:b.jpg']));
  assert.equal(url.searchParams.get('titles'), `${TITLE}|File:b.jpg`);
  assert.equal(url.searchParams.get('iiprop'), 'url|size|extmetadata');
  assert.equal(url.searchParams.get('iiurlwidth'), '800');
  assert.equal(url.searchParams.get('origin'), '*');
  // Encoded with encodeURIComponent: a "+" or "&" in a title stays itself.
  assert.match(
    imageInfoUrl(['File:A+B & C.jpg']),
    /titles=File%3AA%2BB%20%26%20C\.jpg/,
  );
});

test('image info maps to the thumbnail, its size, author, licence and page', () => {
  assert.deepEqual(readImageInfo(pages([TITLE, INFO]), [TITLE]), PHOTO);
  // Without a thumbnail size, the original's is scaled to 800 px.
  const unsized = { ...INFO, thumbwidth: undefined, thumbheight: undefined };
  const photo = readImageInfo(pages([TITLE, unsized]), [TITLE]);
  assert.equal(photo.width, 800);
  assert.equal(photo.height, 533);
});

test("a thumbnail's query string is dropped: the image is the plain upload path", () => {
  const tracked = {
    ...INFO,
    thumburl: `${INFO.thumburl}?utm_source=commons.wikimedia.org&utm_campaign=x#top`,
  };
  assert.equal(
    readImageInfo(pages([TITLE, tracked]), [TITLE]).src,
    INFO.thumburl,
  );
  assert.equal(
    parseCommonsVesselPhoto({ ...PHOTO, src: tracked.thumburl }).src,
    INFO.thumburl,
  );
});

test('the first file that passes its checks is taken, in the order asked', () => {
  const unlicensed = {
    ...INFO,
    extmetadata: { Artist: INFO.extmetadata.Artist },
  };
  const answer = {
    query: {
      normalized: [{ from: 'File:Ever_Given.jpg', to: 'File:Ever Given.jpg' }],
      pages: [
        { title: 'File:Second.jpg', imageinfo: [INFO] },
        { title: 'File:Ever Given.jpg', imageinfo: [unlicensed] },
      ],
    },
  };
  assert.deepEqual(
    readImageInfo(answer, ['File:Ever_Given.jpg', 'File:Second.jpg']),
    PHOTO,
  );
  assert.deepEqual(readImageInfo(answer, ['File:Ever_Given.jpg']), {
    found: false,
  });
});

test("a thumbnail on Commons' thumbnail host is a photo, without its tracking query", () => {
  const thumb =
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/b/ba/Ever_Given_IMO_9811000.jpg/960px-Ever_Given_IMO_9811000.jpg';
  const photo = readImageInfo(
    pages([
      TITLE,
      {
        ...INFO,
        thumburl: `${thumb}?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail`,
      },
    ]),
    [TITLE],
  );
  assert.equal(photo.found, true);
  assert.equal(photo.src, thumb);
});

test('a file without a licence, off Commons hosts or marked non-free is no photo', () => {
  for (const info of [
    { ...INFO, extmetadata: {} },
    {
      ...INFO,
      thumburl: 'https://example.com/a.jpg',
      url: 'https://example.com/a.jpg',
    },
    { ...INFO, thumburl: 'http://upload.wikimedia.org/a.jpg' },
    { ...INFO, thumburl: 'https://upload.wikimedia.org.evil.com/a.jpg' },
    { ...INFO, thumburl: 'https://user@upload.wikimedia.org/a.jpg' },
    { ...INFO, thumburl: 'https://thumb.wikimedia.org.evil.com/a.jpg' },
    { ...INFO, descriptionurl: 'https://en.wikipedia.org/wiki/File:a.jpg' },
    {
      ...INFO,
      extmetadata: { ...INFO.extmetadata, NonFree: { value: 'true' } },
    },
  ])
    assert.deepEqual(readImageInfo(pages([TITLE, info]), [TITLE]), {
      found: false,
    });
  assert.deepEqual(readImageInfo(pages([TITLE, null]), [TITLE]), {
    found: false,
  });
  assert.deepEqual(readImageInfo(null, [TITLE]), { found: false });
});

test('an already-read photo passes through its checks again', () => {
  assert.deepEqual(parseCommonsVesselPhoto(PHOTO), PHOTO);
  for (const overrides of [
    { licence: '' },
    { photographer: '' },
    { src: 'https://example.com/a.jpg' },
    { link: 'https://example.com/' },
    { found: false },
  ])
    assert.deepEqual(parseCommonsVesselPhoto({ ...PHOTO, ...overrides }), {
      found: false,
    });
  assert.deepEqual(parseCommonsVesselPhoto(null), { found: false });
});

test('attribution licences require a photographer, while public-domain photos can omit one', () => {
  const info = (licence) => ({
    ...INFO,
    extmetadata: { LicenseShortName: { value: licence } },
  });
  assert.deepEqual(readImageInfo(pages([TITLE, info('CC BY 4.0')]), [TITLE]), {
    found: false,
  });
  const publicDomain = readImageInfo(pages([TITLE, info('Public domain')]), [
    TITLE,
  ]);
  assert.equal(publicDomain.found, true);
  assert.equal(publicDomain.photographer, '');
  assert.deepEqual(parseCommonsVesselPhoto(publicDomain), publicDomain);
  // A licence whose file asks no credit needs no author; one that asks it does.
  const credit = (required) => ({
    ...INFO,
    extmetadata: {
      LicenseShortName: { value: 'Copyrighted free use' },
      AttributionRequired: { value: required },
    },
  });
  const free = readImageInfo(pages([TITLE, credit('false')]), [TITLE]);
  assert.equal(free.found, true);
  assert.equal(free.photographer, '');
  assert.deepEqual(parseCommonsVesselPhoto(free), free);
  assert.deepEqual(readImageInfo(pages([TITLE, credit('true')]), [TITLE]), {
    found: false,
  });
  const designatedCredit = {
    ...INFO,
    extmetadata: {
      ...INFO.extmetadata,
      Attribution: { value: '<b>Designated credit</b>' },
    },
  };
  assert.equal(
    readImageInfo(pages([TITLE, designatedCredit]), [TITLE]).photographer,
    'Designated credit',
  );
});

test('an author given as HTML is read as plain text', () => {
  assert.equal(
    plainText('<span>Jane&nbsp;Doe</span>\n<i>(talk)</i> &#x263A;'),
    'Jane Doe (talk) ☺',
  );
  assert.equal(plainText(undefined), '');
});
