# Turkish (`tr`)

Catalog: `src/i18n/locales/tr.json`. General rules: [TRANSLATORS.md](../TRANSLATORS.md).

## Style

- Address the user with the informal "sen" and short imperatives: «Tıkla», «Sürükle», «Tekrar dene». Keep it consistent; never mix in the formal «-in/-iniz» forms.
- Sentence case for running text and most labels; layer and panel names are proper names and keep Title Case: «Canlı Uçuşlar», «Veri Katmanları», «Sağlayıcı Ayarları».
- UPPERCASE stays UPPERCASE with Turkish casing: i → İ, ı → I («GÖRÜNTÜLER», «KAPALI»). Code acronyms that read the same in Turkish stay as they are (HUD, CRT, FLIR, NVG, TLE, CCTV).
- Turkish suffixes attach to a word, so never add a case suffix straight after a `{placeholder}`: its vowel harmony depends on the value. Rephrase with a colon or a noun that carries the suffix instead: «Gizle: {name}», «{road} yoluna dön», «{scene} sahnesine devam et».
- Word order is subject–object–verb, so placeholders often move: `{items} {scope}` → «{scope} {items}» («görünümde 5 uçak»).
- Units: km, m, km/sa, m/sn, dk, sn, sa, g (day), kn (knots), ft, DM (nautical miles, «deniz mili»), mil/sa. The percent sign goes before the number: «%{n}». Decimal comma in fixed text: «0,2°».
- Compass points: K, KD, D, GD, G, GB, B, KB (16-point: KKD, DKD, DGD, GGD, GGB, BGB, BKB, KKB).

## Plurals

`Intl.PluralRules('tr')` has two categories, `one` and `other`. Turkish uses the singular noun after a number («3 kamera», not «3 kameralar»), so both forms are usually the same sentence:

| Form    | Counts       | Example   |
| ------- | ------------ | --------- |
| `one`   | 1            | 1 kamera  |
| `other` | 0, 2, 1,5, … | 5 kamera  |

## Glossary

| English                                     | Türkçe                                              |
| ------------------------------------------- | --------------------------------------------------- |
| layer / data layer / Data Layers            | katman / veri katmanı / Veri Katmanları             |
| overlay (visual, detection)                 | kaplama                                             |
| feed                                        | veri akışı                                          |
| source / data source                        | kaynak / veri kaynağı                               |
| LIVE / stale / degraded / unavailable       | CANLI / eskimiş / aksıyor / kullanılamıyor          |
| SIMULATED                                   | SİMÜLE                                              |
| key / POWER UP / POWERED UP                 | anahtar / GÜÇLENDİR / GÜÇLENDİRİLDİ                 |
| Provider Settings                           | Sağlayıcı Ayarları                                  |
| globe / map / basemap / map source          | küre / harita / altlık / harita kaynağı             |
| tile                                        | karo                                                |
| aircraft / flight / military flights        | uçak / uçuş / askerî uçuşlar                        |
| vessel, ship                                | gemi                                                |
| satellite / pass / swath / reach            | uydu / geçiş / şerit / erişim                       |
| launch (rocket)                             | fırlatma                                            |
| contact / tracking / follow                 | temas / takip / takip et                            |
| installation, site                          | tesis / yer                                         |
| camera / CCTV camera                        | kamera / CCTV kamerası                              |
| earthquake / active fire / fire perimeter   | deprem / etkin yangın / yangın sınırı               |
| scene / shot / story                        | sahne / çekim / hikâye                              |
| Stories / Authoring / Context / Inspect     | Hikâyeler / Hazırlama / Bağlam / İncele             |
| Library / Data Library                      | Kitaplık / Veri Kitaplığı                           |
| briefing / panel / rail                     | brifing / panel / şerit                             |
| Dock / Pin / Pinned                         | Sabitle / Sabitle / Sabitlenenler                   |
| preset / visual preset / look               | ön ayar / görsel ön ayar / görünüm                  |
| Scope (circular viewport mask)              | nişangâh                                            |
| keyhole / KEYHOLE                           | anahtar deliği / ANAHTAR DELİĞİ                     |
| Feather / Opacity / Density / Fade / Outside | Yumuşatma / Opaklık / Yoğunluk / Solma / Dışarısı  |
| Clean UI                                    | Temiz arayüz                                        |
| Layout · Tactical · Minimal                 | Düzen · Taktik · Sade                               |
| heading / course / bearing / altitude       | yön / rota / kerteriz / irtifa                      |
| HDG / BRG / CRS / FOV / DEST / RANGE / HGT  | YÖN / KRT / ROTA / GÖRÜŞ / VARIŞ / MENZİL / YÜKS.   |
| ground speed / speed over ground            | yer hızı / yere göre hız                            |
| bridge (ship) / port / starboard            | köprüüstü / iskele / sancak                         |
| nadir / off-nadir                           | nadir / nadir dışı                                  |
| advisory (NHC/CPHC cyclone) / warning       | bülten / uyarı                                      |
| Street View (Google)                        | Street View, unchanged                              |
| Street Level (layer)                        | Sokak Düzeyi                                        |
| Recent Imagery (layer)                      | Son Uydu Görüntüleri                                |
| workflow / run                              | iş akışı / çalıştırma                               |
| Edit ▸ Runs on                              | Düzenle ▸ Çalıştığı yer                             |
| anchor / data pack / bundle (scene)         | dayanak / veri paketi / paket                       |
| SIG / NEWS / LOCAL (briefing tabs)          | SİNYAL / HABER / YEREL                              |
| NOT AN ALL-CLEAR                            | TEHLİKE YOK ANLAMINA GELMEZ                         |
| L / R (relative bearing)                    | SOL / SAĞ                                           |
| Routing: `direction\|…`                      | dative: «sola», «sağa», «hafifçe sola», «düz»       |
| Routing: `lane direction\|…`                 | adjective: «sol», «sağ», «düz giden» (+ «şeridi»)  |
| Routing: ramps and exits                    | «{direction} doğru rampaya gir / çıkıştan çık»      |
| ordinal (`{number}st` …)                    | «{number}.»                                         |
| WHOT/BHOT, Ironbow (thermal modes, palette) | unchanged                                           |
| NORAD ID / COSPAR ID                        | NORAD kimliği / COSPAR kimliği                      |
