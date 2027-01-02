import { creditFromMarkup } from '../render/creditMarkup.js';
import { findCredits } from '../render/rendererOf.js';

/**
 * Per-layer data attribution registered through the renderer's credits port.
 *
 * Legal requirement (see DATA_SOURCES.md): every third-party data layer this app can
 * display carries its own license and required attribution — ODbL (OSM
 * datacenters/dams, adsb.lol, Overpass roads), CC BY-NC-SA (TeleGeography
 * cables), NASA FIRMS, CelesTrak, USGS, City of Austin, Fintraffic (CC BY 4.0),
 * The MIT code license does NOT cover this data.
 *
 * Registered once at init in the "Data attribution" list, not on the map line.
 * That list is the app's attribution surface and DATA_SOURCES.md its index:
 * copy strings verbatim, and add a new source to both.
 */

export const OSM_CREDIT = {
  key: 'openstreetmap',
  html: 'Map and place data <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> (<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">ODbL</a>)',
};
export const OPENMAPTILES_CREDIT = {
  key: 'openfreemap',
  html: 'Vector tiles: <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://openmaptiles.org" target="_blank" rel="noopener">OpenMapTiles</a>',
};

/** Conditional Salish Sea coverage; registered when its sightings first render. */
export const ACARTIA_CREDIT = Object.freeze({
  key: 'acartia',
  html:
    'Wildlife sightings: <a href="https://acartia.io" target="_blank" rel="noopener">Acartia</a> (CC BY 4.0; each provider credited per sighting) · ' +
    '<a href="https://www.bewhalewise.org" target="_blank" rel="noopener">Be Whale Wise</a>',
});

/** NYC DOT asks every application that uses its data to carry this
 * disclaimer verbatim (nyc.gov/html/dot/html/about/datafeeds.shtml). */
export const NYC_DOT_DISCLAIMER =
  'This application may contain and/or utilize information which was originally compiled by the New York City Department of Transportation (NYC DOT) for governmental purposes; the information may subsequently been modified by entity/entities other than NYC DOT. ' +
  'NYC DOT and the City of New York make no representation as to the accuracy or usefulness of the information provided by this application or the information&#39;s suitability for any purpose and disclaim any liability for omissions or errors that may be contained therein. ' +
  'The public is advised to observe posted signage for compliance with applicable laws and regulations.';

/**
 * Attribution entries. `html` is the credit markup; keep it minimal and
 * link out where DATA_SOURCES.md provides a canonical URL. Order roughly
 * follows DATA_SOURCES.md (live sources, then bundled snapshots).
 * @type {{ key: string, html: string }[]}
 */
