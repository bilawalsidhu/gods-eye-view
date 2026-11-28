# God's Eye View — análise técnica e caminho para WebGPU

Clone: `bilawalsidhu/gods-eye-view` @ `41c792208` (5325 commits). Análise estática; nada foi executado.

## 1. Stack em detalhe

| Camada | O que é | Onde |
|---|---|---|
| Composição | `createApplicationScene` recebe um `RendererPlugin` (por omissão Cesium, importado dinamicamente) | `src/app/scene.js` |
| Contrato de render | 9 portas tipadas em `.d.ts`, versão `0`, 38 capacidades opcionais | `src/render/contract/` |
| Renderer Cesium | Adaptador CesiumJS ~24 000 linhas (`draw.js` sozinho 5 566) | `src/render/cesium/` |
| Renderer stub | Implementa todas as portas em memória, sem desenhar; passa a suite de conformidade | `src/render/stub/` |
| Conformidade | Checks lógicos (CI), traços de câmara gravados do Cesium (tolerância 1 mm), checks visuais por píxel | `src/render/conformance/`, `dev/conformance/` |
| Código neutro | Geodesia (`src/geo`), movimento de ícones, recessão, clustering, partes de modelos, oclusão por depth, pintor de vector tiles MapLibre — tudo sem Cesium | `src/geo`, `src/render/{motion,occlusion,vectorBase}`, `src/fleet` |
| UI | Vue 3 + Pinia + vue-i18n | `src/ui`, `src/**/*.vue` |
| Estilos visuais | CRT, NVG, FLIR/térmico, Noir, anime — **só GLSL** | `src/styles/*.js` |
| Backend | Proxies Node como middleware do Vite; MCP via stdio | `server/providers`, `server/mcp` |

## 2. Achado principal: o desacoplamento do Cesium já está feito

- `src/render/cesiumAllowList.json` = `[]` e `viewerAccessAllowList.json` = `{}`: nenhum ficheiro de produção fora de `src/render/cesium/` importa Cesium ou toca no viewer. Dois testes "catraca" (`noCesiumOutsideRender.test.mjs`, `viewerAccess.test.mjs`) impedem regressões.
- As únicas referências restantes fora do adaptador são comentários JSDoc (`@param {Cesium.Viewer}`), `src/tooling/blenderCamera.js` (ferramenta de exportação) e um worker de teste que usa `Cesium.Cartesian3` como biblioteca de matemática.
- ~150 testes importam `cesium`, mas só como biblioteca de matemática/fixtures — pode ficar como devDependency.
- `npm run qa:stub-boot` arranca **a aplicação inteira** sobre o stub (sem capacidades) e falha se algum módulo Cesium for pedido. Prova que a app corre só com o contrato.
- O contrato já prevê WebGPU: `quality.d.ts` → `backend: 'webgl1' | 'webgl2' | 'webgpu'`; `effects.d.ts` → cada estilo tem `glsl` e `wgsl?`; os checks de conformidade já trazem shaders WGSL.

> Nota: o primeiro parágrafo de `docs/RENDERER-CONTRACT.md` diz "the application still drives Cesium directly" — está desatualizado face às allow-lists vazias e ao resto do próprio documento.

**Conclusão:** trocar CesiumJS por WebGPU **não é reescrever a app**; é escrever um segundo `RendererPlugin` (`src/render/webgpu/`) que implemente as 9 portas, validado pela suite que já existe.

## 3. O contrato a implementar

| Porta | Cobre | Dificuldade em WebGPU |
|---|---|---|
| `frame` | loop render-on-demand, fases fixas, tempo de cena | Baixa |
| `camera` | pose, voos, `lookAt`, follow, controlos, eventos | Baixa–média: **reutilizar `src/render/stub/camera.js`** (matemática idêntica ao Cesium, sem Cesium); falta só o controlador de gestos |
| `globe` | base: imagery XYZ/WMTS, terreno quantized-mesh, Google Photorealistic 3D Tiles, vector base, céu/atmosfera, meteorologia, split | **Alta** — é um motor de globo completo (streaming, LOD, reprojeção de imagery sobre terreno, atmosfera) |
| `draw` | sets de ícones (GPU, com movimento), pontos, linhas (draped, depth-fail, padrões), shapes (clamped/extruded), modelos glTF (meshopt, partes, nós), quads, meshes, fields (raster shells, streamlines) | **Alta** pelo volume; WebGPU instancing ajuda muito nos ícones/pontos |
| `query` | pick, drillPick, projeção, raios, alturas, `occlusionTest` | Média: pick por ID-buffer; `occlusionTest` já tem `render/occlusion` (aceita depth texture) |
| `input` | eventos de ponteiro com pick, leases | Baixa: `render/input/router.js` é neutro |
| `effects` | estilos de ecrã, bloom, sharpen, modulação | Baixa–média: portar GLSL de `src/styles/*.js` para WGSL (campo `wgsl` já existe) |
| `credits` | atribuições | Baixa |
| `quality` | knobs, factos do dispositivo, sinais de frame | Baixa (`timestamp-query` substitui `EXT_disjoint_timer_query`) |

