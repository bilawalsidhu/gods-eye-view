# PS1 — God's Eye View Workspace

A repository containing the God's Eye View geospatial application: a browser-based globe that brings public aircraft, vessel, satellite and environmental data into an interactive interface.

**Provenance:** the source manifest and original documentation identify [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) by **Bilawal Sidhu**, with upstream maintainers **Bilawal Sidhu and Sameh Khamis at Halfpixel**. This repository should be presented with that attribution. Repository ownership alone does not establish original authorship or a specific contribution.

## The problem

Public spatial signals are spread across different feeds and interfaces. The upstream application combines those layers in one globe so users can move between a global overview and a selected asset or location.

## Capabilities in the codebase

- Cesium-based 3D globe and configurable imagery.
- Separate data layers for aircraft, ships, satellites and environmental signals.
- Camera tracking, scene direction and shareable view state.
- Visual styles and screen-space overlays.
- Optional voice interaction and provider integrations.
- Setup diagnostics, unit tests and browser QA scripts.

Data availability depends on provider access and configuration. Some visual elements, such as road traffic, are simulated rather than measurements of individual vehicles.

## Tech stack

| Technology | Responsibility |
| --- | --- |
| JavaScript modules and Vite | Application and local development server |
| Cesium | Globe rendering and geospatial scene |
| satellite.js | Orbital calculations |
| Vector-tile, PBF and MGRS libraries | Spatial formats and coordinates |
| Node.js | Development tools and tests |
| Puppeteer and Sharp | Browser QA and image tooling |

## Run this repository locally

The manifest supports **Node.js 24.14+ within 24.x, or Node.js 26.x**.

```sh
git clone https://github.com/Uday-deshmukh1/PS1.git
cd PS1
npm ci
npm run doctor
npm run dev
```

The existing setup documentation uses `http://localhost:4173`; follow the URL printed by the development server.

The application can start with keyless providers. Optional integrations are configured through its provider settings and environment configuration. Read [.env.example](.env.example), [SECURITY.md](SECURITY.md) and [DATA_SOURCES.md](DATA_SOURCES.md) before configuring external services.

## Repository guide

| Path | Responsibility |
| --- | --- |
| [src/](src/) | Application modules, layers and rendering |
| [scripts/](scripts/) | Setup, unit-test runner and QA tools |
| [config/](config/) | Data-source configuration |
| [public/](public/) | Static assets |
| [pinokio/](pinokio/) | Desktop launcher integration |
| [tools/](tools/) | Supporting capture and rendering utilities |
| [docs/CURRENT-STATE.md](docs/CURRENT-STATE.md) | Detailed runtime reference |
| [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) | Known limitations |
| [docs/PERFORMANCE.md](docs/PERFORMANCE.md) | Recorded performance context |

## Development checks

```sh
npm test
npm run build
```

See [TESTING.md](TESTING.md) for broader checks and [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidance. Some contract tests inspect source text, including comment delimiters, in addition to executing behavior. Preserve those markers and JSDoc type annotations when editing source; deleting them can break checks even if the runtime syntax is unchanged.

## Contribution context

When discussing this repository in a portfolio or interview, distinguish the upstream architecture from your own changes. Link specific commits or pull requests for any claimed modification, describe the problem addressed and include the checks performed. No personal feature or authorship claims are added here without that evidence.

## Scope, attribution and license

This is exploratory software. Public and third-party data can be delayed, incomplete, modelled or inaccurate; it is not intended for navigation or emergency operations.

The application is distributed under [LICENSE](LICENSE). Datasets and media retain their own terms; consult [DATA_SOURCES.md](DATA_SOURCES.md) and [media provenance](docs/media/README.md). Upstream announcements and project history are available in the [original repository](https://github.com/bilawalsidhu/gods-eye-view).