export const DATA_CREDITS = [
  // ── Live sources ────────────────────────────────────────────────
  {
    key: 'opensky',
    html:
      'Flights: OpenSky Network — Schäfer et al., ' +
      '“Bringing Up OpenSky”, IPSN 2014 · ' +
      '<a href="https://opensky-network.org" target="_blank" rel="noopener">opensky-network.org</a> ' +
      '(non-commercial)',
  },
  {
    key: 'adsblol',
    html:
      'Military flights, aircraft traces, bounded regional flight fallback &amp; GNSS navigation integrity: ' +
      '<a href="https://adsb.lol" target="_blank" rel="noopener">adsb.lol</a> ' +
      '(ODbL 1.0)',
  },
  {
    key: 'adsbdb',
    html:
      'Aircraft type, registration &amp; flight routes: ' +
      '<a href="https://www.adsbdb.com" target="_blank" rel="noopener">adsbdb</a> ' +
      '· aircraft data from PlaneBase · ICAO-to-N-number conversion by ' +
      'Guillaume Michel · route data is the work of ' +
      'David Taylor, Edinburgh, and Jim Mason, Glasgow, and may not be ' +
      'copied, published, or incorporated into other databases without the ' +
      'explicit permission of David J Taylor, Edinburgh',
  },
  {
    key: 'planespotters',
    html:
      'Aircraft photos: ' +
      '<a href="https://www.planespotters.net" target="_blank" rel="noopener">Planespotters.net</a> ' +
      '· each photo is © its photographer, credited beside it',
  },
  {
    key: 'wikimedia-commons',
    html:
      'Vessel photos: ' +
      '<a href="https://commons.wikimedia.org" target="_blank" rel="noopener">Wikimedia Commons</a>, ' +
      'found through <a href="https://www.wikidata.org" target="_blank" rel="noopener">Wikidata</a> ' +
      "· each photo keeps its author's free licence, credited beside it",
  },
  {
    key: 'digitraffic-ais',
    html:
      'Live vessels (Finland and the Baltic): source Fintraffic / ' +
      '<a href="https://www.digitraffic.fi/en/marine-traffic/" target="_blank" rel="noopener">digitraffic.fi</a>, ' +
      'license <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>',
  },
  {
    key: 'openwaters-ais',
    html:
      'Live vessels (AIS): ' +
      '<a href="https://openwaters.io/ais/" target="_blank" rel="noopener">Open Waters AIS</a>. ' +
      'Contains information from the Open Waters AIS volunteer database, available under the ' +
      '<a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener">ODbL 1.0</a>; ' +
      'data delivered by <a href="https://www.barentswatch.no/en/articles/api-terms-and-conditions/" target="_blank" rel="noopener">BarentsWatch</a>; ' +
      'data under the <a href="https://data.norge.no/nlod/en/2.0" target="_blank" rel="noopener">Norwegian Licence for Open Government Data (NLOD) 2.0</a> ' +
      'distributed by the <a href="https://www.kystverket.no/sjotransport-og-havn/ais/tilgang-pa-ais-data/" target="_blank" rel="noopener">Norwegian Coastal Administration</a>; ' +
      'source Fintraffic / <a href="https://www.digitraffic.fi/en/marine-traffic/" target="_blank" rel="noopener">digitraffic.fi</a>, license CC BY 4.0',
  },
  {
    key: 'celestrak',
    html:
      'Satellites (TLEs and SATCAT): CelesTrak ' +
      '(<a href="https://celestrak.org" target="_blank" rel="noopener">celestrak.org</a>), ' +
      'Dr. T.S. Kelso',
  },
  {
    key: 'amateur-optical-tracking',
    html:
      'Classified satellites: Amateur Optical Tracking (SeeSat-L), ' +
      "Mike McCants' element sets from SeeSat-L observations " +
      '(<a href="https://www.mmccants.org/" target="_blank" rel="noopener">mmccants.org</a>)',
  },
  {
    key: 'nasa-iss-model',
    html:
      'ISS model: ' +
      '<a href="https://science.nasa.gov/3d-resources/international-space-station-iss-d-igoal/" target="_blank" rel="noopener">NASA 3D Resources</a> (JSC IGOAL)',
  },
  {
    key: 'tiangong-model',
    html:
      "Tiangong model: made for God's Eye View; dimensions from " +
      '<a href="https://doi.org/10.34133/space.0035" target="_blank" rel="noopener">Wang, Zhang &amp; Wang 2023</a> ' +
      '(CC BY 4.0) and eoPortal',
  },
  {
    key: 'nasa-iss-telemetry',
    html: 'ISS joint telemetry (where switched on): NASA ISSLive, via Lightstreamer',
  },
  {
    key: 'nasa-iss-live',
    html:
      'ISS live video (LIVE section): NASA, via YouTube ' +
      '(<a href="https://www.youtube.com/watch?v=ROboUHfPUrU" target="_blank" rel="noopener">exterior cameras</a>, ' +
      '<a href="https://www.youtube.com/watch?v=M3HKLzjvKPc" target="_blank" rel="noopener">live video and audio</a>)',
  },
  {
    key: 'ucs-satellite-database',
    html:
      'Satellite operators and purposes: ' +
      '<a href="https://www.ucsusa.org/satellite_database" target="_blank" rel="noopener">UCS Satellite Database</a> ' +
      '(UCS-Satellite-Database 5-1-2023), Union of Concerned Scientists',
  },
  {
    key: 'imaging-sensors',
    html:
      'Imaging sensor swaths: operator and agency specifications, ' +
      'cited per platform',
  },
  {
    key: 'launch-library-2',
    html:
      'Space mission launch, payload &amp; recovery metadata: ' +
      '<a href="https://ll.thespacedevs.com/docs/" target="_blank" rel="noopener">Launch Library 2 — The Space Devs</a> ' +
      '(API documentation and rate limits)',
  },
  {
    key: 'usgs',
    html: 'Earthquakes: Data courtesy of the U.S. Geological Survey',
  },
  {
    key: 'openseamap',
    html:
      'Sea marks overlay: ' +
      '<a href="https://www.openseamap.org" target="_blank" rel="noopener">© OpenSeaMap contributors</a> (CC BY-SA 2.0) · ' +
      'Data © OpenStreetMap contributors (ODbL)',
  },
  {
    key: 'opensnowmap',
    html:
      'Ski pistes overlay: ' +
      '<a href="https://www.opensnowmap.org" target="_blank" rel="noopener">© www.opensnowmap.org</a> (CC BY-SA) · ' +
      'Data © OpenStreetMap contributors (ODbL)',
  },
  {
    key: 'nasa-gibs',
    html:
      'Recent imagery: We acknowledge the use of imagery provided by services from ' +
      "NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science " +
      'Data and Information System (ESDIS). ' +
      '<a href="https://gibs.earthdata.nasa.gov" target="_blank" rel="noopener">gibs.earthdata.nasa.gov</a> · ' +
      // Each day's own data credit follows its link: the attribution list
      // keeps the text after a link with that link.
      '<a href="https://lpdaac.usgs.gov/products/hlss30v002/" target="_blank" rel="noopener">HLS Sentinel-2</a>' +
      ' days: Contains modified Copernicus Sentinel data · ' +
      '<a href="https://lpdaac.usgs.gov/products/hlsl30v002/" target="_blank" rel="noopener">HLS Landsat</a>' +
      ' days: Landsat image courtesy of the U.S. Geological Survey · ' +
      '<a href="https://www.earthdata.nasa.gov/data/projects/lance" target="_blank" rel="noopener">VIIRS</a>' +
      " days: We acknowledge the use of data and/or imagery from NASA's Land, Atmosphere Near real-time " +
      "Capability for Earth observations (LANCE), part of NASA's Earth Science Data and Information System (ESDIS).",
  },
  {
    key: 'copernicus-sentinel',
    html:
      'Recent imagery 10 m: Contains modified Copernicus Sentinel data · Earth Search by Element 84 · ' +
      '<a href="https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice" target="_blank" rel="noopener">Sentinel data legal notice</a> · ' +
      '<a href="https://registry.opendata.aws/sentinel-2-l2a-cogs/" target="_blank" rel="noopener">Sentinel-2 L2A COGs</a>',
  },
  {
    key: 'wfigs',
    html:
      'Wildfire perimeters: ' +
      '<a href="https://data-nifc.opendata.arcgis.com/" target="_blank" rel="noopener">National Interagency Fire Center (WFIGS)</a>' +
      ' · Incident information: ' +
      '<a href="https://inciweb.wildfire.gov/" target="_blank" rel="noopener">InciWeb</a>',
  },
  {
    key: 'faa-sua',
    html:
      'Prohibited & restricted airspace: ' +
      '<a href="https://adds-faa.opendata.arcgis.com/" target="_blank" rel="noopener">FAA Special Use Airspace</a>' +
      ' (prohibited and restricted zones; informational only)',
  },
  {
    key: 'faa-tfr',
    html:
      'Temporary flight restrictions (US): ' +
      '<a href="https://tfr.faa.gov/" target="_blank" rel="noopener">FAA</a>' +
      ' (may be incomplete; informational only)',
  },
  {
    key: 'inaturalist',
    html: 'Wildlife sightings: <a href="https://www.inaturalist.org" target="_blank" rel="noopener">iNaturalist</a> contributors (licences per record; photos credited on each card)',
  },
  OSM_CREDIT,
  OPENMAPTILES_CREDIT,
  {
    key: 'openaq',
    html: 'Air-quality observations: <a href="https://openaq.org/" target="_blank" rel="noopener">OpenAQ</a> and originating networks. The originating network and its licence are named in each station’s details.',
  },
  {
    key: 'eea-aqi-bands',
    html:
      'Air quality. Pollutant bands: ' +
      '<a href="https://airindex.eea.europa.eu/AQI/" target="_blank" rel="noopener">European Air Quality Index (EEA)</a> · CC BY 4.0 · colours adapted by GEV · ' +
      'Carbon monoxide: WHO air quality guidelines',
  },
  {
    key: 'us-aqi',
    html: "US AQI: computed by GEV from station readings with the US EPA's breakpoints and colours; not an official reading.",
  },
  {
    key: 'overture-military-names',
    html: 'Military area names: <a href="https://overturemaps.org" target="_blank" rel="noopener">Overture Maps Foundation</a> (ODbL)',
  },
  {
    key: 'photon-geocoder',
    html: 'Keyless place search: <a href="https://photon.komoot.io" target="_blank" rel="noopener">Photon</a> (komoot)',
  },
  {
    key: 'open-meteo',
    html:
      'Context and Cockpit current conditions: ' +
      '<a href="https://open-meteo.com/en/licence" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a> ' +
      '(CC BY 4.0)',
  },
  {
    key: 'smn-observations',
    html:
      'Nearby ground observations: <a href="https://www.smn.gob.ar/descarga-de-datos" target="_blank" rel="noopener">Servicio Meteorológico Nacional (Argentina)</a>. ' +
      '<a href="https://monitoreo.datos.gob.ar/catalog/smn/data.json" target="_blank" rel="noopener">SMN catalog</a> declares ODbL 1.0; ' +
      '<a href="http://www3.smn.gob.ar/dpd/PAD_legales.pdf" target="_blank" rel="noopener">source terms</a>.',
  },
  {
    key: 'dmh-paraguay',
    html: 'Paraguay station observations: <a href="https://www.meteorologia.gov.py/emas/" target="_blank" rel="noopener">Dirección de Meteorología e Hidrología / DINAC</a>',
  },
  {
    key: 'google-news-rss',
    html:
      'Cockpit regional headlines: ' +
      '<a href="https://policies.google.com/terms" target="_blank" rel="noopener">Google News RSS</a> ' +
      '(location-matched article links; publisher terms apply)',
  },
  {
    key: 'gdelt',
    html:
      'Cockpit regional headlines: ' +
      '<a href="https://www.gdeltproject.org/about.html" target="_blank" rel="noopener">GDELT Project</a> ' +
      '(location-matched article links; publisher terms apply)',
  },
  {
    key: 'austin-cctv',
    html:
      'CCTV cameras &amp; frames: City of Austin, TX — ' +
      '<a href="https://data.austintexas.gov" target="_blank" rel="noopener">data.austintexas.gov</a>',
  },
  {
    key: 'txdot-cctv',
    html:
      'CCTV cameras &amp; frames (Texas): ' +
      '<a href="https://its.txdot.gov/" target="_blank" rel="noopener">Texas Department of Transportation</a> (courtesy)',
  },
  {
    key: 'deldot-cctv',
    html: 'CCTV live video (Delaware): <a href="https://deldot.gov/map/" target="_blank" rel="noopener">DelDOT — Delaware Department of Transportation</a>',
  },
  {
    key: 'caltrans-cctv',
    html:
      'CCTV cameras &amp; frames (California): Caltrans — ' +
      '<a href="https://cwwp2.dot.ca.gov/" target="_blank" rel="noopener">cwwp2.dot.ca.gov</a>',
  },
  {
    key: 'tfl-cctv',
    html:
      'CCTV cameras &amp; frames (London): ' +
      '<a href="https://tfl.gov.uk/info-for/open-data-users/" target="_blank" rel="noopener">Powered by TfL Open Data</a>. ' +
      'Contains OS data © Crown copyright and database rights.',
  },
  {
    key: 'ontario-511-cctv',
    html:
      'CCTV cameras &amp; frames (Ontario): ' +
      '<a href="https://511on.ca/" target="_blank" rel="noopener">Ontario 511</a>. ' +
      'Contains information licensed under the <a href="https://www.ontario.ca/page/open-government-licence-ontario" target="_blank" rel="noopener">Open Government Licence – Ontario</a>. ' +
      'Provided as is, without warranty; actual road conditions may differ.',
  },
  {
    key: 'fintraffic-cctv',
    html:
      'CCTV cameras &amp; frames (Finland): Fintraffic / ' +
      '<a href="https://www.digitraffic.fi/en/" target="_blank" rel="noopener">digitraffic.fi</a>, ' +
      'license CC BY 4.0',
  },
  {
    key: 'lithuania-cctv',
    html:
      // Opt-in: the camera endpoints are the eismoinfo.lt website backend, not
      // among the services Via Lietuva's open-data statement lists (its
      // conditions: attribution, reuse on the same terms).
      'Road-camera stills (Lithuania, when enabled): ' +
      '<a href="https://eismoinfo.lt/" target="_blank" rel="noopener">Via Lietuva / Eismoinfo</a>; periodically updated images',
  },
  {
    key: 'taiwan-cctv',
    html:
      'Freeway camera stills (Taiwan): ' +
      '<a href="https://www.freeway.gov.tw/" target="_blank" rel="noopener">Freeway Bureau, MOTC</a>, ' +
      'CCTV static data (MOTC 2.0), released under the ' +
      '<a href="https://data.gov.tw/license" target="_blank" rel="noopener">Open Government Data License, Taiwan (Version 1.0)</a>',
  },
  {
    key: 'spain-cctv',
    html:
      'Traffic camera stills (Spain): ' +
      '<a href="https://www.dgt.es/" target="_blank" rel="noopener">Dirección General de Tráfico (DGT)</a>, ' +
      'Creative Commons Attribution (CC BY)',
  },
  {
    key: 'ottawa-cctv',
    html:
      'Traffic cameras (Ottawa, with an access certificate): ' +
      '<a href="https://traffic.ottawa.ca/en/traffic-map-data-lists-and-resources/about-the-data" target="_blank" rel="noopener">City of Ottawa Traffic Camera Images API</a>',
  },
  {
    key: 'quebec-cctv',
    html:
      'Camera locations (Québec): Ministère des Transports et de la Mobilité durable via ' +
      '<a href="https://www.donneesquebec.ca/" target="_blank" rel="noopener">Données Québec</a> ' +
      '(<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>); ' +
      'Montréal camera locations © OpenStreetMap contributors (ODbL). ' +
      'Video (when enabled) and linked webcam pages stay with ' +
      '<a href="https://www.quebec511.info/" target="_blank" rel="noopener">Québec 511</a> and each operator, under their own terms',
  },
  {
    key: 'tripcheck-cctv',
    html:
      'Road camera stills (Oregon): camera courtesy of ODOT, via ' +
      '<a href="https://www.tripcheck.com/" target="_blank" rel="noopener">TripCheck</a>; ' +
      'partner cameras (counties, cities, Caltrans, WSDOT) are named in the camera label',
  },
  {
    key: 'mlit-river-cctv',
    html:
      'River camera stills (Japan): 出典：国土交通省 ' +
      '<a href="https://www.river.go.jp/" target="_blank" rel="noopener">川の防災情報</a> ' +
      '(Ministry of Land, Infrastructure, Transport and Tourism; ' +
      '<a href="https://www.river.go.jp/kawabou/kwb_apend/html/caution.html" target="_blank" rel="noopener">terms</a>), ' +
      'fetched on view, at most every ten minutes per camera',
  },
  {
    key: 'calgary-cctv',
    html:
      'Traffic cameras (Calgary): contains information licensed under the ' +
      '<a href="https://data.calgary.ca/stories/s/Open-Calgary-Terms-of-Use/u45n-7awa" target="_blank" rel="noopener">Open Government Licence – City of Calgary</a>',
  },
  {
    key: 'singapore-cctv',
    html:
      // The Singapore Open Data Licence asks for a notice with the date of
      // access and a link to the licence. Frames are read live, so the date
      // is the day this app loaded.
      'Traffic cameras (Singapore): Land Transport Authority. ' +
      `Contains information from Traffic Images accessed on ${new Date().toISOString().slice(0, 10)} from ` +
      '<a href="https://data.gov.sg/" target="_blank" rel="noopener">data.gov.sg</a> ' +
      'which is made available under the terms of the ' +
      '<a href="https://data.gov.sg/open-data-licence" target="_blank" rel="noopener">Singapore Open Data Licence version 1.0</a>',
  },
  {
    key: 'florida-cctv',
    html:
      'Traffic cameras (Florida): FL511, Florida Department of Transportation. ' +
      'Individual, personal use only under the ' +
      '<a href="https://fl511.com/privacy#disclaimer" target="_blank" rel="noopener">FL511 terms</a>; ' +
      "any other use needs FDOT's express written consent",
  },
  {
    key: 'catalonia-cctv',
    html:
      'CCTV cameras &amp; frames (Catalonia): ' +
      '<a href="https://transit.gencat.cat/" target="_blank" rel="noopener">Servei Català de Trànsit</a> ' +
      '(Llicència oberta d’ús d’informació - Catalunya); some cameras are supplied by partners ' +
      '(Ajuntament de Barcelona, Ajuntament de Terrassa), each named in the CCTV panel',
  },
  {
    key: 'iceland-cctv',
    html:
      'CCTV cameras &amp; frames (Iceland): road camera images, fetched live, from the ' +
      '<a href="https://www.vegagerdin.is/" target="_blank" rel="noopener">Icelandic Road and Coastal Administration (Vegagerðin)</a> — ' +
      '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a> ' +
      '(<a href="https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/terms-and-conditions" target="_blank" rel="noopener">terms</a>); ' +
      'no endorsement by IRCA is implied',
  },
  {
    key: 'luxembourg-cctv',
    html:
      'CCTV cameras &amp; frames (Luxembourg): motorway camera images, fetched live, from ' +
      '<a href="https://www.cita.lu/" target="_blank" rel="noopener">CITA, Administration des ponts et chaussées</a> — ' +
      'open data on <a href="https://data.public.lu/en/datasets/cita-cameras-autoroute/" target="_blank" rel="noopener">data.public.lu</a> ' +
      '(<a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener">CC0</a>)',
  },
  {
    key: 'kingcounty-cctv',
    html:
      'CCTV cameras &amp; frames (King County, WA): King County Road Services — ' +
      '<a href="https://kingcounty.gov/en/dept/local-services/roads" target="_blank" rel="noopener">kingcounty.gov</a>, ' +
      'per the ' +
      '<a href="https://kingcounty.gov/en/dept/kcit/data-information-services/gis-center/about/terms-conditions-copyrights" target="_blank" rel="noopener">KCGIS Center terms</a>. ' +
      'Partner-city cameras hosted on the county image handler (e.g. Newcastle) name their owner in the CCTV panel.',
  },
  {
    key: 'houston-cctv',
    html:
      'CCTV cameras &amp; frames (Houston, when enabled): ' +
      '<a href="https://traffic.houstontranstar.org/cctv/transtar/" target="_blank" rel="noopener">Houston TranStar</a>. ' +
      "Copying, distributing or framing its images needs TxDOT's written permission under the " +
      '<a href="https://traffic.houstontranstar.org/disclaimer.aspx" target="_blank" rel="noopener">TranStar Content Usage terms</a>',
  },
  {
    key: 'hk-cctv',
    html:
      'Traffic snapshot cameras (Hong Kong): ' +
      '<a href="https://data.gov.hk/en-data/dataset/hk-td-tis_2-traffic-snapshot-images" target="_blank" rel="noopener">Transport Department / DATA.GOV.HK</a> ' +
      '(<a href="https://data.gov.hk/en/terms-and-conditions" target="_blank" rel="noopener">Terms of Use</a> — attribution required)',
  },
  {
    key: 'webcamromania-cctv',
    html:
      'Giroc camera (when configured): ' +
      '<a href="https://webcamromania.ro/webcam-orase/webcam-giroc/" target="_blank" rel="noopener">Webcam Romania</a>. ' +
      'Video rights remain with the camera operator; ' +
      '<a href="https://webcamromania.ro/termeni-si-conditii/" target="_blank" rel="noopener">provider terms</a> apply.',
  },
  {
    key: 'vegvesen-cctv',
    html:
      'Road cameras (Norway): contains data under the ' +
      '<a href="https://data.norge.no/nlod/en/2.0" target="_blank" rel="noopener">Norwegian licence for Open Government data (NLOD)</a> ' +
      'distributed by Statens vegvesen · camera ground heights © ' +
      '<a href="https://kartverket.no/en/api-and-data/terrengdata" target="_blank" rel="noopener">Kartverket</a> ' +
      '(<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>); ' +
      'modified: heights over water set to 0 m and rounded to 0.1 m',
  },
  {
    key: 'auckland-cctv',
    html:
      'CCTV cameras &amp; frames (Auckland, when enabled): ' +
      '<a href="https://nzta.govt.nz/about-us/our-data-and-official-information/use-our-data/terms-of-use" target="_blank" rel="noopener">Waka Kotahi NZ Transport Agency — Traffic and Travel API</a>. ' +
      'Projection requires operator permission; retain source rights notices.',
  },
  {
    key: 'nyc-cctv',
    html:
      'CCTV cameras &amp; frames (New York City, when enabled): ' +
      '<a href="https://webcams.nyctmc.org/" target="_blank" rel="noopener">NYC DOT Traffic Management Center</a>. ' +
      NYC_DOT_DISCLAIMER,
  },
  {
    key: 'toronto-cctv',
    html:
      'Traffic cameras (Toronto): contains information licensed under the ' +
      '<a href="https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/" target="_blank" rel="noopener">Open Government Licence – Toronto</a>',
  },
  {
    key: 'mapillary',
    html: 'Street Level: imagery © <a href="https://www.mapillary.com" target="_blank" rel="noopener">Mapillary</a> contributors, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>',
  },
  {
    key: 'google-street-view',
    html: 'Street Level: Street View imagery © <a href="https://www.google.com/streetview/" target="_blank" rel="noopener">Google</a>',
  },
  {
    key: 'kartaview',
    html: 'Street Level: imagery © <a href="https://kartaview.org" target="_blank" rel="noopener">KartaView</a> contributors, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>',
  },
  {
    key: 'panoramax',
    html: 'Street Level: imagery © <a href="https://panoramax.fr" target="_blank" rel="noopener">Panoramax</a> contributors, licence per picture',
  },
  {
    key: 'a22-cctv',
    html:
      'Motorway webcams (A22 Brennero–Modena): images © ' +
      '<a href="https://www.autobrennero.it/" target="_blank" rel="noopener">Autostrada del Brennero S.p.A.</a>, ' +
      'camera list via the <a href="https://opendatahub.com/" target="_blank" rel="noopener">Open Data Hub</a> (NOI Techpark)',
  },
  {
    key: 'usgs-hivis-cctv',
    html:
      'Stream and river cameras (United States): images, fetched live, from the ' +
      '<a href="https://apps.usgs.gov/hivis/" target="_blank" rel="noopener">U.S. Geological Survey (HIVIS)</a>, public domain',
  },
  {
    key: 'gbfs',
    html:
      'Bikeshare availability: GBFS operator feeds ' +
      '(e.g. Austin BCycle; Bike Share Toronto, operated by the Toronto Parking Authority; Bike Itaú and Tembici Bogotá, operated by Tembici; BA Ecobici, Buenos Aires City Government, operated by Tembici; ' +
      'Bicing, Barcelona City Council (B:SM); AMBici, Àrea Metropolitana de Barcelona, operated by nextbike; ' +
      'BiciMAD, <a href="https://www.emtmadrid.es" target="_blank" rel="noopener">Powered by EMT de Madrid</a>; ' +
      'Bizi Zaragoza; BIKI, AUVASA (Valladolid); BiciCoruña; Dbizi (Donostia-San Sebastián); ' +
      'Bilbao Bizi, Bilbao City Council; BicinRivas, Rivas-Vaciamadrid City Council)',
  },
  {
    key: 'urbansharing-gbfs',
    html:
      'City bikes (Norway): contains data under the ' +
      '<a href="https://data.norge.no/nlod/en/2.0" target="_blank" rel="noopener">Norwegian licence for Open Government data (NLOD)</a> ' +
      'made available by Oslo Bysykkel, Bergen Bysykkel and Trondheim Bysykkel',
  },
  {
    key: 'entur-mobility-gbfs',
    html:
      'City bikes (Stavanger, Skien/Porsgrunn): contains data under the ' +
      '<a href="https://data.norge.no/nlod/en/2.0" target="_blank" rel="noopener">Norwegian licence for Open Government data (NLOD)</a> ' +
      'made available by Entur (Kolumbus Bysykkel, Farte Bysykkel)',
  },
  {
    key: 'jcdecaux-gbfs',
    html:
      'City bikes (Lillestrøm, Valencia, Seville): Bysykkel Lillestrøm, Valenbisi, Sevici, JCDecaux — ' +
      '<a href="https://developer.jcdecaux.com/files/Open-Licence-fr.pdf" target="_blank" rel="noopener">Licence Ouverte</a>',
  },
  {
    key: 'valhalla-routing',
    // The service asks for its attribution to carry a "fix the map" link, so
    // a reader who spots a wrong turn can go and correct the data it came from.
    html:
      'Routing (voice routes and Directions): Valhalla on the FOSSGIS server — ' +
      '<a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">routing.openstreetmap.de</a> · ' +
      '<a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">fix the map</a>',
  },
  {
    key: 'gtfs-rt',
    html: 'Transit vehicles: operator GTFS-Realtime feeds (each operator is credited below when its vehicles are shown)',
  },
  {
    key: 'rail-gtfs-rt',
    html: 'Trains: operator realtime feeds (each operator is credited below when its trains are shown)',
  },
  {
    key: 'radio-browser',
    html:
      'Internet-radio station directory: ' +
      '<a href="https://www.radio-browser.info/" target="_blank" rel="noopener">Radio Browser</a> ' +
      '(public domain; audio delivered directly by each broadcaster)',
  },
  {
    key: 'reearth-terrain',
    html:
      'Terrain (keyless globe stacks): ' +
      '<a href="https://terrain.reearth.land" target="_blank" rel="noopener">Re:Earth Terrain</a> / ' +
      'Mapterhorn (CC BY 4.0) / EGM2008 (NGA)',
  },
  {
    key: 'weather-noaa',
    html: 'Observed weather: <a href="https://nowcoast.noaa.gov/" target="_blank" rel="noopener">NOAA nowCOAST</a> · NWS/OAR MRMS radar; NESDIS GOES and global satellite partners. <a href="https://oceanservice.noaa.gov/disclaimer.html" target="_blank" rel="noopener">Source disclaimer</a>.',
  },
  {
    key: 'weather-cyclones',
    html: 'Cyclone advisories: <a href="https://www.nhc.noaa.gov/" target="_blank" rel="noopener">NOAA/NWS NHC / CPHC</a> · Atlantic and eastern/central North Pacific; <a href="https://www.metoc.navy.mil/jtwc/jtwc.html" target="_blank" rel="noopener">Joint Typhoon Warning Center</a> · western North Pacific, North Indian Ocean, Southern Hemisphere. The NHC cone is forecast center uncertainty, not storm size.',
  },
  {
    key: 'weather-lightning',
    html: 'Lightning density: NOAA/NWS nowCOAST · derived from Vaisala NLDN/GLD360. <a href="https://ocean.weather.gov/lightning/lightning_pdd.php" target="_blank" rel="noopener">Public derived density product</a>, not raw detections.',
  },
  {
    key: 'wind-gfs',
    html:
      'Wind: resampled NOAA Global Forecast System (GFS) 10 m wind via ' +
      '<a href="https://registry.opendata.aws/noaa-gfs-bdp-pds/" target="_blank" rel="noopener">NOAA Open Data on AWS</a> ' +
      '(U.S. public domain; forecast, not observations)',
  },
  {
    key: 'ecmwf-ifs',
    html:
      'This service is based on data and products of the European Centre for Medium-Range Weather Forecasts (ECMWF). ' +
      '<a href="https://www.ecmwf.int/en/forecasts/datasets/open-data" target="_blank" rel="noopener">ECMWF Open Data</a> · ' +
      '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>. ' +
      'Modified: resampled 10 m IFS forecast vectors and animated display. ' +
      'ECMWF does not accept any liability whatsoever for any error or omission in the data, their availability, or for any loss or damage arising from their use.',
  },
  // ── Bundled snapshots ───────────────────────────────────────────
  {
    key: 'sky-background',
    html:
      'Stars: <a href="https://cdsarc.cds.unistra.fr/viz-bin/cat/V/50" target="_blank" rel="noopener">Yale Bright Star Catalogue</a> ' +
      '(Hoffleit &amp; Warren, via CDS). Milky Way: <a href="https://www.eso.org/public/images/eso0932a/" target="_blank" rel="noopener">ESO/S. Brunier</a> ' +
      '(<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>; stars removed, blurred and reprojected)',
  },
  {
    key: 'dams',
    html: 'Dams: Open Infrastructure Map',
  },
  {
    key: 'firms',
    html:
      'Active fires: NASA FIRMS — we acknowledge the use of data and/or imagery ' +
      'from NASA’s Fire Information for Resource Management System ' +
      '(<a href="https://earthdata.nasa.gov/firms" target="_blank" rel="noopener">earthdata.nasa.gov/firms</a>), ' +
      'part of NASA’s Earth Observing System Data and Information System (EOSDIS)',
  },
  {
    key: 's2-ghostmaps',
    html:
      'S2 GhostMaps intel products: S2 Underground © by S2A1, ' +
      '<a href="https://github.com/s2underground/GhostMaps" target="_blank" rel="noopener">github.com/s2underground/GhostMaps</a>, ' +
      'licensed under <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener">CC BY-NC-SA 4.0</a>. ' +
      'Shown as published; reports are S2 assessments, not verified fact.',
  },
  {
    key: 'news',
    html:
      'News: every report is credited to its own publisher and links to the original article; ' +
      'pictures are the publishers’ own, shown from their sites with the publisher named. ' +
      'Places, categories, severity and English headlines are derived automatically, by ' +
      'bundled rules, the news provider or the configured news server, and can be wrong.',
  },
  {
    // GDELT's terms ask for a citation and a link.
    key: 'gdelt-news',
    html:
      'News, Conflicts without a news server: events and page titles from the ' +
      '<a href="https://www.gdeltproject.org/" target="_blank" rel="noopener">GDELT Project</a> ' +
      '(GDELT 2.0 events and GKG; places and categories are machine-coded)',
  },
  {
    // World News API's free plan asks for a visible "World News API" link to
    // its site; always listed, so a free-plan key is never shown without it.
    key: 'worldnewsapi',
    html:
      'News, Local without a news server: headlines from ' +
      '<a href="https://worldnewsapi.com/" target="_blank" rel="noopener">World News API</a>',
  },
  {
    key: 'shipwrecks',
    html:
      'Shipwrecks (Europe): <a href="https://emodnet.ec.europa.eu/en/human-activities" target="_blank" rel="noopener">EMODnet Human Activities</a> ' +
      '(data originator AND-International, compiled from SHOM, Ireland&rsquo;s National Monuments Service, Historic England and the Oxford Roman Economy Project), ' +
      'licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>' +
      ' · Shipwrecks (worldwide): <a href="https://www.wikidata.org/" target="_blank" rel="noopener">Wikidata</a> (CC0)',
  },
  {
    key: 'drivebc-cctv',
    html:
      'CCTV cameras &amp; frames (British Columbia): ' +
      '<a href="https://www.drivebc.ca/" target="_blank" rel="noopener">DriveBC</a>. ' +
      'Contains information licensed under the ' +
      '<a href="https://www2.gov.bc.ca/gov/content/data/open-data/open-government-licence-bc" target="_blank" rel="noopener">Open Government Licence – British Columbia</a>. ' +
      'Some cameras are supplied by partners (TransLink, the City of Vancouver, the City of Surrey, Parks Canada and others); each names its provider in the CCTV panel.',
  },
  {
    key: 'wsdot-cctv',
    html:
      'CCTV cameras &amp; frames (Washington State): ' +
      '<a href="https://wsdot.wa.gov/" target="_blank" rel="noopener">Washington State Department of Transportation</a> ' +
      '(<a href="https://wsdot.com/travel/real-time/cameras" target="_blank" rel="noopener">Travel Center</a>), ' +
      'used per the ' +
      '<a href="https://wsdot.wa.gov/about/policies/travel-information-disclaimer" target="_blank" rel="noopener">WSDOT travel information disclaimer</a> ' +
      '(low-volume public feed; catalog cached, frames proxied on demand)',
  },
  {
    key: 'illinois-cctv',
    html:
      'CCTV cameras &amp; frames (Illinois): camera images, fetched live, from the ' +
      '<a href="https://idot.illinois.gov/" target="_blank" rel="noopener">Illinois Department of Transportation</a> ' +
      '(<a href="https://www.travelmidwest.com/" target="_blank" rel="noopener">Gateway Traveler Information System</a>) — ' +
      '<a href="https://creativecommons.org/licenses/by-sa/2.0/" target="_blank" rel="noopener">CC BY-SA 2.0</a> ' +
      '(<a href="https://www.arcgis.com/home/item.html?id=8a885da23dfb46caaa1827ad920fb5b1" target="_blank" rel="noopener">dataset</a>)',
  },
  {
    key: 'tallinn-cctv',
    html:
      'CCTV cameras &amp; frames (Tallinn): City of Tallinn — ' +
      '<a href="https://ristmikud.tallinn.ee/" target="_blank" rel="noopener">ristmikud.tallinn.ee</a> (courtesy)',
  },
  {
    key: 'tarktee-cctv',
    html:
      'CCTV cameras &amp; frames (Estonia road weather): Transpordiamet / Tarktee — ' +
      '<a href="https://tarktee.transpordiamet.ee/" target="_blank" rel="noopener">tarktee.transpordiamet.ee</a> (courtesy)',
  },
  {
    key: 'warendorf-cctv',
    html: 'Webcam (Warendorf): <a href="https://www.warendorf.de/" target="_blank" rel="noopener">Stadt Warendorf</a> (courtesy)',
  },
  {
    key: 'nsw-cctv',
    html:
      'CCTV cameras &amp; frames (New South Wales): ' +
      '<a href="https://www.livetraffic.com/" target="_blank" rel="noopener">Live Traffic NSW</a> — Transport for NSW ' +
      '(<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>)',
  },
  {
    key: 'telegeography',
    html:
      'Submarine cables: © TeleGeography — ' +
      '<a href="https://www.submarinecablemap.com" target="_blank" rel="noopener">submarinecablemap.com</a> ' +
      '(CC BY-NC-SA 3.0 — NonCommercial)',
  },
];