As capacidades são opcionais: um renderer novo pode arrancar com **zero** capacidades (como o stub) e ir ligando-as.

## 4. Opções para WebGPU

**A. Three.js `WebGPURenderer` + `3d-tiles-renderer` (NASA-AMMOS) — recomendado**
- `3d-tiles-renderer` já faz Google Photorealistic 3D Tiles, elipsoide WGS84, quantized-mesh e overlays de imagery por plugins. É o que mais encurta a porta `globe`.
- Three trata glTF (com meshopt), instancing, pós-processamento (TSL/nós compila para WGSL e cai para WebGL2 se não houver WebGPU).
- Riscos: confirmar que os plugins do `3d-tiles-renderer` que precisam (imagery overlay, quantized-mesh) funcionam com materiais de nós do `WebGPURenderer` — alguns usam `onBeforeCompile`, que não existe lá. Precisão à escala planetária: float32 apenas → render relativo ao olho/rebase de origem (o Cesium faz RTE internamente).

**B. Motor WebGPU próprio (WGSL cru)** — controlo total, mas é reimplementar streaming de tiles, LOD de terreno, atmosfera, picking e o resto dos ~24k linhas do adaptador Cesium. Só faz sentido com uma equipa dedicada.

**C. Híbrido (Cesium no globo, WebGPU por cima)** — dois contextos (WebGL + WebGPU) não partilham depth buffer; a oclusão exigiria readback. Não recomendado para render. Uso válido de WebGPU **sem trocar renderer**: compute shaders para trabalho pesado (propagação SGP4 de satélites, clustering, interpolação de movimento) — baixo risco, ganho de CPU.

**D. Fork WebGPU do CesiumJS** (`kurtyoung-dev/cesium-webgpu`, beta, não oficial) — manteria o adaptador atual quase intacto, mas ver risco R1 na secção 6.

Sobre o CesiumJS oficial: sem backend WebGPU; o roadmap de junho de 2025 lista WebGPU apenas como item de longo prazo (ver secção 6).

> A recomendação A mantém-se, mas **com uma correção importante** (secção 6, R2): a parte do `3d-tiles-renderer` que mais interessa (imagery sobre terreno) ainda não funciona em WebGPU.

## 5. Plano incremental (opção A)

1. **Esqueleto** `src/render/webgpu/plugin.js` com `{ id, create }`, contrato só no nível obrigatório, câmara reutilizada do stub. Copiar `dev/stub-app/main.js` → `dev/webgpu-app/main.js`. Critério: `checkRendererShape` vazio e a app arranca (equivalente a `qa:stub-boot`).
2. **Globo mínimo**: elipsoide + imagery XYZ (Esri/OSM, a base sem chaves). Liga `frame`, `globe.setBase`, `credits`.
3. **Draw por famílias**, uma capacidade de cada vez: pontos/ícones instanciados → linhas → shapes → modelos glTF → quads/meshes → fields. Cada família liga a sua capacidade e passa os checks `draw.*` respetivos.
4. **Query**: pick por render target de IDs; alturas por raycast nos tiles; `occlusionTest` alimentando `createDepthOcclusionTest` com a depth texture.
5. **Terreno + photoreal**: quantized-mesh, depois Google 3D Tiles (`photoreal`, `terrain`).
6. **Efeitos**: escrever `wgsl` para cada estilo em `src/styles/`.
7. **Conformidade**: harness em `src/render/webgpu/harness.js`; correr checks lógicos; gravar goldens visuais próprios (os atuais são do Cesium e servem só de referência).

Notas de CI: `qa:conformance` corre Chromium headless com WebGL por software; WebGPU headless precisa de flags (`--enable-unsafe-webgpu`, backend Vulkan/SwiftShader) e pode não estar disponível nos runners do GitHub.

## 6. Riscos aprofundados (investigação de 21/11/2026)

