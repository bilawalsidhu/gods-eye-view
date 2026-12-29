import { followedOf } from '../data/followed.js';
import { nextTick } from 'vue';
import { CockpitViewController, CockpitDisplayPortal } from './cockpit.js';
import {
  COCKPIT_AIRCRAFT_LAYER_IDS,
  entryAllowed,
} from '../contextModePolicy.js';
import { cockpitSubjectProviders } from '../cockpitSubjectProviders.js';
import {
  AWARENESS_MAX_FLIGHT_SEARCH_RADIUS_M,
  AWARENESS_RADIUS_M,
  aircraftClassMatches,
  formatAwarenessLabel,
} from '../data/militaryAwarenessEngine.js';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { findCamera } from '../render/rendererOf.js';
import { enterCockpitWithTracking } from '../cockpitTracking.js';
import { cockpitVisionModeForStyle } from '../cockpitVisionPolicy.js';
import { readEntityRecord } from '../data/entityRecords.js';

/** Own Cockpit entry/rollback, readouts and the single Display portal. */
export class CockpitCoordinator {
  constructor({
    viewer,
    cockpitStore,
    services,
    elements,
    operations,
    readDataManager,
    readContext,
    readActiveStyle,
    readUtilityDisclosureOpen,
    enterPanels,
    exitPanels,
  }) {
    Object.assign(
      this,
      {
        viewer,
        services,
        readDataManager,
        readContext,
        readActiveStyle,
        readUtilityDisclosureOpen,
        enterPanels,
        exitPanels,
      },
      elements,
      operations,
    );
    const {
      flightsLayer,
      militaryFlightsLayer,
      aisLiveVesselsLayer,
      satellitesLayer,
      militaryInstallationsLayer,
      isTr3b,
      isMilitaryIcao,
      toggleTr3b,
      militaryAwarenessLayer,
      cachedGroundFloor,
      cachedMeshFloor,
      GROUND_FLOOR_LIFT_M,
      meshFloorPreferred,
      warmGroundFloor,
      sampleMeshFloorCells,
      trackedEntityDrawn,
      holdContinuousRender,
      releaseContinuousRender,
      fetchRegionalBrief,
      regionalDistanceM,
      weatherCodeLabel,
      acquireOrbitImagery,
      cockpitSubjects,
      chartSources,
    } = services;
    this._cockpitDisplayPortal = null;
    this._cockpitEntryOrigin = null;
    // The application's own subjects (services.cockpitSubjects), checked once.
    const subjectProviders = cockpitSubjectProviders(cockpitSubjects ?? []);
    this.cockpitView = new CockpitViewController(viewer, {
      services: {
        flightsLayer,
        militaryFlightsLayer,
        aisLiveVesselsLayer,
        satellitesLayer,
        militaryInstallationsLayer,
        isTr3b,
        isMilitaryIcao,
        toggleTr3b,
        militaryAwarenessLayer,
        formatAwarenessLabel,
        // The Contact card's airline list reads the awareness window.
        AWARENESS_RADIUS_M,
        cachedGroundFloor,
        cachedMeshFloor,
        GROUND_FLOOR_LIFT_M,
        meshFloorPreferred,
        warmGroundFloor,
        sampleMeshFloorCells,
        trackedEntityDrawn,
        holdContinuousRender,
        releaseContinuousRender,
        fetchRegionalBrief,
        regionalDistanceM,
        weatherCodeLabel,
        acquireOrbitImagery,
        // The Contact card and Live Signals say which feeds are off.
        isLayerEnabled: (layerId) => this._isLayerEnabled(layerId),
        // The bridge radar's chart: its tile fetchers, whether Sea Marks is
        // on and which cables the Submarine Cables layer loaded, whatever its
        // source.
        chartSources,
        chartLayers: () => ({
          seaMarks: this._isLayerEnabled('sea-marks'),
          cables:
            this._dataManager?.layers
              ?.get?.('telegeography-submarine-cables')
              ?.module?.loadedCables?.() ?? null,
        }),
      },
      onVisionChange: (mode, active, options) =>
        this._setCockpitVision(mode, active, options),
      getInitialVisionMode: () => cockpitVisionModeForStyle(this.activeStyle),
      onCameraTakeover: () =>
        this._stampNavigation({ cancelPendingSelection: false }),
      // Only the tracked aircraft's own layer gates entry (see the policy).
      isEntryAllowed: () => {
        const subjectLayerId =
          this.cockpitView?.readAircraftInfo?.()?.layerId ?? null;
        return entryAllowed({
          layerEnabled: this._isLayerEnabled(subjectLayerId),
          contextModeChanging: this._contextModeChanging,
          allowed: COCKPIT_AIRCRAFT_LAYER_IDS.includes(subjectLayerId),
        });
      },
      isBridgeEntryAllowed: () =>
        entryAllowed({
          layerEnabled: !!this._dataManager?.isEnabled('ais-live-vessels'),
          contextModeChanging: this._contextModeChanging,
        }),
      subjectProviders,
      // A provider's subject needs its own layer on, no Context change in
      // flight, and the provider's own say.
      isSubjectEntryAllowed: (provider, candidate) =>
        entryAllowed({
          layerEnabled: this._isLayerEnabled(provider.layerId),
          contextModeChanging: this._contextModeChanging,
          allowed:
            this.cockpitView?.callSubject(
              provider,
              'isEntryAllowed',
              [candidate],
              false,
            ) === true,
        }),
      isOrbitEntryAllowed: () =>
        entryAllowed({
          layerEnabled: !!this._dataManager?.isEnabled('satellites'),
          contextModeChanging: this._contextModeChanging,
          // The layer says whether its class may be ridden.
          allowed: satellitesLayer?.getCockpitSubject?.()?.enterable !== false,
        }),
      publish: this.publishCockpit,
      isUtilityDisclosureOpen: () => !!this.readUtilityDisclosureOpen?.(),
      onEntered: () => {
        this.enterPanels();
        this._syncContactsSubjectToRide(this._cockpitEntryOrigin ?? 'user');
      },
      onExited: () => this.exitPanels(),
      onRide: (layerId) => this._adoptRiddenLayer(layerId),
      restoreTrackingFrame: (entity) => {
        const [layerId, ...idParts] = String(
          readEntityRecord(entity)?.trackedId || '',
        ).split(':');
        const trackedId = idParts.join(':');
        if (!trackedId) return false;
        if (layerId === 'flights')
          return flightsLayer.refocusTrackedById?.(trackedId) === true;
        if (layerId === 'military')
          return militaryFlightsLayer.refocusTrackedById?.(trackedId) === true;
        return false;
      },
    });
    if (cockpitStore) {
      const owner = cockpitStore.connect({
        toggleTr3b: () => this.cockpitView.toggleTrackedTr3b(),
        rideOrbitalSatellite: (id) => this.cockpitView.rideOrbitalSatellite(id),
        navigateBridge: (direction) =>
          this.cockpitView.navigateBridge(direction),
        rideAirline: (flightId) =>
          this.cockpitView.navigateContext(1, { origin: 'user', flightId }),
        enter: (subject) => this.cockpitView.enter({ subject }),
      });
      this._detachCardActions = () => cockpitStore.detach(owner);
    }
  }
  get _dataManager() {
    return this.readDataManager();
  }
  get _contextMode() {
    return this.readContext()?.mode ?? null;
  }
  get _contextModeChanging() {
    return !!this.readContext()?.changing;
  }
  get activeStyle() {
    return this.readActiveStyle();
  }
  /** Whether a data layer is enabled; false for no layer. */
  _isLayerEnabled(layerId) {
    return Boolean(layerId) && !!this._dataManager?.isEnabled(layerId);
  }
  /**
   * Make the ridden layer the user's own while Contacts is on. Contacts may
   * have turned that layer on (an aircraft layer, or Live AIS Vessels), and
   * it releases the layers it owns when it goes off; the Cockpit must outlive
   * Contacts, so riding an aircraft or a vessel adopts its layer as a direct
   * selection does. Contacts then stops owning it and the Context restore
   * keeps it (session `userAdded`).
   * @param {string|null} layerId The ridden aircraft's layer, or
   *   'ais-live-vessels' on a bridge.
   */
  _adoptRiddenLayer(layerId) {
    if (
      !COCKPIT_AIRCRAFT_LAYER_IDS.includes(layerId) &&
      layerId !== 'ais-live-vessels'
    )
      return;
    if (!this._isLayerEnabled('military-awareness')) return;
    this._dataManager?.adoptLayerVisibility?.(layerId, true, {
      origin: 'user',
      adoptedFromSelection: true,
    });
  }
  /** Whether either aircraft layer is on, so there is an aircraft to ride. */
  get _aircraftLayerEnabled() {
    return COCKPIT_AIRCRAFT_LAYER_IDS.some((layerId) =>
      this._isLayerEnabled(layerId),
    );
  }
  /**
   * Why voice entry must refuse before it touches tracking, or null. The
   * tracked aircraft's own layer is checked again by the entry itself.
   * @returns {string|null}
   */
  _cockpitEntryRefusal() {
    if (this._contextModeChanging)
      return 'Context is still changing — try Cockpit again in a moment';
    // Tracking an aircraft from the bridge ends the bridge and clears the
    // vessel selection before the entry can run, leaving neither.
    if (this.cockpitView?.active && this.cockpitView.subjectKind === 'vessel')
      return 'Cockpit is on a vessel bridge — exit the bridge first, then track an aircraft to enter Cockpit';
    // Likewise in orbit: the aircraft's tracking takes the satellite's.
    if (
      this.cockpitView?.active &&
      this.cockpitView.subjectKind === 'satellite'
    )
      return 'Cockpit is in an orbital view — exit it first, then track an aircraft to enter Cockpit';
    // And in an application's own first-person view.
    if (this.cockpitView?.active && this.cockpitView.subjectProvider)
      return 'Cockpit is in another first-person view — exit it first, then track an aircraft to enter Cockpit';
    if (!this._aircraftLayerEnabled)
      return 'No aircraft layer is on — turn on Flights or Military Flights and track an aircraft to enter Cockpit';
    return null;
  }
  getCockpitState() {
    const { militaryAwarenessLayer } = this.services;
    const snapshot = militaryAwarenessLayer.getContextSnapshot?.();
    const info = this.cockpitView?.readAircraftInfo?.();
    const active = Boolean(this.cockpitView?.active);
    // Voice enters aircraft only; a bridge in use is still reported as it is.
    const vessel =
      active && this.cockpitView?.subjectKind === 'vessel'
        ? this.cockpitView.readVesselInfo?.()
        : null;
    // Likewise an orbital view in use: its satellite, never an aircraft.
    const satellite =
      active && this.cockpitView?.subjectKind === 'satellite'
        ? this.cockpitView.readSatelliteInfo?.()
        : null;
    // And a provider's subject in use.
    const provided =
      active && this.cockpitView?.subjectProvider
        ? {
            kind: this.cockpitView.subjectProvider.kind,
            id: this.cockpitView.subjectId,
            layerId: this.cockpitView.subjectProvider.layerId,
            callsign: null,
            name: this.cockpitView.lastSubjectFrame?.name ?? null,
          }
        : null;
    const gateOpen = Boolean(this.cockpitView?.isEntryAllowed?.());
    // "Could Cockpit be ENTERED right now" — so it is false while already
    // inside, unconditionally. Cockpit takes the entity off
    // the camera's follow on entry and NEXT puts one back, which made this
    // flip true/false between calls while `active` stayed true; readers
    // (including the voice model) read that as a broken half-entered state.
    const entryAllowed =
      !active &&
      Boolean(gateOpen && info && followedOf(this.viewer)?.entity?.position);
    // Entry needs only the ridden aircraft's own layer: with one tracked,
    // that layer; with none, any aircraft layer to track one from.
    const subjectLayerOff = info
      ? !this._isLayerEnabled(info.layerId)
      : !this._aircraftLayerEnabled;
    return {
      active,
      entryAllowed,
      // Why entry is unavailable, so a refusal can be explained rather than
      // guessed at. Contacts is not required, so it is never the reason.
      entryBlockedReason:
        entryAllowed || active
          ? null
          : this._contextModeChanging
            ? 'contacts-starting'
            : subjectLayerOff
              ? 'subject-layer-off'
              : 'no-tracked-aircraft',
      visionMode: this.cockpitView?.visionMode || null,
      subject: provided
        ? provided
        : satellite
          ? {
              kind: 'satellite',
              id: satellite.id,
              layerId: satellite.layerId,
              callsign: null,
              name: satellite.name,
            }
          : vessel
            ? {
                kind: 'vessel',
                id: vessel.id,
                layerId: vessel.layerId,
                callsign: null,
                name: vessel.name,
              }
            : info
              ? {
                  kind: 'aircraft',
                  id: info.icao24 || info.id || null,
                  layerId: info.layerId || null,
                  callsign: info.callsign || null,
                }
              : null,
      navigation: snapshot
        ? {
            canPrevious: Boolean(snapshot.navigation?.canPrevious),
            canNext: Boolean(snapshot.navigation?.canNext),
            canFocus: Boolean(snapshot.navigation?.canFocus),
          }
        : null,
      awareness: snapshot
        ? {
            radiusM: Number.isFinite(snapshot.radiusM)
              ? snapshot.radiusM
              : null,
            subject: snapshot.subject
              ? {
                  id: snapshot.subject.id || null,
                  layerId: snapshot.subject.layerId || null,
                }
              : null,
            cohorts: Array.isArray(snapshot.cohorts)
              ? snapshot.cohorts.map((cohort) => ({
                  id: cohort?.id || null,
                  source: cohort?.source || null,
                  count: Number.isFinite(cohort?.count) ? cohort.count : null,
                  relationship: cohort?.relationship || null,
                  reason: cohort?.reason || null,
                  coverage: cohort?.coverage || null,
                }))
              : [],
            navigation: snapshot.navigation
              ? {
                  canPrevious: Boolean(snapshot.navigation.canPrevious),
                  canNext: Boolean(snapshot.navigation.canNext),
                  canFocus: Boolean(snapshot.navigation.canFocus),
                }
              : null,
          }
        : null,
      activeTracked: this.cockpitView?.active
        ? Boolean(this.cockpitView?.trackedEntity)
        : false,
      activeMapView: !this.cockpitView?.active && entryAllowed,
    };
  }