/**
 * Conditional credits — registered via `registerDynamicCredit` only when the
 * corresponding capability actually activates (deliberately NOT part of
 * DATA_CREDITS, which is always-on). TomTom terms require attribution when
 * their flow data is displayed; keyless installs never show it, so the
 * credit only appears once live traffic-flow mode activates.
 * @type {{ key: string, html: string }}
 */
export const TOMTOM_CREDIT = {
  key: 'tomtom',
  html:
    'Traffic flow data © ' +
    '<a href="https://www.tomtom.com" target="_blank" rel="noopener">TomTom</a>',
};

/** Registered when the News layer shows a Liveuamap report (only with
 * LIVEUAMAP_API_KEY set and no news server). */
export const LIVEUAMAP_CREDIT = {
  key: 'liveuamap',
  html:
    'News, Conflicts: mapped reports from ' +
    '<a href="https://liveuamap.com/" target="_blank" rel="noopener">Liveuamap</a>',
};

/** Registered when the first Natural Earth region or state/province outline
 * resolves (public domain — no attribution required; credited as a courtesy). */
export const NATURAL_EARTH_CREDIT = {
  key: 'natural-earth',
  html:
    'Country, state/province and physical region boundaries from ' +
    '<a href="https://www.naturalearthdata.com" target="_blank" rel="noopener">Natural Earth</a> (public domain)',
};