### R1 — Não há WebGPU no CesiumJS oficial · Probabilidade: certa · Impacto: define a estratégia
- Roadmap Cesium (jun/2025): WebGPU como "longer-term", sem data. O único produto Cesium com WebGPU é o **Cesium for Unity** (deploy WebGPU desde a v1.20, Unity 6+), que não serve aqui.
- Forks: `kurtyoung-dev/cesium-webgpu` (criado dez/2025, último push 15/11/2026, 11 estrelas, "beta") e `pp123pp/cesium-webgpu-globe` (WebGL continua por omissão, 3D Tiles adiado).
- Porque o fork é arriscado *neste* projeto: o adaptador depende de **39 campos privados do Cesium** (`src/render/cesium/internals.js`, ex.: `scene._defaultView`, `_picking._pickOffscreenView`) e de **~54 usos de GLSL interno do Cesium** (`czm_*`) em `iconSetPrimitive.js` (19), `drawModels.js` (9), `draw.js`, `starrySky.js`, `globe.js`, `drawStreamlines.js`, `drawFields.js`. Um backend WebGPU troca precisamente essas peças internas; o mais provável é ter de reescrever estes shaders em WGSL na mesma.
- **Mitigação:** não depender do Cesium para WebGPU; usar o contrato (opção A ou outra engine). Se se quiser testar o fork, fazê-lo só como experiência isolada.

### R2 — `3d-tiles-renderer` em WebGPU está incompleto · Probabilidade: alta · Impacto: alto
Confirmado no GitHub do projeto (NASA-AMMOS/3DTilesRendererJS, release mais recente v0.5.4 de 03/11/2026):
- **Issue #1380 (aberta):** `ImageOverlayPlugin` falha com `WebGPURenderer` (`NodeMaterial: Material "ShaderMaterial" is not compatible`). O mantenedor confirma que **todos os plugins com shaders próprios** — `ImageOverlayPlugin`, `TopoLinesPlugin`, `BatchedTilesPlugin`, `TilesFadePlugin` — não funcionam em WebGPU, e que não é prioridade.
- **Issue #1287 (aberta, ago/2026):** a migração para TSL está bloqueada por um problema de desempenho do three.js: alterar um nó de um material reconstrói o grafo inteiro de shader, e isso aconteceria a cada tile carregado (three.js #33821).
- O núcleo (`TilesRenderer`, tiles Google fotorrealistas) funciona em WebGPU.
- **Consequência para este projeto:** a base atual por omissão (imagery Esri sobre terreno) e o terreno quantized-mesh com imagery **dependem justamente do `ImageOverlayPlugin`**. Ou seja, o caso "sem chaves" — o mais usado — é o que não funciona hoje.
- **Mitigação, por ordem:** (a) escrever a drapagem de imagery em TSL/WGSL como plugin próprio (existe precedente: `takram-design-engineering/three-geospatial` tem um ramo WebGPU com o fade em código de utilizador); (b) começar pelo caso que funciona (Google fotorrealista) e deixar terreno+imagery para depois; (c) avaliar o novo suporte **PlayCanvas** do `3d-tiles-renderer` (adicionado out–nov/2026; PlayCanvas tem backend WebGPU) — não verifiquei que plugins cobre.