  /** Which aircraft layer owns a target, or null. */
  _aircraftLayerFor(target) {
    const { flightsLayer, militaryFlightsLayer } = this.services;
    if (target?.layerId === 'military') return militaryFlightsLayer;
    if (target?.layerId === 'flights') return flightsLayer;
    return null;
  }

  /**
   * Make the ridden aircraft the Contacts subject and shared selection when
   * Contacts is on without it, then redraw the Contact card so Next works at
   * once.
   * @param {string} [origin='user'] Selection origin for layer publication.
   */
  _syncContactsSubjectToRide(origin = 'user') {
    if (
      this.cockpitView?.subjectKind !== 'aircraft' ||
      !this._isLayerEnabled('military-awareness')
    )
      return;
    const aircraft = this.cockpitView.readAircraftInfo?.();
    const id = aircraft?.icao24 || aircraft?.id || null;
    if (!aircraft?.layerId || !id) return;
    const current =
      this.services.militaryAwarenessLayer?.getContextSnapshot?.()?.subject;
    if (
      current?.layerId === aircraft.layerId &&
      String(current?.id) === String(id)
    )
      return;
    if (
      this._aircraftLayerFor(aircraft)?.publishTrackedSelection?.(origin) ===
      true
    ) {
      // Entry drew the card before Contacts had this subject; redraw it so
      // Next works at once.
      this.cockpitView.updateContext(aircraft, this.cockpitView.heading);
    }
  }

