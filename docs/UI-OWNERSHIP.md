# Application UI ownership

The standalone entry composes the UI with the application's layer, terrain,
navigation and rendering operations. `src/ui/applicationShell.js` receives those
instances, constructs and assembles the controls, connects their explicit inputs
and coordinates shutdown. Panel layout scheduling, loading notices, recording
presentation and DOM lookup have focused owners. The ordinary control snapshot
includes the current 3D model toggle and mode. `shellFacade.js` preserves the
methods used by layers, scene playback and voice. It delegates; new behavior
belongs with its owner. There is one application per page.

| Owner | Responsibility |
| --- | --- |
| `navigationController.js` | Navigation generation, tracking release and camera authority |
| `locationNavigation.js` | Destination lookup/selection, orbit, world jumps and globe-reset completion |
| `cockpitCoordinator.js` | Cockpit entry/rollback, readouts and the single Display portal |
| `visualSettings.js` | Effects, detection overrides, visual restoration and render-loop lifetime |
| `panelChrome.js` | Disclosure, docking, layout and Cockpit panel restoration |
| `panelNavigation.js` | Desktop panel rails: each side's offered panels and the open one |
| `aircraftDisplay.js` | Shared commercial/military 3D display preferences and controls |
| `layerBindings.js` | Data-manager attachment, selected-tracker adoption and camera-entry listeners |
| `displayBindings.js` | Keyboard/display subscriptions and frame-rate monitor lifetime |
| `shareRestoration.js` | Initial share/layer restoration and cancellation |
| `shellFeedback.js` | Loading feedback, notices and toast lifetime |
| `sceneControls.js` | Scene prompts, panel listeners, shot rows, playback and recording presentation, keyboard cancellation |
| `cockpitDisplayPortal.js` | Display groups inside Cockpit: anchors, focus and scroll restoration, their listeners |
| `contextControls.js` | Contacts state, entry/exit transactions, layer snapshots and restoration, and Clear Selected Layers |
| `cctvControls.js` | CCTV panel interaction and presentation; frame loading and status (`cctvFrames.js`) and calibration editing (`cctvCalibration.js`) are separate |
| `radioControls.js` | Radio panel, compact controls and tuner; tuner calculations are pure (`radioTunerModel.js`) |
| `locationControls.js` | City/POI rows, search and reset bindings, location readouts and the orbit indicator |
| `locationSearch.js` | One lookup at a time: cancels superseded searches, checks camera authority before flight and results |
| `layerPanel.js` | Renderer-free layer rows, feed feedback, counts, focus-preserving chips and toggle listeners |
| `mapSourceControls.js` | Map Source chips, source-state subscriptions and selection feedback; loading stays with the map controller |
| `visualEffects.js` | Effect styles, crossfades, bloom and sharpen, defined on the renderer's effects port; no DOM |
| `spaceMissionsControls.js` | Connects the launches layer to the Space Missions panel and store |
| `smartLayersPresenter.js` | Smart Layers switch store, row `AUTO` chips and settled action toast with Undo |

**Shared control CSS.** Shared styles own ordinary control surfaces and
interaction states; feature CSS owns surrounding layout and context-specific
sizing. `style.css` imports component styles in their original cascade order.
CCTV's calibration editor width lives in `ui/styles/cctv.css`, while the shared
inline field variant owns only density and spinner treatment. Radio supplies its
field palette and disabled opacity through the `--gev-field-*` variables and
keeps compact typography and arrow space locally.

Owners that present UI do so through Vue: they publish plain view objects to a
Pinia store in `src/ui/stores/`, views in `src/ui/views/` render them, and user
actions return through the handlers the owner connects to that store. See
[Building UI](../CONTRIBUTING.md#building-ui).

Owners receive named services, elements, operations and readers, never the
application shell itself. Readers resolve a replaceable collaborator at use
time; operations cross an ownership boundary without copying its state, and
the facade exposes existing properties as delegates rather than duplicate
state. Clear Selected Layers shares the Context owner, so an older restore
cannot replay over a newer Clear action. Space Missions is an ordinary layer
outside the Context owner.

Shutdown has two phases. First revoke input, listeners, queued presentation,
deferred navigation, camera-entry listeners, lookups, timers and rendering
work, and settle pending globe resets; Scene controls stop at once. Then await
Context restoration, which keeps its compensation and latest-intent rules,
release sensor overrides while the manager is still attached, detach layer
services and destroy scene resources; final Cockpit camera and portal cleanup
follows layer restoration. Destroying VisualEffects removes its styles and
turns bloom and sharpen off, and the renderer restores the scene's bloom
configuration when it goes. Late callbacks cannot acquire the camera, late
completions never repaint removed or superseded presentation, and retained
Cockpit actions cannot restart a disposed controller. Manager replacement
also releases subscriptions and the previous Directions module even if the
replacement does not provide a Directions layer.

Source-contract tests follow both sides of delegated wiring. Lifecycle tests
exercise pending reset cancellation, stale camera callbacks, replacement and
idempotent teardown. Browser acceptance covers the composed application, including
share restoration, scene commands, navigation, Cockpit, display and voice.
