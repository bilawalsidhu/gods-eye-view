import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchKartverketWreckRows,
  gmlFromZip,
  parseKartverketGml,
} from './kartverketWrecks.js';
import { parseRiksantikvarenGml } from './riksantikvarenWrecks.js';
import { zipOf } from './shipwrecks.fixture.mjs';

const WRECK = (body) =>
  `<gml:featureMember><app:Vrak gml:id="v">${body}</app:Vrak></gml:featureMember>`;

test('Kartverket wrecks: points, area centres and names; obstructions skipped', () => {
  const rows = parseKartverketGml(
    WRECK(
      '<app:lokalId>a</app:lokalId><gml:Point><gml:pos>70.5 25.25</gml:pos></gml:Point>' +
        '<app:vraktype>ikkeFarligVrak</app:vraktype><app:dybde>30</app:dybde>' +
        '<app:objektnavnEngelsk>Cargo vessel &quot;Maria&quot;</app:objektnavnEngelsk>',
    ) +
      WRECK(
        '<app:lokalId>b</app:lokalId><gml:posList>60 5 60.2 5 60.2 5.4 60 5</gml:posList>' +
          '<app:vraktype>vrakMedBareSynligMast</app:vraktype><app:dybde>-2.2</app:dybde>',
      ) +
      '<gml:featureMember><app:HefteUrenBunn gml:id="h"><gml:pos>61 5</gml:pos>' +
      '</app:HefteUrenBunn></gml:featureMember>',
  );
  assert.deepEqual(rows, [
    {
      id: 'a',
      lat: 70.5,
      lon: 25.25,
      type: 'ikkeFarligVrak',
      nameNo: null,
      nameEn: 'Cargo vessel "Maria"',
      depth: 30,
    },
    {
      id: 'b',
      lat: 60.1,
      lon: 5.2,
      type: 'vrakMedBareSynligMast',
      nameNo: null,
      nameEn: null,
      depth: -2.2,
    },
  ]);
});

test('the GML is read from the zip', () => {
  assert.equal(gmlFromZip(zipOf('x.gml', '<a>æøå</a>')), '<a>æøå</a>');
  assert.throws(() => gmlFromZip(new Uint8Array(40)), /invalid_zip/);
});

test('Kartverket download follows redirects only on Geonorge', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/api/order'))
      return Response.json({
        files: [{ downloadUrl: 'https://nedlasting.geonorge.no/api/x' }],
      });
    return new Response(null, {
      status: 302,
      headers: { location: 'https://example.com/file.zip' },
    });
  };
  await assert.rejects(
    fetchKartverketWreckRows({ fetchImpl, userAgent: 'test' }),
    /upstream_unavailable/,
  );
  const foreign = async () =>
    Response.json({ files: [{ downloadUrl: 'https://example.com/x.zip' }] });
  await assert.rejects(
    fetchKartverketWreckRows({ fetchImpl: foreign, userAgent: 'test' }),
    /invalid_kartverket_order/,
  );
});

test('Riksantikvaren sites: ship finds only, centre of the outline, no free text', () => {
  const site = (art, extra = '') =>
    `<wfs:member><app:Lokalitet gml:id="l"><app:informasjon>Funnet av Ola Nordmann</app:informasjon>` +
    `<gml:posList>59 10 59.2 10 59.2 10.4 59 10</gml:posList>` +
    `<app:navn>Sørenga 7</app:navn><app:kulturminneId>1-1</app:kulturminneId>` +
    `<app:lokalitetsart>${art}</app:lokalitetsart><app:vernetype>AUT</app:vernetype>${extra}` +
    `</app:Lokalitet></wfs:member>`;
  const rows = parseRiksantikvarenGml(
    site(
      '20168',
      '<app:linkKulturminnesøk>https://kulturminnesok.no/ra/lokalitet/1</app:linkKulturminnesøk>',
    ) + site('20101'),
  );
  assert.deepEqual(rows, [
    {
      id: '1-1',
      lat: 59.1,
      lon: 10.2,
      name: 'Sørenga 7',
      protection: 'AUT',
      url: 'https://kulturminnesok.no/ra/lokalitet/1',
    },
  ]);
});
