import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from './catalog.js';
import {
  CCTV_FRAME_MAX_BODY_BYTES,
  DEFAULT_LUXEMBOURG_MAX_SOURCES,
  LUXEMBOURG_CAMERAS_URL,
  LUXEMBOURG_IMAGE_ORIGIN,
  LUXEMBOURG_MAX_CATALOG_BYTES,
} from './constants.js';
import { fetchCctvImageFromUpstream, fetchWithinHost } from './media.js';
import { isLikelyLuxembourgCoordinate } from './normalize.js';
import {
  isLuxembourgUnavailableImage,
  loadLuxembourgSources,
  luxembourgCameraToSource,
  parseLuxembourgKml,
} from './luxembourg.js';
import {
  expectFetchRefusals,
  expectUpstreamFailureEmpty,
} from '../../../src/testSupport/cctvPackFixture.mjs';
import { mountCctvProvider } from '../../../src/testSupport/cctvProviderHarness.mjs';

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/**
 * The 159x119 card CITA serves for a camera that is offline, as served on
 * 2026-12-13 (6,024 bytes).
 */
const UNAVAILABLE_JPEG = Buffer.from(
  [
    '/9j/4AAQSkZJRgABAgAAZABkAAD/7AARRHVja3kAAQAEAAAANwAA/+4ADkFkb2JlAGTAAAAAAf/bAIQABwUFBQUFBwUFBwoH',
    'BgcKDAkHBwkMDgsLDAsLDhEMDAwMDAwRDhAREREQDhUVFxcVFR8eHh4fIyMjIyMjIyMjIwEICAgODQ4bEhIbHhcUFx4jIyMj',
    'IyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMj/8AAEQgAdwCfAwERAAIRAQMRAf/EALcAAQAC',
    'AwEBAQAAAAAAAAAAAAAFBwMEBgIBCAEBAAIDAQEAAAAAAAAAAAAAAAMEAgUGAQcQAAEDAgMDBQgOBwcFAAAAAAIBAwQABRES',
    'BiETBzFBUSIU46TUlVZmFxhhcYEyUiPDhLQVRnY3CJGhsWJyJBbRQpKissIzgkNTgyYRAAIBAgMDCQUIAgMAAAAAAAABAgME',
    'ETEFIVESQWGRobHRIjIV8HGBkgbBQlJighMzFOHxI1MH/9oADAMBAAIRAxEAPwCS4O8HeHGquHFmv1+s3a7lL7V2iR2qU3m3',
    'cp5oOo08AJgAImxKA7b1fOEPk937O8IoB6vnCHye79neEUA9XzhD5Pd+zvCKAer5wh8nu/Z3hFAPV84Q+T3fs7wigHq+cIfJ',
    '7v2d4RQD1fOEPk937O8IoB6vnCHye79neEUA9XzhD5Pd+zvCKAer5wh8nu/Z3hFAPV84Q+T3fs7wigHq+cIfJ7v2d4RQD1fO',
    'EPk937O8IoB6vnCHye79neEUA9XzhD5Pd+zvCKAer5wh8nu/Z3hFAPV84Q+T3fs7wigHq+cIfJ7v2d4RQHE8S+DvDjT/APSX',
    '1RZuz/WeprbbZ381KPeRJG83rXxjxZc2VOsOBJzLQHbfl8/CHT3z36dIoCyaAUAoBQCgMbkhhlMXnAbTpIkH9tYymlm8DKMJ',
    'SyWJpuX+yNbDnsY9COCS/wCVVqCV5RX349JYjZV3lCXQabustMsf8twbH20L+ysHqFH8XU+4mjpVzLKDNZeImi0XD62ZVehE',
    'JV/UNP79Hf1PuJ/Qb3/rl1GZnW+mZBZWJhOLydVl5U/TkwqRXVN5Y9D7iKekXMVtjh+qPebrV/tj+1onS5P+w8nL7YVKqiZX',
    'lZ1I54fNHvN5l9t8M7eZE/fEgXZ7Boi1kniV5RcXg+8xyLhAiIpS5LTCJyq4Yh/qVKYrHAilUjHNpEc7q/S7I53btFEE5T3o',
    '5f8AFjhXkpKOZErqk8pJmi1xJ0K+4rMa9xpDiLgoMErxY+02hUU0yVVE8uxkvCvlvuCp2RXSzLgikw82nPzuAKc1ZGZIIuNA',
    'KArbjJ9gvvnZ/lqAfl8/CHT3z36dIoCyaAUBD37VFr0+2nazU3yTFuM3tNU6V6E9lao3moUrdeJ7d3KX7LTaty/CvDveRwk3',
    'iRfJrm6tzTcUSXAVw3h+6RdX9VaGWtXFaXDSjhj8WdFHQ7ajHjqybS+CIW76pctzSO367Sn3nExCFGPJj7a7ERPcqzK2qRWN',
    'epLH8MWSWFD+1Jq1pRUFnOa9tpxk3XUt9zLbYLMfMuAm4iyXlVf3ncR/y1BwU8fDBfHxPrOqo6HGEcatSUsN3gj1besmbRZ7',
    '7d1Fy73CQIlt7LGLdJt+FkRBT2kStrQsZYYyeHMjl7/6htqTcLanGWH3pbejHadva9C25vAxt7ZHzuPIrxL7auZqvRtaceQ5',
    '6vrl5VzqNLdHw9mB08TTysIiNtg2icwCg/sSpVFLJGunXnLzSb97Iu8av05p5SZlTd/JDljR/jDRU5iw6o+6tSwpylkjV3Gp',
    'UaWxvF7kcZfuL0yAxvkGPZoxIqtuzSVx9weZW2BTMvuCqezWThCObxfN3lWN1c1v448Md8ivJPFrVGpZBQdOjcLu7tQnDJYs',
    'dEXnJqOo7P4jSsHJciS6+3uJ42M5fyTlLmWxEjatD6yvBI7fbsNvEtqxbW2KOe7IJFLH3SrxybzZYhZUY5RR3dk4UadjGL7l',
    't7c+m1ZFwMpRqvTg6qj+gaxSwLKSRYdushRGxbYbBhtOQGxQBT3BRK9PSZZjGCJiq0BtCmCUB9oCtuMn2C++dn+WoB+Xz8Id',
    'PfPfp0igLJoBQFE6hdmvXqYdwxSRvSQkXmRNgonsZcMK+e30putLj82J9JsIwVCPB5cDUhqPaAQyyiq4KtXtFuKdKq+PZxLD',
    'Eoa7bVKtFcG3heLRE6/0xc4c9bu2KyLdIEFB0Otu8BRFE0Tk6UXkrc31GXFx5xZtfpXVKDt40G+GpHHY+XbmvbE5KBJCJMZk',
    'uDnFssVHn9z2qqUaihNSfIdFqdpK5tp0ovhcln7b8j9AcP5Wn7nGE4slt15ExJpVwcH2wXbXQ060Jrws+OXum3FrLCrFx5+T',
    'pOh1JrGwaSYxmuIckkxahtYE6XQuH90fZWrEKcpvBGlur6nQXie3cVLfNd6l1U284UgLNYmkXfmh7ttB5949sI1/dTZ7FWHC',
    'nS83il7e3YaT9+5vHhHww9uXlKjvXENiK4tu0Ywrryrk+tXwzumS7P5ZhUVA28iqil7VQ1K0p55G1tdLpUdvmlvZJaX4UXO+',
    'yUu2sHnXXXlQ1iqak6WP/mcXFU9pNvtVEbIvnTOgY8KO2xHjhGjj71psUFP1cq0B3MKwxIopgCYpQEkDTYJgIolAe6AUAoBQ',
    'FbcZPsF987P8tQD8vn4Q6e+e/TpFAWTQCgOT1VpRi7/zAjlkImCODyqnQvTVG806lceZYS3rM2FlqVW2fheMdzyK6m6cuUIl',
    'RQzinOlc/W0CrHyNS6jo6H1HRl504vpRrtS7pCBWRI0a5FaJMwfoWoKf9222JSw6UWKjsLra3HHf5X9hFTbbaZyqciGLTi8r',
    'jK7vb/DyVJ6on/JT282wu26uaK/4azcd0/EunM52TDhW6UhQJDyuNry7BUC/jCui07TFWUar4oxfI830cntznJfUP/oFaEZW',
    '1NU5VMnNbYr3KWxvpS5zOTkcGX7/AKjkmkVvrOGZKTjq8iDiu1ceSt7VrKC4Yf6PnNjp8rh8dRvh62VbqnV901jNbhRwJm3i',
    'aBBtrXJiq4CpInvjWqEpYbWdTSpKKUYo7jQVgtmnFGbdochy5lyuI1nBlOhv97pL9FUvUIY5M6dfTFaUU41KTb5OIu3T+sNC',
    'wxHtMhxlzZjvY7qYe6gqlZq+pPlIZfTN6soqXulHvOwi8QNEOogs3iMPNgaq3/rQakV1Sf3kVp6FexzpS7ewk2NSaek4dnuk',
    'RzH4L7a/7qzVWDyaKk7C4h5qc1+lm+EmO6iK26BovIoki/srPFFZwks0e8U6a9MT7QCgFAVtxk+wX3zs/wAtQD8vn4Q6e+e/',
    'TpFAWTQCgCpjy0BrvQY76dcEWgIuTpeA/iuREoCotfXe32+WdmspIbzaqMuSO1ALnbBfhJzrzcnLVijaqe2S2dv+O33Z6DU9',
    'UccadN+9/Ycha4CSSV99UGM1ipkS4J1UxXFeZETlqxcVuHYszX6bYfvS4peRdfMVdrrVp6juCx4hKNpiqoxm02IapsV0k9nm',
    '6ErXnXJJLBHa8JNDuOiN9ktYyH0whCSe8bXYrntlzex7dQXFvGtHhlkWLe4lRnxRzLob0XLUEIkLb7Na/wBDttz6TZevXO+P',
    'QZE0bJ5xL/FT0Wh+bpHrtx+XoPX9Gmvv2iXn5ay9Go75fMerXrn8vQP6HjEqK5FzKnJjh/ZT0ejvl8xkvqG7WTRna0JbRxwh',
    'IOO1cqqP7KzWlUV+L5meP6ivHnLqJCPpGE1lQGXQy8mV90f9JJUi0+muWXzPvIpa1cSzcflj3EvEsjbCpkWQnzp9f99Txt4r',
    'll8zK07+pLPh+SPcT8USbbFvrKg7EUiUl90ixVamSwKcpYvE2a9PCtuMn2C++dn+WoB+Xz8IdPfPfp0igLJoBQCgFAcBxQ1u',
    'un4SWi2nhdJgKpOCu1lldmf+IuQf01PQpcb5kafVb79qPBHzPqRRcdlyU+LQ7SNdq/tWr9SahHE5qhRlVmorNmlxRvSWKyR9',
    'OQ1ySbgGeQqcoxhXDL/7C/Ui9Naptt4s7ijRjTgoxyRWelrKV/vkW2oi7syzPqnM0O0/08leEp+ydCafaYYbPdoIAKIA4bER',
    'EwREoCwUbBEwypQDdh8FKAbsPgpQDdh8FKAZA6EoD7kHoSgGUehKA+4JQCgK24yfYL752f5agH5fPwh0989+nSKAsmgFAKA1',
    '7hKOFBkS22TkOMtkYMNJibhImwBTpVaGFSbjFtLHDkPzbfoWpp9zk3K7w3hkyDUzzCqInQKY8wpsStlCrTisEzjq1tc1JuUo',
    'yxfMb+k7G+7IQnm1EiXDBU2oKf2rVW5qqTwWSNzo9nKmnOawk9nwKl1xprXd51HPu0mxT22XXVGMhsGiCw31GkTZ8FKrm7Oq',
    '4NaPuMWbKmXOI5HeNRZaF0VFcnviVEXmVcKA/VdniDFhgCJhsSgJCgFAKAUAoBQCgFAKArbjJ9gvvnZ/lqAfl8/CHT3z36dI',
    'oCyaAUAoD4SYphQENN05FmmpuoiqtAIemocM84CmKUBlnWOPOwRxEXCgMETTEKI4jgCmKUBNiKCKCnIlAfaAUAoBQCgFAKAU',
    'AoCtuMn2C++dn+WoB+Xz8IdPfPfp0igLJoBQCgOIhztZatcmXGx3KJZrPHlSIcFHIizXpJRHSjvPO4vMoAb1skEB2qm1STko',
    'CUc1labXKj2W9ScboIxm7g/HjP8AY2pErAGkcewcBlHnNjYuOY7UxXamIGgvFHTSRXZaMXNW2bilpVBtsxVKQrpMLu8GuvlJ',
    'ssyDiScipmVBUCSXW+nUuwWVXnUkk43HI1jvowEh5tHWozr6hu23jBUVAIkLaicqolAbV61La7A5FYnK85JmqfZYsWO9KfcR',
    'pEV0xajg4eUEJMy4YbU51SgMKawsi3MLUZvtPutG8wbsWQ2y6LbaOuC08bYgZgBYqKLjy86LgBFelPRysLJB6WbPZQuAGMCY',
    'ueESZllgm5xVkMOuX93n5UxAzy9dWprUUKzsyQWOag3Nkbl9wAkSxAoDHaAHcNk8hKXXL4KInXSgPbXEHTUlx1qCUyYTO+RV',
    'jwJjok5Hf7K80BC1lJwHFTEUX3vW97toCYtt6tl2tLV8hPoVvdbJ1HjQm8ohih5xcQSBRUVQkJEVMNtAQbXErSb0c5APyNnZ',
    '1jtFEkg7JCWe7jORWibQngdNMBIEVOmgNtjWtnk3yNp9pqd2yVFGaBFBlC2DZqoijxk2iNFiKou8y4L1V62ygOgoBQCgK24y',
    'fYL752f5agH5fPwh0989+nSKAsmgFAKA48tL6ntMuWWkbxFiW+e+5Kdg3CGcsY7z5Z33IpNSIyohmqmoHimZVwwxoCOncNps',
    'i9uXcJ8J/wCsOyHd+2wFeMpENsGt/FyPtg3vBaDqmJoKpilAZnNB3kWJcSJdIwsJeCv1t3kUyMJDkpZjjUhReFDbzEQplQVw',
    'VOjaBia4cT29QfXBzLe8zKlxrlcGnoJuOhMYRveFCdWQiNg4TSEO8AyBeRaA6C+6fuEq7QtRWKWzEusJh+GqSmifjuxpJNOG',
    'Bg240QkJsAQkhdKKm3YBBOaD1HK1KxfbhfWZQMG8oNlGdRQbkROzONND2lWgFDxNMAx29ZSwoDYj8PNxbYtv+sc3ZtNLpreb',
    'jDNiAB2rLvNn/H7zH/qoCLPhuEC9susXG39muD0V2RGnxFekFJgtNCpQS34CimEYSVDA8iopJ7AE2mjrpD0qmnrTd+zyO3vz',
    'Sl7swQ2pM5ya5GJGnQcFFF3dqQOIvPsxwoDY05pErVo4tI3OQEplwJbJux2yY+JlG4SoiGbyoSI4u3GgOaicLrhHt79vkyLN',
    'Ob7OENpX7W5ndYAxP+aMZSLvEUBUSayIhJmw5MAJq1aPvVnuFpntXgJjsW3NWu5uS2TNyQ2y7vkdaNHUUDXMQ9fPzLyptA7G',
    'gFAKArbjJ9gvvnZ/lqAfl8/CHT3z36dIoCyaAUBgnOGzCkvNrlNtoyBeXBRFVRdtAVBHu+sZFmjTT1LLR6XpBNRmosw0yzWm',
    'wJBBNxgjJbzrhz4bFTbiBuXnWN2QLvKlXxbJOt8CJKsFtAGFC5OPxheIt06BuvoclVj5GiRRw+EqLQHtbzq6dLCQd5kQFd1H',
    '9SnAaaik21GciI8aCRskSug5701JU9haAjZ2stSsR7fb5t6W3wgm32A9f3jixldet0tY8Fp559k2AJWkI16ibzL7eIGyWqdX',
    'SIku8FeUErXHsDyRobbJQpDk9xAlqRONb4m3BxyYEOGOKUBmLUzdrk6li3rVc5qWV57LEt4Hb23mWDBlWnG+0Mjumi3iCpmW',
    'TDk65YqBpxtW6ov1giS2L8cd1nTEy6vuxG4p72dDdRsFcU2nEy7OuAZUX2KA+XTV16c1Yy9JuMS2SYgW07RElGwy1Ljzm2Tn',
    'k2DjLj7ymWdoUZcRQUEx5VxAkLVctVXiTZCe1DLZbvU++QZDbLUQd2zb5EhI6sKrBZTQWEFSLNii9OC0BCzNearO32VZV7Zt',
    'BP2VZce4yDjRGJlyB5xoheV9lwSEAACJppRIt5s5EwAnoOodTSbjHubt2cVh3UaWdbcDTHZUiuwt9iKq0jymLi5hIj9hU5aA',
    'neF1wdm2R9udfHbtdGZUkZseQUdXoipJebBswYbaMMyNqqI5j+7gOCUB21AKAUBW3GT7BffOz/LUA/L5+EOnvnv06RQFk0Ao',
    'BQCgPDjQngeQSdDFWiJMcqqmGxeVPcoDjoHE3TZW+C7Omb2S9FhypT0OJMWK23NVQZeJw2vi2jMVRN4qKn97CgPmpNcwWbhE',
    'sduApbx3aHbriZRXXYje/JFcaKRl3KOoCouGbZs56A3LRrm1zChQH3+03KWJGXYY0o2ADtDkUDcIm8WhJxogxcwTFF5ttAe4',
    'OtNHXeSbTUjBzI8SOy4r8Zt0IhfHqy9JabB0WiHEshLhy0B4a4haRCNIkOPvQ48WKdxzSIklhHIbapnkxxNoVdBFJMciKu1O',
    'lMQPD+s7RLFt2C4DT8a5QoMgLhFktOCk9wG2902raGivIabs1TJ8JUwWgI2wcRmrlZnBl52b3uri5HQ4r7UZ5YLjg4MPGO7c',
    'UAEVNBPp6FwA3LXr6wTY9piXVzG5SmYBSSGM6UVmXNZF5ho38pNNm5m6iEeO1OlMQOyoDyLTYERgAiR4KZIiIpKmxMV56A9U',
    'AoBQFbcZPsF987P8tQD8vn4Q6e+e/TpFAWTQCgFAKAUBXdv4U9gsE6x/W287babbad/2fLk+rSeLfZN6uO83/vcerhyrQG+/',
    'oO4Fcs8W7NN2crw3fXILsQnH0kASOONtShfbEWzNM2BNEqY8uFAarPDebFl2JyNcmAGzvG8UsIptzTB2U5JejI8L+TcPC4jZ',
    'gYFyZk2qmUCJ03oO4aiscNnUz4tWqMt4bjW9pg2ZWNwKTEcN95xwuRl88iCCY5kXmSgJO6cN7vqK3nBv95YNWLXJtNtdjQyb',
    'y9rEG3JUgSfLeHkaFMoqI8q9GAErddDfWd1lXPt267TNs83dbnNl+p39/kzZ0x3vJjh1f3qAjoPDq4g3Eh3G6svQbWtwctos',
    'RSac3tyF5tXJBE84hbpuSYoIoOPKtAakThQ7bZzBw5sN6CawXJzc2CT7yPwGmWd7ENHxBveJHBcHAPIW0eigLJoBQCgFAKAr',
    'bjJ9gvvnZ/lqA4ng7xL/AKf4cWa0f0lqa59n7V/PW229oiOZ5TznxTu8HNlzZS2bCRUoDtvTJ5haz8T92oB6ZPMLWfifu1AP',
    'TJ5haz8T92oB6ZPMLWfifu1APTJ5haz8T92oB6ZPMLWfifu1APTJ5haz8T92oB6ZPMLWfifu1APTJ5haz8T92oB6ZPMLWfif',
    'u1APTJ5haz8T92oB6ZPMLWfifu1APTJ5haz8T92oB6ZPMLWfifu1APTJ5haz8T92oB6ZPMLWfifu1APTJ5haz8T92oB6ZPML',
    'Wfifu1AcTxL4l/XP9Jf/ACWpoHYNTW2d/PW3c7/c7z+WjfGFnkHm6gbMcF20B//Z',
  ].join(''),
  'base64',
);