/** Registered when the outline of a small country or territory resolves
 * (CC BY 4.0, and ODbL for those made from OpenStreetMap). */
export const GEOBOUNDARIES_CREDIT = {
  key: 'geoboundaries',
  html:
    'Small country boundaries from ' +
    '<a href="https://www.geoboundaries.org" target="_blank" rel="noopener">geoBoundaries</a> (CC BY 4.0), ' +
    '<a href="https://simplemaps.com" target="_blank" rel="noopener">Simple Maps</a> (CC BY 4.0) and ' +
    '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>',
};

/** Registered when an airport from the bundled OurAirports pack is first
 * shown (public domain — no attribution required; credited as a courtesy). */
export const OURAIRPORTS_CREDIT = {
  key: 'ourairports',
  html:
    'Airports from ' +
    '<a href="https://ourairports.com/data/" target="_blank" rel="noopener">OurAirports</a> (public domain)',
};

/** Registered when a name from the bundled Wikidata places packs is first
 * shown (CC0 — no attribution required; credited as a courtesy). */
export const WIKIDATA_PLACES_CREDIT = {
  key: 'wikidata-places',
  html:
    'City, town and village names from ' +
    '<a href="https://www.wikidata.org" target="_blank" rel="noopener">Wikidata</a> (CC0)',
};