  /**
   * Where a requested-layer entry searches from: the aircraft the camera
   * follows, else the ground under the camera.
   * @param {{layerId: string}|null} currentTarget The tracked aircraft.
   * @returns {{x: number, y: number, z: number}|null}
   */
  _cockpitEntrySearchOrigin(currentTarget) {
    const layer = this._aircraftLayerFor(currentTarget);
    const subject = layer?.getTrackedSubject?.();
    if (subject?.position) return subject.position;
    const pose = findCamera(this.viewer)?.pose?.();
    if (!Number.isFinite(pose?.lat) || !Number.isFinite(pose?.lon)) return null;
    return fromDegreesInto(pose.lon, pose.lat, 0, { x: 0, y: 0, z: 0 });
  }

  /**
   * Retarget a voice entry to the requested layer and class before entering.
   * It searches the aircraft that layer shows, under the person's own
   * filters, nearest first, from the followed aircraft or the camera, and
   * follows the nearest match; the aircraft already followed counts when it
   * matches. It needs nothing from Contacts.
   */
  _retargetCockpitEntryLayer({
    targetLayer,
    aircraftClass,
    currentTarget,
    selectedTarget,
  }) {
    const { flightsLayer, militaryFlightsLayer } = this.services;
    if (!['flights', 'military'].includes(targetLayer)) {
      return {
        ok: false,
        error: `Cockpit flies aircraft only — ${targetLayer} contacts cannot be entered`,
      };
    }
    const activeLayer =
      selectedTarget?.layerId || currentTarget?.layerId || null;
    const alreadyOnLayer = activeLayer === targetLayer;
    if (alreadyOnLayer && !aircraftClass)
      return { ok: true, retargeted: false };
    const layer =
      targetLayer === 'military' ? militaryFlightsLayer : flightsLayer;
    const origin = this._cockpitEntrySearchOrigin(currentTarget);
    const nearby =
      origin && typeof layer?.getNearby === 'function'
        ? layer.getNearby(
            origin,
            AWARENESS_MAX_FLIGHT_SEARCH_RADIUS_M,
            targetLayer === 'military' ? 5000 : 25000,
          )
        : [];
    const match = nearby.find(
      (item) => item?.icao24 && aircraftClassMatches(item, aircraftClass),
    );
    const followed =
      match &&
      currentTarget?.layerId === targetLayer &&
      String(currentTarget.id) === String(match.icao24);
    if (followed) return { ok: true, retargeted: false };
    const moved = match
      ? !!layer.trackById?.(match.icao24, { origin: 'voice' })
      : false;
    if (moved) return { ok: true, retargeted: true };
    // A filter that matched nothing still enters, as long as the layer is
    // already right — the operator asked for that layer and is on it.
    if (alreadyOnLayer) return { ok: true, retargeted: false };
    const label = targetLayer === 'military' ? 'military' : 'civilian';
    const filtered = aircraftClass ? `${aircraftClass} ` : '';
    return {
      ok: false,
      error: `No ${filtered}${label} contact is available to enter — track one first, or say "next ${label}"`,
    };
  }