/** Any other JPEG: the SOI marker, a JFIF header and the EOI marker. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

/** One placemark shaped like the live KML, style block included. */
const placemark = ({
  id = '3',
  name = 'A6 - Camera 3',
  coordinates = '5.921276000000001,49.63694099999999,0',
} = {}) => `
            <Placemark id="camera_${id}">
                <name>${name}</name>
                <description><![CDATA[<iframe class="cam-frame" src="https://www.cita.lu/webcam/map/${id}" height="245" width="270" scrolling="no" ></iframe>]]>
                </description>
                <styleUrl>#camera</styleUrl>
                <Style>
                    <IconStyle>
                        <Icon>
                            <href>https://www.cita.lu/images/kml/cams/cctv_185.png</href>
                        </Icon>
                    </IconStyle>
                </Style>
                <Point>
                    <coordinates>${coordinates}</coordinates>
                </Point>
            </Placemark>`;

const kml = (...placemarks) => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
    <Document>
        <name>cita_cameras</name>
        <Folder>
            <name>Cameras</name>
            <description>tous les caméras sur www.cita.lu</description>${placemarks.join('')}
        </Folder>
    </Document>
</kml>`;

const kmlResponse = (body) =>
  new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'application/vnd.google-earth.kml+xml' },
  });

test('a CITA placemark maps to a source on the pinned frame directory', () => {
  const [row] = parseLuxembourgKml(kml(placemark()));
  const source = luxembourgCameraToSource(row);
  assert.equal(source.id, 'lu-cita-3');
  assert.equal(source.name, 'A6 - Camera 3');
  assert.equal(source.city, 'Luxembourg');
  assert.equal(source.cityId, 'luxembourg');
  assert.equal(source.provider, 'CITA (Administration des ponts et chaussées)');
  // KML orders a point as lon,lat,alt.
  assert.equal(source.lon, 5.921276000000001);
  assert.equal(source.lat, 49.63694099999999);
  assert.equal(source.feedType, 'image');
  assert.equal(source.sourceKind, 'luxembourg-cita');
  assert.equal(source.code, 'A6 - CAMERA 3');
  assert.match(source.license, /CC0/);
  assert.equal(source.url, `${LUXEMBOURG_IMAGE_ORIGIN}cccam_3.jpg`);
  assert.equal(source.snapshotUrl, source.url);
  // The list names no facing, so the pose is the low-confidence id hash.
  assert.equal(source.headingConfidence, 'low');
  assert.equal(source.headingDeg % 22.5, 0);
  assert.equal(
    source.headingDeg,
    luxembourgCameraToSource({ ...row, name: 'Renamed' }).headingDeg,
    'the fallback depends on the id, not on the text',
  );
});

test('only camera placemarks are read, with their own name and point', () => {
  const rows = parseLuxembourgKml(
    kml(
      placemark({ id: '3' }),
      placemark({
        id: '6006',
        name: 'A6 - Camera 6006',
        coordinates: '5.96,49.63,0',
      }),
    ).replace(
      '<Folder>',
      '<Placemark id="tunnel_1"><name>Tunnel</name><Point><coordinates>6,49.6,0</coordinates></Point></Placemark><Folder>',
    ),
  );
  assert.deepEqual(
    rows.map((row) => [row.id, row.name, row.coordinates]),
    [
      ['3', 'A6 - Camera 3', '5.921276000000001,49.63694099999999,0'],
      ['6006', 'A6 - Camera 6006', '5.96,49.63,0'],
    ],
  );
  assert.deepEqual(parseLuxembourgKml(''), []);
  assert.deepEqual(parseLuxembourgKml(null), []);
  assert.deepEqual(parseLuxembourgKml('<html>not kml</html>'), []);
});

test('a placemark the list has commented out is not a camera', () => {
  // The live list keeps retired cameras 57 and 58 as <!--<Placemark …>-->.
  const rows = parseLuxembourgKml(
    kml(placemark({ id: '56' })).replace(
      '<Folder>',
      `<Folder><!--${placemark({ id: '57' })}-->`,
    ),
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    ['56'],
  );
});

test('the label decodes entities and falls back to the camera id', () => {
  const label = (name) =>
    luxembourgCameraToSource({ id: '12', name, coordinates: '6.1,49.6,0' })
      .name;
  assert.equal(label('A3 &amp; A4 - Camera&#32;12'), 'A3 & A4 - Camera 12');
  assert.equal(label('  A1   -  Camera 12 '), 'A1 - Camera 12');
  assert.equal(label(''), 'CITA camera 12');
  assert.equal(label(undefined), 'CITA camera 12');
});

test('rows with an unusable id, point or place are dropped', () => {
  const good = { id: '3', name: 'A6 - Camera 3', coordinates: '5.92,49.64,0' };
  assert.ok(luxembourgCameraToSource(good));
  const bad = [
    { id: '' },
    { id: '0' },
    { id: '03' },
    { id: '-3' },
    { id: '3a' },
    { id: '3/../4' },
    { id: '3%2f4' },
    { id: '1234567' },
    { id: undefined },
    { coordinates: '' },
    { coordinates: undefined },
    { coordinates: '5.92' },
    { coordinates: '5.92,' },
    { coordinates: ',49.64,0' },
    { coordinates: '5.92,49.64,0,1' },
    { coordinates: 'abc,def,0' },
    { coordinates: '0,0,0' }, // the null island
    { coordinates: '49.64,5.92,0' }, // latitude and longitude swapped
    { coordinates: '2.35,48.85,0' }, // Paris
    { coordinates: '6.13,50.5,0' }, // north of the country
  ];
  for (const over of bad) {
    assert.equal(
      luxembourgCameraToSource({ ...good, ...over }),
      null,
      JSON.stringify(over),
    );
  }
  assert.equal(luxembourgCameraToSource(null), null);
  assert.equal(luxembourgCameraToSource({}), null);
  // A point with no altitude is still a point.
  assert.ok(luxembourgCameraToSource({ ...good, coordinates: '5.92,49.64' }));
  assert.equal(isLikelyLuxembourgCoordinate(49.6116, 6.1319), true);
  assert.equal(isLikelyLuxembourgCoordinate(49.8, 6.5), true);
  assert.equal(isLikelyLuxembourgCoordinate(49.3, 6.1), false);
});

test('the loader reads the list with redirects refused and keeps the nearest cameras', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  withEnv(t, { CCTV_LUXEMBOURG_MAX_SOURCES: '8' });
  const far = Array.from({ length: 12 }, (_, i) =>
    placemark({
      id: String(100 + i),
      name: `A7 - Camera ${100 + i}`,
      coordinates: `6.${100 + i},49.82,0`,
    }),
  );
  // Luxembourg City comes last in the list but first in the priority order.
  // A camera the list repeats keeps its last row, as the other packs do.
  const body = kml(
    ...far,
    placemark({ id: '3', name: 'Old', coordinates: '6.1319,49.6116,0' }),
    placemark({
      id: '3',
      name: 'A6 - Camera 3',
      coordinates: '6.1319,49.6116,0',
    }),
  );
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([String(url), init.redirect]);
    return kmlResponse(body);
  });
  const sources = await loadLuxembourgSources();
  assert.deepEqual(seen, [[LUXEMBOURG_CAMERAS_URL, 'manual']]);
  assert.equal(sources.length, 8);
  assert.equal(sources[0].id, 'lu-cita-3');
  assert.equal(sources[0].name, 'A6 - Camera 3');
  assert.equal(
    new Set(sources.map((source) => source.id)).size,
    sources.length,
    'a camera the list repeats collapses to one',
  );
  assert.equal(sources.available, 13);
});

test('the default cap is DEFAULT_LUXEMBOURG_MAX_SOURCES and the env cap is clamped to 8..300', async (t) => {
  t.mock.method(console, 'log', () => {});
  withEnv(t, { CCTV_LUXEMBOURG_MAX_SOURCES: undefined });
  const body = kml(
    ...Array.from({ length: 320 }, (_, i) =>
      placemark({ id: String(i + 1), name: `A1 - Camera ${i + 1}` }),
    ),
  );
  t.mock.method(globalThis, 'fetch', async () => kmlResponse(body));
  assert.equal(
    (await loadLuxembourgSources()).length,
    DEFAULT_LUXEMBOURG_MAX_SOURCES,
  );
  for (const [value, expected] of [
    ['0', 8],
    ['3', 8],
    ['1000', 300],
    ['abc', DEFAULT_LUXEMBOURG_MAX_SOURCES],
  ]) {
    process.env.CCTV_LUXEMBOURG_MAX_SOURCES = value;
    assert.equal((await loadLuxembourgSources()).length, expected, value);
  }
});

test('the loader fails soft on HTTP errors, bad payloads and network errors', async (t) => {
  t.mock.method(console, 'log', () => {});
  await expectUpstreamFailureEmpty(t, loadLuxembourgSources);
  t.mock.restoreAll();
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  for (const payload of ['<html>maintenance</html>', kml(), '{"rows":[]}']) {
    t.mock.method(globalThis, 'fetch', async () => kmlResponse(payload));
    assert.deepEqual(await loadLuxembourgSources(), [], payload);
    t.mock.restoreAll();
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
  }
});

test('the catalog fetch refuses redirects and oversized bodies', (t) =>
  expectFetchRefusals(t, {
    load: loadLuxembourgSources,
    url: LUXEMBOURG_CAMERAS_URL,
    maxBytes: LUXEMBOURG_MAX_CATALOG_BYTES,
    contentType: 'application/vnd.google-earth.kml+xml',
    body: kml(placemark()),
    firstChunk: '<kml>',
  }));

test('a redirect on the frame host stays inside info_trafic/cameras/images/', async () => {
  const frame = `${LUXEMBOURG_IMAGE_ORIGIN}cccam_3.jpg`;
  const redirectTo = (location) => async (url) =>
    url === frame
      ? new Response(null, { status: 302, headers: { location } })
      : new Response('frame', { headers: { 'content-type': 'image/jpeg' } });
  for (const location of [
    '/info_trafic/datex/situationrecord',
    '/info_trafic/cameras/images/../../datex/x.jpg',
    '/webcam/map/3',
    '/',
  ])
    assert.equal(
      await fetchWithinHost(frame, {}, redirectTo(location)),
      null,
      location,
    );
  const followed = await fetchWithinHost(
    frame,
    {},
    redirectTo('/info_trafic/cameras/images/cccam_3b.jpg'),
  );
  assert.equal(await followed.text(), 'frame');
});

test('a frame is the JPEG CITA serves, and an oversized body is refused', async () => {
  const url = `${LUXEMBOURG_IMAGE_ORIGIN}cccam_3.jpg`;
  const ok = await fetchCctvImageFromUpstream(url, {
    fetchImpl: async () =>
      new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(ok.contentType, 'image/jpeg');
  assert.deepEqual(ok.body, JPEG);
  // A page where a frame should be is not a frame.
  assert.equal(
    await fetchCctvImageFromUpstream(url, {
      fetchImpl: async () =>
        new Response('<html></html>', {
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
    }),
    null,
  );
  assert.equal(
    await fetchCctvImageFromUpstream(url, {
      fetchImpl: async () =>
        new Response(JPEG, {
          headers: {
            'content-type': 'image/jpeg',
            'content-length': String(CCTV_FRAME_MAX_BODY_BYTES + 1),
          },
        }),
    }),
    null,
  );
});

test('only the exact CITA offline card is recognised', () => {
  assert.equal(UNAVAILABLE_JPEG.length, 6024);
  assert.equal(
    isLuxembourgUnavailableImage({ ok: true, body: UNAVAILABLE_JPEG }),
    true,
  );
  assert.equal(isLuxembourgUnavailableImage({ ok: true, body: JPEG }), false);
  assert.equal(
    isLuxembourgUnavailableImage({
      ok: true,
      body: Buffer.concat([UNAVAILABLE_JPEG, Buffer.from([0])]),
    }),
    false,
  );
  assert.equal(isLuxembourgUnavailableImage(null), false);
  assert.equal(
    isLuxembourgUnavailableImage({ ok: false, body: UNAVAILABLE_JPEG }),
    false,
  );
});

test('the frame route serves a live frame and reports the offline card as unavailable', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const [live, offline] = [
    { id: '3', coordinates: '5.92,49.64,0' },
    { id: '53', coordinates: '6.01,49.50,0' },
  ].map((row) => luxembourgCameraToSource({ name: 'A6', ...row }));
  const requested = [];
  const app = mountCctvProvider(t, {
    cameras: [live, offline],
    fetch: async (url) => {
      requested.push(String(url));
      const body = String(url) === offline.url ? UNAVAILABLE_JPEG : JPEG;
      return new Response(body, { headers: { 'content-type': 'image/jpeg' } });
    },
  });

  const frame = await app.call(`/frame/${live.id}`);
  assert.equal(frame.headers['Content-Type'], 'image/jpeg');
  assert.equal(frame.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal((await app.health(live.id)).status, 'ok');
  assert.ok(requested.includes(live.url), 'the registered URL is fetched');

  const card = await app.call(`/frame/${offline.id}`);
  assert.equal(card.headers['Content-Type'], 'image/svg+xml');
  assert.equal(card.headers['X-CCTV-Source'], 'provider-maintenance');
  assert.match(card.body, /CAMERA UNAVAILABLE/);
  const health = await app.health(offline.id);
  assert.equal(health.status, 'degraded');
  assert.equal(health.message, 'Provider reports the camera unavailable');

  // The docked camera plays only a current frame, never the offline card.
  const docked = await app.call(`/frame/${offline.id}?liveOnly=1`);
  assert.equal(docked.statusCode, 503);
});

test('CCTV catalog merges Luxembourg cameras and CCTV_LUXEMBOURG_ENABLED=0 skips the request', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-luxembourg-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_MONTE_HERMOSO_ENABLED: '0',
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_CALTRANS_DISTRICTS: undefined,
    CCTV_TFL_ENABLED: undefined,
    CCTV_LUXEMBOURG_ENABLED: undefined,
    CCTV_LUXEMBOURG_MAX_SOURCES: undefined,
  });
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([String(url), init.redirect]);
    if (String(url) !== LUXEMBOURG_CAMERAS_URL) {
      return new Response('unavailable', { status: 503 });
    }
    return kmlResponse(kml(placemark()));
  });

  const sources = await createCctvCatalog({ sourceRoot })();
  assert.deepEqual(
    sources.map((source) => source.id),
    ['lu-cita-3'],
  );

  process.env.CCTV_LUXEMBOURG_ENABLED = '0';
  requested.length = 0;
  assert.deepEqual(await createCctvCatalog({ sourceRoot })(), []);
  assert.ok(requested.length > 0, 'the other live packs still load');
  assert.equal(
    requested.some(([url]) => url === LUXEMBOURG_CAMERAS_URL),
    false,
    'a disabled pack makes no request',
  );
});