/** Registered when the first bundled US county or place outline resolves
 * (public domain — credited as a courtesy). */
export const US_CENSUS_CREDIT = {
  key: 'us-census-counties',
  html:
    'US county and place boundaries from the ' +
    '<a href="https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html" target="_blank" rel="noopener">U.S. Census Bureau</a> (public domain)',
};

/** Registered when the first bundled Who's On First neighborhood outline
 * resolves. The link leads to the pack's per-source credits and licences and
 * says how the boundaries were modified. */
export const WOF_CREDIT = {
  key: 'wof-neighborhoods',
  html:
    'Neighborhood boundaries: ' +
    '<a href="https://whosonfirst.org/docs/licenses/" target="_blank" rel="noopener">Who\'s On First</a> and contributors, simplified (' +
    '<a href="https://github.com/bilawalsidhu/gods-eye-view/blob/main/src/data/local_data/wof_neighborhoods/ATTRIBUTION.md" target="_blank" rel="noopener">sources and licences</a>)',
};

/** Registered when a voice place search (a configured Overpass) first shows places. */
export const OSM_PLACES_CREDIT = {
  key: 'osm-places',
  html:
    'Places found by voice: ' +
    '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a> ' +
    '(ODbL 1.0)',
};

/**
 * Per-feed transit credit, registered the first time that feed's vehicles
 * render (see `src/data/transitFeeds.js` for the license of each).
 *
 * Two optional registry fields serve licences that ask for more than a name:
 * `sourceUrl` links the attribution to the publisher (Warsaw asks for a link
 * to its API), and `creditDated` adds the UTC date of the data, from the feed
 * header or else the fetch time (Warsaw and Poznań ask for the download or
 * update date). A dated credit is keyed by its date, so a new day registers a
 * new line instead of keeping yesterday's.
 * @param {{ id: string, attribution: string, license: string, licenseUrl: string,
 *   sourceUrl?: string, creditDated?: boolean }} feed
 * @param {{ feedTimestamp?: number|null, fetchedAt?: number|null }} [snapshot]
 *   `feedTimestamp` in epoch seconds, `fetchedAt` in epoch ms.
 * @returns {{ key: string, html: string }}
 */