### R3 — Precisão numérica à escala planetária · Probabilidade: alta · Impacto: alto (jitter visível)
- WebGPU/WGSL não tem `f64`. Coordenadas ECEF (~6,4×10⁶ m) em float32 têm resolução de ~0,5 m: ícones e modelos "saltam".
- O Cesium resolve isto internamente e o adaptador depende disso: `czm_modelViewRelativeToEye` (ícones na GPU), `positionHigh/positionLow` + `czm_translateRelativeToEye` (modulação de ecrã), depth logarítmico (`sceneOcclusionProbe.js`, `iconSetPrimitive.js`, `starrySky.js`).
- three.js: o `WebGPURenderer` **deixou de pré-multiplicar as matrizes modelo×vista em CPU**; com Google 3D Tiles isso dá tiles a "encaixar" em coordenadas arredondadas (3DTilesRendererJS #1245). Solução: `WebGPURenderer.highPrecision = true` ou `ReorientationPlugin`. O `logarithmicDepthBuffer` existe no `WebGPURenderer`; há relatos de custo de desempenho em cenas grandes.
- **Mitigação:** desenhar tudo relativo ao olho (RTE) desde o início: posições divididas em high/low (dois float32) nos buffers de instâncias, subtração no shader; `highPrecision` ligado; depth reverso ou logarítmico. A suite de conformidade tem tolerância de 1 mm nas poses de câmara — a câmara pode ser calculada em float64 na CPU (como faz o stub), mas o desenho tem de usar RTE.

### R4 — Shaders a portar para WGSL · Probabilidade: certa · Impacto: médio (trabalho, não bloqueio)
- **Estilos da app** (sem `czm_`, portáveis diretamente): `thermal.js` (342 linhas), `surveillance.js` (281), `retro.js` (180), `anime.js` (72), `noir.js` (59), `styleStages.js` (50), mais `cockpitCloudEffects.js` (616), `layers/streetLevel/panorama.js` (245), `ui/visualPresets.js` (157). Nenhum tem versão `wgsl` hoje, embora o contrato já a preveja.
- **Shaders do adaptador** (dependentes do Cesium): reescrever do zero no novo renderer (ver R1).
- Se se usar three.js, o caminho natural é TSL (que gera WGSL e GLSL) em vez de WGSL cru — mas TSL tem o problema de reconstrução descrito em R2. Para os estilos de ecrã inteiro (pós-processamento, um material fixo) esse problema não se aplica.
- **Mitigação:** começar pelos estilos — são isolados, pequenos e já têm checks de conformidade (`effects.*`, que até trazem exemplos WGSL).

### R5 — Suporte dos browsers · Probabilidade: média · Impacto: médio
- Chrome/Edge: Windows, macOS, ChromeOS; Android 12+ (Chrome 121, GPUs Qualcomm/ARM). **Linux: ainda não oficial** no Chromium.
- Safari 26: macOS, iOS, iPadOS, visionOS (set/2025).
- Firefox: Windows (141), macOS ARM (145). Linux, Android e Macs Intel em curso (pré-release em ago/2026).
- Relevante porque o projeto distribui-se via Pinokio/Docker e muitos utilizadores correm em Linux.
- **Mitigação:** manter o Cesium como renderer por omissão e escolher WebGPU por deteção (`navigator.gpu?.requestAdapter()`), ou usar o fallback WebGL2 do `WebGPURenderer` do three.js (os shaders TSL compilam para os dois).

### R6 — CI e testes visuais sem GPU · Probabilidade: média · Impacto: médio
- Hoje: `ubuntu-latest` sem GPU; `qa:conformance` e `qa:street-level` correm Chromium com `--use-gl=angle --use-angle=swiftshader` (WebGL por software).
- WebGPU por software é possível via SwiftShader/Vulkan: `--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader --disable-vulkan-surface` (receita usada no CI do Emscripten; `--use-webgpu-adapter` está documentado no Dawn). Não confirmei especificamente no `ubuntu-latest`.
- Ressalva reportada: em headless, **capturas de ecrã do canvas WebGPU saem em branco**; é preciso ler os píxeis por readback. Isto afeta diretamente os checks visuais (`capture()`/`readPixels()` do contrato) — o renderer WebGPU terá de implementar `readPixels` com `copyTextureToBuffer` em vez de depender de screenshots.
- O próprio projeto já avisa que o SwiftShader desenha diferente da GPU (linha com brilho); os goldens visuais terão de ser gravados por renderer e por backend.
- **Mitigação:** correr os checks lógicos (não dependem de píxeis) em CI desde o dia 1; checks visuais em GPU real (runner self-hosted ou manual via `/dev/conformance/`).

### R7 — Âmbito/volume · Probabilidade: certa · Impacto: alto
- O adaptador Cesium tem ~24 000 linhas e implementa 38 capacidades; a suite de checks tem ~7 500 linhas (`checks/ports.js` 6 494 + `camera.js` 993).
- Partes que o Cesium dá "de borla" e um renderer novo tem de fazer: atmosfera/céu/nevoeiro, picking com drillPick, alturas e raycast sobre tiles, ícones na GPU com movimento e recessão, linhas draped/depth-fail, shapes clamped, imagery temporizada (vídeo por tile), atribuições.
- **Mitigação:** usar as capacidades como plano de entregas (zero capacidades primeiro, como o stub; depois uma família de cada vez) e manter o Cesium como default até haver paridade nas camadas principais.

### Resumo

| # | Risco | Prob. | Impacto | Bloqueia? |
|---|---|---|---|---|
| R1 | Sem WebGPU no Cesium oficial | Certa | Alto | Sim, para a via "trocar o backend do Cesium" |
| R2 | Plugins de imagery/terreno do 3d-tiles-renderer não funcionam em WebGPU | Alta | Alto | Parcialmente (base sem chaves) |
| R3 | Precisão float32 | Alta | Alto | Não, se RTE for desenhado desde o início |
| R4 | Portar shaders | Certa | Médio | Não |
| R5 | Linux/Firefox sem WebGPU estável | Média | Médio | Não, com fallback |
| R6 | CI sem GPU, screenshots em branco | Média | Médio | Não, com readback |
| R7 | Volume (~24k linhas, 38 capacidades) | Certa | Alto | Não, é esforço |

**Primeiro passo de menor risco:** uma prova de conceito curta que teste R2 e R3 juntos — `WebGPURenderer` + `TilesRenderer` com Google 3D Tiles e `highPrecision`, mais um set de ícones instanciados em RTE, ligados ao contrato no nível obrigatório. Se isso funcionar sem jitter, o resto é volume de trabalho, não incerteza técnica.

### Fontes
- Cesium: [roadmap jun/2025](https://cesium.com/blog/2025/06/23/cesium-roadmap-for-bridging-the-built-and-natural-environment/), [Cesium for Unity Web](https://cesium.com/blog/2026/03/16/introducing-cesium-for-unity-web/), [fórum](https://community.cesium.com/t/is-there-a-plan-to-support-webgpu/23381), [kurtyoung-dev/cesium-webgpu](https://github.com/kurtyoung-dev/cesium-webgpu), [pp123pp/cesium-webgpu-globe](https://github.com/pp123pp/cesium-webgpu-globe)
- 3DTilesRendererJS: [#1380](https://github.com/NASA-AMMOS/3DTilesRendererJS/issues/1380), [#1287](https://github.com/NASA-AMMOS/3DTilesRendererJS/issues/1287), [#1245](https://github.com/NASA-AMMOS/3DTilesRendererJS/issues/1245)
- Browsers: [web.dev — WebGPU nos principais browsers](https://web.dev/blog/webgpu-supported-major-browsers), [Wikipedia — WebGPU](https://en.wikipedia.org/wiki/WebGPU)
- CI: [Chrome — WebGPU em headless](https://developer.chrome.com/blog/supercharge-web-ai-testing), [agent-browser — WebGPU](https://agent-browser.dev/webgpu), [Dawn CTS README](https://dawn.googlesource.com/dawn/+show/main/webgpu-cts/README.md), [Chromium — SwiftShader](https://chromium.googlesource.com/chromium/src/+/798e59c5275d4131797e8ea2e96e6c6000256b58/docs/gpu/swiftshader.md)
- three.js: [logarithmicDepthBuffer em WebGPU](https://discourse.threejs.org/t/webgpurender-with-logarithmicdepthbuffer-is-not-work/68852/3), [custo do log depth](https://discourse.threejs.org/t/beware-of-logarithmic-depth-buffer-it-can-degrade-scene-performance/88495)

## 7. Ficheiros a ler primeiro

- `docs/RENDERER-CONTRACT.md`, `docs/CODE-BOUNDARIES.md`
- `src/render/contract/*.d.ts` (começar por `renderer.d.ts`, `globe.d.ts`, `draw.d.ts`)
- `src/render/stub/index.js` (2 233 linhas — o "esqueleto" mais próximo de um renderer novo)
- `src/render/cesium/plugin.js`, `appRenderer.js`, `ports.js` (como o Cesium encaixa)
- `src/app/scene.js` (`loadDefaultRenderer`)

## 8. Prova de conceito (21/11/2026)

Código em `dev/webgpu-poc/` (fora do contrato, só para medir R2 e R3). Dependências novas em `devDependencies`: `three@0.187.0`, `3d-tiles-renderer@0.5.4`.

- `npm run dev` → `http://localhost:5173/dev/webgpu-poc/?key=<GOOGLE_MAPS_API_KEY>`; sem `?key` desenha um elipsoide simples; `?forceWebGL=1` usa o backend WebGL2 do mesmo renderer; tecla **N** alterna ícones RTE (verde) / float32 simples (vermelho).
- 20 400 ícones instanciados em billboard (grelha 20×20 com 2 m de espaçamento em Lisboa + 20 000 pelo globo), posição em float64 partida em dois float32 (`rte.js`), subtração da câmara no shader TSL.
- `node dev/webgpu-poc/rte.check.mjs`: erro máximo RTE **0,02 mm** vs **28,8 cm** em float32 simples (pontos a 1 m – 2 km da câmara).

Resultado no browser embutido (Chromium, Windows): backend **WebGPU** ativo, shader TSL compila, a grelha RTE sai regular e a float32 sai visivelmente irregular a 60 m de altura. Com `?forceWebGL=1` o mesmo shader TSL corre em WebGL2 sem alterações.

Por verificar: tiles Google (sem chave neste clone), fps reais (o painel estava em segundo plano) e jitter dos tiles com `highPrecision` em movimento.

### 8.1 Base sem chaves (sem custos) em WebGPU — teste de 23/11/2026

A base gratuita da app não vem do Cesium: é Esri World Imagery (`src/maps/attribution.js`) sobre terreno quantized-mesh do Re:Earth (`src/maps/keylessTerrain.js`). A PoC passou a usar a mesma base quando não há `?key`.

| Modo (`?globe=`) | Como | WebGPU | `forceWebGL` |
|---|---|---|---|
| `surface` | `GeneratedSurfacePlugin` com a textura Esri aplicada ao material | ✅ imagens visíveis, 60 fps | não testado |
| `surface-overlay` | a mesma superfície, imagens drapeadas pelo `ImageOverlayPlugin` | ❌ em branco, `NodeBuilder: Material "ShaderMaterial" is not compatible` | ❌ em branco |
| `keyless` (omissão) | `QuantizedMeshPlugin` (Re:Earth) + `ImageOverlayPlugin` | não testável aqui: a firewall da rede (FortiGate) interceta `terrain.reearth.land` com CA não confiável | — |

Conclusões:
- Confirma-se a issue #1380: o `ImageOverlayPlugin` não funciona no `WebGPURenderer`, **nem com o backend WebGL2 dele** (`onBeforeCompile` só existe no `WebGLRenderer` clássico). O recurso a WebGL2 dentro do mesmo renderer não resolve a drapagem.
- Imagens sem terreno funcionam já (globo 2D gratuito, equivalente ao "🟢 Nothing" da app sem relevo).
- Para terreno + imagens sem custos é preciso escrever a drapagem em TSL: material por tile com a textura Esri e UVs calculados da posição cartográfica. É o primeiro trabalho a orçamentar.

### 8.2 Drapeamento próprio em TSL — 23/11/2026

`dev/webgpu-poc/drape.js` (≈150 linhas) + `mercator.js` (auto-teste `node dev/webgpu-poc/mercator.check.mjs`) substitui o `ImageOverlayPlugin` sem depender de `onBeforeCompile`:

- em cada `load-model`, calcula lon/lat de cada vértice (atributo `geo`) e os limites do tile;
- escolhe o zoom XYZ e compõe as imagens Esri que cobrem o tile num canvas (até 4×4);
- o fragment shader TSL passa lon/lat a Mercator e amostra a textura; limites e textura são uniforms, por isso todos os tiles partilham o mesmo grafo de shader (evita o problema da #1287);
- `dispose-model` cancela pedidos e liberta textura e material.

| Modo | WebGPU | `forceWebGL` |
|---|---|---|
| `?globe=surface-drape` (superfície gerada + drape.js) | ✅ imagens Esri alinhadas com a grelha RTE em Lisboa, sem erros | ✅ |
| `keyless` (Re:Earth + drape.js, por omissão sem `?key`) | por testar: firewall bloqueia `terrain.reearth.land` | — |

Custo por frame medido: `render` 1–5 ms, `tiles.update` < 1 ms (os fps reportados, 1–2, vêm do browser embutido a estrangular a página; o modo `surface` sem drape caiu para o mesmo valor no mesmo estado).

Limites conhecidos (comentados no código como `shortcut:`):
- a resolução das imagens segue o nível de detalhe da geometria do tile (máx. 4×4 tiles de imagem por tile); a 60 m vê-se a imagem a ~z17. O `ImageOverlayPlugin` resolve isto dividindo tiles (`enableTileSplitting`); falta o equivalente.
- assume `tiles.group` sem transformação (ECEF); lon/lat em float32 no fragmento (~0,6 m), suficiente para imagem mas não para medição.
- uma textura por tile, sem atlas partilhado.
- pedidos de imagem: no máximo 12 em simultâneo (`limiter.js`, auto-teste `limiter.check.mjs`) e até 3 novas tentativas para erros de rede, 429 e 5xx. Sem isto, zoom e arrasto rápidos geravam rajadas que acabavam em `Failed to fetch` em URLs válidos: tiles cinzentos (falharam todas as imagens) ou com quadrados pretos (falharam algumas; o canvas ficava transparente, agora é preenchido a cinzento).
- cache em memória por URL (`blobCache.js`, auto-teste `blobCache.check.mjs`): blobs comprimidos em LRU (2000 ≈ 30 MB), pedidos em curso partilhados entre tiles vizinhos, abortados só quando nenhum tile os quer. Na mesma sequência de zoom/arrasto: 6 929 imagens pedidas, **3 162 à rede** (−54 %); 3 300 partilharam um pedido em curso e 467 vieram da cache. Nada é persistido: o HTTP cache do browser já guarda 1 dia (`Cache-Control: max-age=86400` da Esri) e os termos da Esri/Google não permitem cache offline.

## 9. A app inteira em WebGPU — passo 1 (24/11/2026)

`http://localhost:5173/?renderer=webgpu` arranca a aplicação completa com `src/render/webgpu/index.js` em vez do Cesium (escolha em `src/main.js`; sem o parâmetro tudo fica como antes).

Desenho: o renderer **stub** mantém toda a lógica do contrato (câmara e voos, draw sets, picks, input no canvas, passos do frame) e o `WebGPURenderer` do three.js desenha no mesmo canvas, a cada frame, a partir de `camera.pose()`. Nível obrigatório apenas (nenhuma capacidade).

Funciona: arranque sem erros da app, UI, globo em WebGPU (Google 3D Tiles com chave; sem chave terreno Re:Earth + Esri por `drape.js`, ou Esri sobre o elipsoide quando o terreno está inacessível), pesquisa e voo da câmara (ex.: "Lisbon" → Praça do Comércio a 143 m). `npm run check:boundaries` e os testes do render/stub passam; `drape`/`mercator`/`limiter`/`blobCache` passaram para `src/render/webgpu/` com testes `*.test.mjs`.

Falta, por ordem de impacto no "funciona como antes":
1. ~~Controlos de câmara~~ — feito (24/11): `GlobeControls` do 3d-tiles-renderer na câmara three.js, ligado à câmara do contrato por `src/render/webgpu/cameraBridge.js` (+ teste). Quem mexeu ganha: um voo/`setView` da app é copiado para a câmara three.js; um gesto do utilizador é enviado com `setView` (direção e up exatos). Os gestos só correm com input real (ponteiro em baixo ou até 1,5 s depois da última roda/ponteiro); antes disso os ajustes por frame do `GlobeControls` cancelavam o voo de arranque e a app ficava no ecrã de carregamento. Respeita `controls.enabled` (suspensões); ainda não mapeia `enableTilt/Rotate/Zoom`, `min/maxDistance`, `pitchRange`, `coast`.
2. ~~Draw sets~~ — parcialmente feito (26/11): `src/render/webgpu/drawSets.js` lê os conjuntos do stub em cada frame.
   - **Ícones e pontos**: uma só malha instanciada em RTE para todos, tamanho em px CSS, `scaleByDistance`/`fadeByDistance`/`displayRange`, rotação por rumo (`rotationMode: 'course'`), `pixelOffset`/`anchor`, imagens num atlas (`iconAtlas.js`: URL, SVG, blob, canvas, atlas nomeado), escondidos atrás da Terra (`drawMath.js` + teste). Os atributos por instância vão num único buffer intercalado — o WebGPU só aceita 8 vertex buffers por pipeline e com 9 o frame inteiro falhava.
   - **Linhas**: uma `THREE.Line` por item, relativa ao 1.º ponto, refeita quando o item muda.
   - Testado: Live Flights (avião SVG orientado pelo rumo) e Satellites (pontos e anel), sem erros na consola.
   - **Formas** (26/11): `src/render/webgpu/shapes.js` (+ teste) gera polígonos (com buracos e altura por posição), elipses, retângulos (rodados) e paredes; arestas densificadas a 0,25° para seguirem a curvatura, triangulação earcut no plano tangente, extrusão com faces laterais, contorno por anel, `animate` (pulso de alfa). As formas coladas ao chão são desenhadas por cima (sem teste de profundidade, o recurso `overlay` do contrato) e escondidas atrás da Terra pelo centro. Testado com os sismos (elipses translúcidas). Falta: preenchimento com imagem, `lit`, contorno com largura.
   - **Animação** (26/11): o renderer passa a oferecer `motionSegments` e `courseGlide`; a camada de voos envia então arcos (`arc`) e os ícones de relógio `live` são posicionados e orientados em cada frame com `iconPosition`/`iconCourse` (`src/render/motion/iconMotion.js`, o mesmo código do contrato) sobre `Date.now() − delayMs`, o relógio com que a camada planeia. Medido: 5 833 de 6 112 aviões dentro da janela do arco; um avião a 192 m/s andou 405 m em 2 s. O relógio do stub (picks) passou a avançar pelo relógio real (até 4 passos de 60 Hz por frame, recupera depois de pausas); com o painel do browser estrangulado ficou ~36 s atrás — afeta só onde caem os cliques, não o desenho.
   - Falta: linhas largas/estilos (só 1 px sólido), linhas `inertial` (órbitas) no referencial certo, relógio `scene` com posição própria (usa o do stub), `drawOrder`/`blend`, clustering e `recede`.
3. **Porta do globo**: imagery/base/terrain da app ainda ignorados (o renderer escolhe a base sozinho).
4. Capacidades (`photoreal`, `terrain`, `models`, `styles`, `bloom`…).
5. ~~Suite de conformidade~~ — parte visual feita (26/11). A página `dev/conformance/` passou a ter o renderer `webgpu (three.js)`: desenha as cenas de referência (`src/render/conformance/scenes.js`) e compara-as píxel a píxel com as imagens gravadas no Cesium (limite: ≤ 2 píxeis sólidos e ≤ 250 não desculpados). Para isso o plugin aceita `bare: true` (globo vazio da cor de base do Cesium, nada carregado) e passou a ter `capture` (o que está desenhado, copiado no mesmo frame) e `whenSettled` (stub + imagens do atlas + 3 frames).

   | Vista | Início (sólidos) | Agora (sólidos / não desculpados) | Resultado |
   | --- | ---: | ---: | --- |
   | shapes-top | 13 819 | 0 / 168 | passa |
   | shapes-lit-tilted | 7 611 | 0 / 1 | passa |
   | city-orbit | 93 | 1 / 89 | passa |
   | icons-top | 10 239 | 13 / 318 | quase |
   | points-top | 4 648 | 11 / 105 | quase |
   | shapes-tilted | 13 548 | 26 / 170 | quase |
   | city-city | 11 932 | 36 / 144 | falha: alguns ícones de veículos junto aos edifícios |
   | city-street | 184 573 | 0 / 3 | passa (desde as linhas largas) |
   | icons-tilted | 10 026 | 439 / 1 248 | falha: ângulo das setas por rumo (causa por apurar) |
   | lines-top | 8 476 | 5 / 104 | quase: pontas de uma linha, sub-píxel |
   | lines-tilted | 6 730 | 0 / 195 | passa (desde as linhas largas) |
   | models, quads, meshes, fields | — | — | não corridas (capacidades não oferecidas) |

   Erros reais encontrados e corrigidos:
   - **Cores e mistura**: cores sRGB tratadas como lineares (tudo desbotado), e o three.js mistura translúcidos em luz linear num alvo intermédio, ao contrário do Cesium. A vista passou a trabalhar em valores sRGB de ponta a ponta (`outputColorSpace` linear, texturas `NoColorSpace`, incluindo as dos tiles Google e do drape): mistura igual à do Cesium e menos um passo por frame. Verificado na app: imagem Esri com as cores de antes.
   - **Contornos**: `THREE.LineLoop` não existe no WebGPU (erro na consola, nada desenhado); passou a `Line` fechada.
   - **Elipses**: o Cesium (`EllipseGeometry`, nas referências) roda o eixo maior a partir de **leste**; o texto do contrato diz norte. Segue-se o Cesium; a discrepância fica no contrato (o contorno drapeado do próprio Cesium, `draw.js` ~l. 4340, usa norte).
   - **Profundidade**: ícones e pontos passaram a ter teste de profundidade (dois meshes: com teste e com `disableDepthTest` dentro da distância), e os preenchimentos opacos não colados ao chão escrevem profundidade: os edifícios voltam a esconder veículos e sensores.
   - **`lit`**: as formas extrudidas (por omissão) são sombreadas como no Cesium (`czm_phong`: duas luzes fixas no olho, de frente e de cima, sobre metade da cor como ambiente; não usa o sol).
   - **Pontos**: `outlineColor`/`outlineWidth` desenhados no shader (o disco interior mantém `pixelSize`).
   - **Ordem**: billboards opacos por cima dos translúcidos, como os dois passes do Cesium.

   **Linhas largas e estilos** (28/11): `src/render/webgpu/lines.js` (+ teste) desenha cada segmento como um quad que o vertex shader alarga para `widthPx` no ecrã (cortado no plano near), com `st` como o Cesium (s ao longo da linha toda, t na largura); os estilos são os materiais do Cesium em TSL: contorno por dentro da largura (`PolylineOutline`), `glow` (com `taper`), `dash` (em píxeis de janela no ângulo quantizado a 45°, padrão de 16 bits) e `arrow` (eixo 30 %, ponta de 10 px), com o `czm_antialias` do contorno e da seta. Como no Cesium, as linhas opacas escrevem profundidade e desenham-se pela ordem do conjunto (empates para a mais recente).
   - **Globo e profundidade**: o Cesium não testa os itens contra o globo (`depthTestAgainstTerrain` desligado, também na app); só o "depth plane" esconde o que está atrás da Terra. O renderer faz o mesmo: globo base (vazio ou terreno sem chave) numa cena própria, profundidade limpa, esfera só de profundidade no raio polar, depois os itens. Os tiles Google (primitivas no Cesium) continuam a esconder itens. Sem isto, o chão escondia a metade de baixo das linhas largas em vistas inclinadas. Verificado na app: Lisboa inclinada com terreno e imagem, sem erros na consola.
   - Ainda como linha sólida: `pattern`, `flow`, `split`, `depthFail`, `segmentColors`/`segmentShow`, `revealFraction`; juntas sem esquadria (entalhe nas curvas de linhas largas).

   **Cliques** (28/11): o stub não ouve o DOM (só `testing.pointer`), por isso os cliques do utilizador não chegavam à porta de input. `src/render/webgpu/domInput.js` passa os eventos de ponteiro do canvas (`down`/`move`/`up`/`click`/`dblclick`/`wheel`, com botão e modificadores; clique = largar a menos de 5 px, como o Cesium). Verificado: clicar num avião abre o cartão do voo (indicativo, altitude, velocidade, companhia, origem → destino) e a trajetória. Falta `pinch`.

   Não feito: a suite lógica (`runLogic`) contra este renderer — a lógica é a do stub, que já a corre; só `capture`/`whenSettled` são novos. Testada a rotação por rumo em perspetiva: piorou (439 → 475), ficou a ortográfica.