  controlCockpit(
    action,
    {
      notificationToken = null,
      targetLayer = null,
      aircraftClass = null,
      selectedTarget = null,
      rollbackTarget = undefined,
    } = {},
  ) {
    const normalized = String(action || '').toLowerCase();
    if (!this.cockpitView) {
      return {
        ok: false,
        action: 'control_cockpit',
        refused: true,
        error: 'Cockpit controller unavailable',
        state: this.getCockpitState(),
      };
    }
    if (normalized === 'status') {
      return {
        ok: true,
        action: 'control_cockpit',
        state: this.getCockpitState(),
        notificationToken: notificationToken || null,
      };
    }
    if (normalized === 'enter') {
      // Attempting entry while the gate is shut produced the half-entered look
      // the operator reported (a plane anchored under the camera with no
      // cockpit around it), so refuse with the reason instead of trying. The
      // aircraft may not be tracked yet (a selection or a requested layer is
      // adopted below), so this checks what can be known now; the entry
      // itself then applies the manual chip's gate to the aircraft it rides.
      const refusal = this._cockpitEntryRefusal();
      if (refusal) {
        return {
          ok: false,
          action: 'control_cockpit',
          refused: true,
          error: refusal,
          state: this.getCockpitState(),
        };
      }
      let currentTarget = this.getAircraftTrackingTarget();
      // A requested layer retargets BEFORE entry, through the same filtered
      // navigation NEXT uses. Ignoring it entered on whatever was already
      // tracked and reported success, so "cockpit in that military helicopter"
      // silently put the operator in an airliner.
      if (targetLayer) {
        const requested = this._retargetCockpitEntryLayer({
          targetLayer,
          aircraftClass,
          currentTarget,
          selectedTarget,
        });
        if (!requested.ok) {
          return {
            ok: false,
            action: 'control_cockpit',
            error: requested.error,
            state: this.getCockpitState(),
          };
        }
        if (requested.retargeted) {
          // The retarget is now the authority; a selection sampled before it
          // would drag entry back to the wrong layer.
          selectedTarget = null;
          rollbackTarget =
            rollbackTarget === undefined ? currentTarget : rollbackTarget;
          currentTarget = this.getAircraftTrackingTarget();
        }
      }
      let entry;
      this._cockpitEntryOrigin = 'voice';
      try {
        entry = enterCockpitWithTracking({
          cockpitView: this.cockpitView,
          selectedLayer: this._aircraftLayerFor(selectedTarget),
          selectedTarget,
          currentLayer: this._aircraftLayerFor(currentTarget),
          rollbackLayer: this._aircraftLayerFor(
            rollbackTarget === undefined ? currentTarget : rollbackTarget,
          ),
          rollbackTarget,
          selectionOrigin: 'voice',
        });
      } finally {
        this._cockpitEntryOrigin = null;
      }
      return {
        ok: entry.entered,
        action: 'control_cockpit',
        state: this.getCockpitState(),
        error: entry.error,
      };
    }
    if (normalized === 'exit') {
      const exited = !!this.cockpitView.exit();
      return {
        ok: exited,
        action: 'control_cockpit',
        state: this.getCockpitState(),
        error: exited ? null : 'Cockpit was already inactive',
      };
    }
    if (normalized === 'next' || normalized === 'previous') {
      const changed = this.cockpitView.navigateContext(
        normalized === 'next' ? 1 : -1,
        {
          targetLayer,
          aircraftClass,
          origin: 'voice',
        },
      );
      return {
        ok: changed,
        action: 'control_cockpit',
        state: this.getCockpitState(),
        error: changed ? null : 'No further context target was available',
      };
    }
    return {
      ok: false,
      action: 'control_cockpit',
      error: `Unknown cockpit action: ${action}`,
      state: this.getCockpitState(),
    };
  }