export function transitFeedCredit(feed, snapshot = null) {
  const escape = (text) =>
    String(text)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const source = feed.sourceUrl
    ? `<a href="${escape(feed.sourceUrl)}" target="_blank" rel="noopener">${escape(feed.attribution)}</a>`
    : escape(feed.attribution);
  const dataMs = Number.isFinite(snapshot?.feedTimestamp)
    ? snapshot.feedTimestamp * 1000
    : snapshot?.fetchedAt;
  const date =
    feed.creditDated === true && Number.isFinite(dataMs) && dataMs > 0
      ? new Date(dataMs).toISOString().slice(0, 10)
      : null;
  return {
    key: date ? `transit-${feed.id}-${date}` : `transit-${feed.id}`,
    html:
      `Transit (${source}${date ? `, data of ${date}` : ''}): ` +
      `<a href="${escape(feed.licenseUrl)}" target="_blank" rel="noopener">${escape(feed.license)}</a>`,
  };
}

/**
 * Per-feed rail credit, registered the first time that feed's trains render
 * (see `src/data/railFeeds.js` for the licence of each).
 * @param {{ id: string, attribution: string, license: string, licenseUrl: string }} feed
 * @returns {{ key: string, html: string }}
 */
export function railFeedCredit(feed) {
  const transit = transitFeedCredit(feed);
  return {
    key: `rail-${feed.id}`,
    html: transit.html.replace(/^Transit \(/, 'Trains ('),
  };
}

/** Registered when the Bhote Koshi event reconstruction activates. */
export const BHOTE_KOSHI_CREDIT = {
  key: 'bhote-koshi-2026',
  html:
    'Bhote Koshi 2026 event imagery and derived reconstruction: ' +
    '<a href="https://vantor.com/company/open-data-program" target="_blank" rel="noopener">Vantor Open Data</a> ' +
    'and <a href="https://github.com/geo-pera/bhotekoshi-2026-reconstruction" target="_blank" rel="noopener">GeoPera</a> ' +
    '(CC BY-NC 4.0); terrain © Re:Earth / Mapterhorn (CC BY 4.0)',
};

/** Registered when the scene-friendly Nepal incident locator activates. */
export const BHOTE_KOSHI_LOCATOR_CREDIT = {
  key: 'bhote-koshi-locator',
  html:
    'Flood corridor derived from the ' +
    '<a href="https://github.com/geo-pera/bhotekoshi-2026-reconstruction/blob/main/vectors/river_centerline.geojson" target="_blank" rel="noopener">GeoPera river centerline</a> ' +
    '(CC BY-NC 4.0)',
};

/** A link, its whole element. */
const LINK = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/a\s*>/gi;
/**
 * The separators text between two links can break at; it breaks at its
 * last. A semicolon ending a character reference is not one. A full stop
 * after an abbreviation reads as one, so keep "Dr." and "e.g." out of the
 * text between links.
 */
const SEPARATOR = /\s*(?:[,·—–]|(?<!&#?\w+);)\s*|\.\s+|\s+(?=\()/g;

/**
 * A credit's markup as the renderer's credits, one link each: the
 * contract's credit carries one link, so markup with several becomes one
 * credit per link, shown together in order. The text between two links
 * breaks at its last separator (a comma, semicolon, dot or dash, a full
 * stop, or before an opening bracket); closing brackets right after a link
 * stay with it, and a break's comma, semicolon, dot or dash is dropped.
 * @param {string} html
 * @returns {import('../render/contract/credits').Credit[]}
 */
export function creditsFromMarkup(html) {
  const markup = String(html);
  const pieces = [''];
  let at = 0;
  for (const link of markup.matchAll(LINK)) {
    let gap = markup.slice(at, link.index);
    if (at > 0) {
      const close = /^[)\]]*/.exec(gap)[0];
      gap = gap.slice(close.length);
      const cut = [...gap.matchAll(SEPARATOR)].at(-1);
      const before = cut ? gap.slice(0, cut.index) : '';
      const stop = cut && cut[0].trimStart().startsWith('.') ? '.' : '';
      pieces[pieces.length - 1] += close + before + stop;
      pieces.push(cut ? gap.slice(cut.index + cut[0].length) : gap);
    } else pieces[0] += gap;
    pieces[pieces.length - 1] += link[0];
    at = link.index + link[0].length;
  }
  pieces[pieces.length - 1] += markup.slice(at);
  return pieces
    .map((piece) => ({ ...creditFromMarkup(piece), inline: false }))
    .filter((credit) => credit.text);
}

/** Add a data credit to the attribution list through the renderer. */
function addDataCredit(viewer, credit, { catalog = false } = {}) {
  const credits = findCredits(viewer);
  if (!credits) return false;
  for (const one of creditsFromMarkup(credit.html))
    credits.addStatic(catalog ? { ...one, catalog: true } : one);
  return true;
}

/** @type {Set<string>} Keys of dynamic credits already registered this session. */
const _dynamicCreditKeys = new Set();

/**
 * Register a conditional credit at the moment its data source activates.
 * Idempotent per `credit.key`; lands in the active section of the Sources
 * list through the renderer's credits port.
 * @param {object} viewer — the scene object the renderer is bound to
 * @param {{ key: string, html: string }} credit — e.g. `TOMTOM_CREDIT`
 * @returns {boolean} True when the credit is (now) registered.
 */
export function registerDynamicCredit(viewer, credit) {
  if (!viewer || !credit?.key || !credit?.html) return false;
  if (_dynamicCreditKeys.has(credit.key)) return Boolean(findCredits(viewer));
  if (!addDataCredit(viewer, credit)) return false;
  _dynamicCreditKeys.add(credit.key);
  return true;
}

/**
 * Register every per-layer data credit through the renderer's credits
 * port. Safe to call once at init. Credits are static catalog entries
 * listed under "All sources", not on the map's credit line.
 * @param {object} viewer — the scene object the renderer is bound to
 */
export function registerDataCredits(viewer, credits = DATA_CREDITS) {
  if (!viewer) return;
  for (const credit of credits)
    addDataCredit(viewer, credit, { catalog: true });
}

/** The credits registered under each replaceable key: viewer, markup, and their removers. */
const _replaceableCredits = new WeakMap();
/**
 * Register `credit`, replacing what an earlier call registered under its
 * key (a source whose wording changes, such as a model run's year).
 * @returns {boolean} True when the credit is (now) registered.
 */
export function replaceDynamicCredit(viewer, credit) {
  if (!viewer || !credit?.key || !credit?.html) return false;
  const credits = findCredits(viewer);
  if (!credits) return false;
  let byKey = _replaceableCredits.get(viewer);
  if (!byKey) {
    byKey = new Map();
    _replaceableCredits.set(viewer, byKey);
  }
  const held = byKey.get(credit.key);
  if (held?.html === credit.html) return true;
  if (held) for (const off of held.offs) off?.();
  const offs = creditsFromMarkup(credit.html).map((one) =>
    credits.addStatic(one),
  );
  byKey.set(credit.key, { html: credit.html, offs });
  return true;
}