  _initCockpitDisplayPortal() {
    this._cockpitDisplayPortal?.destroy();
    this._cockpitDisplayPortal = new CockpitDisplayPortal({
      // The part of the Visual panel that scrolls, under its fixed header.
      standardPanel: this._ppToggles?.querySelector('.pp-panel-body'),
      cockpitPanel: this._cockpitDisplayPanel,
      groups: [
        ['look', this._ppToggles?.querySelector('.visual-looks')],
        ['hud', this._hudBtn?.closest('.pp-toggle-group')],
        ['detection', this._detectionBtn?.closest('.pp-toggle-group')],
        ['parameters', this._sliderPanel],
        ['models3d', this._models3dBtn?.closest('.pp-toggle-group')],
      ],
      layout: () => {
        this._layoutRightPanels();
        this.cockpitView?.scheduleContextLayout();
      },
      publish: (slots) => this.publishCockpitPortal?.(slots),
      afterRender: (callback) => {
        void nextTick(callback);
      },
    });
  }

  _setCockpitDisplayPortalActive(active) {
    this._cockpitDisplayPortal?.setActive(active);
  }

  get _cockpitDisplayPortalActive() {
    return this._cockpitDisplayPortal?.active ?? false;
  }

  get _displayPortalScrollRestoreOwner() {
    return this._cockpitDisplayPortal?.restoreOwner ?? null;
  }

  get _standardDisplayScrollTop() {
    return this._cockpitDisplayPortal?.standardScrollTop ?? 0;
  }
  stop() {
    this._detachCardActions?.();
    this.cockpitView?.stop();
    this._cockpitDisplayPortal?.stop();
  }
  destroy() {
    this._detachCardActions?.();
    this.cockpitView?.dispose();
    this._cockpitDisplayPortal?.destroy();
    this._cockpitDisplayPortal = null;
    this._cockpitEntryOrigin = null;
  }
}
