import {
  voiceLayerAliasHint,
  voiceQueryFieldHint,
} from '../../../src/voice/layerManifest.js';

export const ACTION_DESCRIPTIONS = {
  fly_to_location: {
    description:
      "Fly the God's Eye View camera to a geocoded country/region/city/landmark, or explicit WGS84 coordinate. Countries/cities frame the whole place; landmarks/buildings use close framing.",
    $position: 1,
    parameters: {
      properties: {
        query: {
          description:
            'Plain place search query, e.g. "London", "Eiffel Tower", or "Dubai Marina". "pointer" = the spot under the cursor.',
          $position: 1,
        },
        referent: {
          description: 'Numbered item n from the last result list.',
          $position: 1,
        },
        viewMode: {
          description:
            'Optional framing intent. Usually omit this; GEV infers whole-place framing for countries/cities and close framing for landmarks.',
          $position: 2,
        },
        rangeM: {
          description:
            'Optional camera range from the target in meters. Omit it for automatic whole-country/whole-city or close-landmark framing; provide it only when the user explicitly requests a numeric height or distance.',
          $position: 3,
        },
        waitForArrival: {
          description:
            'Set true when a later tool depends on the destination viewport. The result then waits for the camera flight and returns arrived=true; cancellation returns ok=false.',
          $position: 1,
        },
      },
    },
  },
  select_nearest_aircraft: {
    description:
      'Atomically fly to a place, wait for arrival, enable and load Flights or Military Flights in that viewport, exclude on-ground records, and select/follow the nearest airborne aircraft. Healthy fallback feeds remain usable and are reported in the result.',
    $position: 1,
    parameters: {
      properties: {
        layerId: {
          description:
            'Aircraft layer to enable and search. Use flights unless the user explicitly asks for military aircraft.',
          $position: 2,
        },
        locationId: {
          description:
            'Known city preset ID when the place matches one of these cities.',
          $position: 2,
        },
        locationQuery: {
          description: 'Free-form destination when no locationId matches.',
          $position: 2,
        },
      },
    },
  },
  show_street_level: {
    description:
      'Fly to a place and open its nearest street-level photo; Street View switches to Google 3D (billed). No query: view centre.',
    $position: 1,
    parameters: {
      properties: {
        query: {
          description: 'Place or address; "pointer" = under the cursor.',
          $position: 1,
        },
        provider: {
          description:
            'google = Street View; others by name; omit: the lit source.',
          $position: 1,
        },
        referent: {
          description: 'Numbered item n from the last result list.',
          $position: 1,
        },
      },
    },
  },
  adjust_camera_zoom: {
    description:
      'Move the current Cesium camera closer to or farther from what it is presently looking at. Use for relative zoom requests without changing location.',
    $position: 1,
    parameters: {
      properties: {
        amount: {
          description:
            'Use little for phrases like "a bit" or "a little", medium for ordinary zoom requests, and lot for "way out/in".',
          $position: 2,
        },
      },
    },
  },
  zoom_to_globe: {
    description:
      'Pull the camera out to an ABSOLUTE full-Earth globe view (~18,000 km altitude, the whole planet in frame), keeping the current region centered. Use for "globe view", "whole earth", "see the planet", "zoom all the way out". Never use adjust_camera_zoom for these — its relative steps cannot reach the globe.',
    $position: 1,
  },
  set_layer_visibility: {
    description:
      "Enable or disable God's Eye View data layers: one by layerId, several in ONE call by layerIds. Every shipped layer is in the enum; never tell the user a listed layer does not exist.",
    $position: 1,
    parameters: {
      properties: {
        layerId: {
          description: `Spoken names: ${voiceLayerAliasHint()}.`,
          $position: 1,
        },
        layerIds: {
          description:
            'layerId values. ["all"] with enabled false turns every layer off ("turn everything off").',
        },
      },
    },
  },
  show_data_layers_menu: {
    description:
      'Open the data layers dropdown/menu and optionally scroll to a specific layer row without toggling it.',
    $position: 1,
    parameters: {
      properties: {
        layerId: {
          description: 'Optional layer row to scroll into view and highlight.',
          $position: 2,
        },
      },
    },
  },
  set_panel_open: {
    description:
      'Camera settings/tools=camera-settings (requires an open camera card). Street Level=street-level-panel. Open Context preserves the selected card. Contacts/show nearby requires set_context_mode nearby. Visual/Visual Presets/styles/filters/map sources=pp-toggles; Scenes/saved scenes=scene-panel; Voice Settings=voice-settings; voice control/Preview=voice-preview; Provider Settings/API keys=provider-settings. Voice panels exit Cockpit directly. radio/cctv/weather/recent-imagery open Context (radio/cctv turn their layer on); space-missions-panel turns on the Space Missions layer and opens its list in Context when available.',
    $position: 1,
  },
  set_voice_inactivity_timeout: {
    description:
      'Set the requested exact inactivity duration directly: integer minutes 1–60, 0=None. Report applied/persisted truthfully; an unsaved live change is not saved.',
    $position: 1,
  },
  set_context_mode: {
    description:
      'Contacts/show nearby: mode=nearby clears the selected card and shows Nearby, keeping layers. Explicit Space Missions turns its layer on and shows its list; off turns it off.',
    $position: 1,
  },
  control_cockpit: {
    description:
      'Cockpit: enter on aircraft (icao24/callsign; tracks it) or a selected/tracked one (needs only its own Flights/Military layer on, not Contacts; opens Contacts itself, no set_context_mode), exit, status, or next/previous. Nothing tracked or targetLayer off: fails with candidates or layerOff. exit with voicePanel preview/settings exits and shows that voice panel.',
    $position: 1,
    parameters: {
      properties: {
        action: {
          description:
            'previous/next (or prev) cycles nearby Cockpit contacts.',
          $position: 2,
        },
        targetLayer: {
          description:
            'Optional next/previous layer filter (e.g. military-only).',
          $position: 2,
        },
        aircraftClass: {
          description:
            'Optional next/previous aircraft class filter (e.g. helicopter).',
          $position: 1,
        },
        enableLayers: {
          description: 'true = turn targetLayer on if off.',
          $position: 1,
        },
        aircraft: {
          description:
            'icao24 or callsign to ride (in Cockpit, switches the ride); analyst_query finds one by verticalRateMps, altitudeM or onGround.',
          $position: 1,
        },
      },
    },
  },
  set_visual_style: {
    description: "Set the active God's Eye View visual filter/style.",
    $position: 1,
  },
  get_entity_context: {
    description:
      'Get current GEV scene context, including basemap/3D-tile target context, selected entity metadata if active, and entities currently visible in the camera view.',
    $position: 1,
    parameters: {
      properties: {
        scope: {
          description:
            'Use auto by default. selected returns the clicked/selected entity; in_view returns visible entities near the screen center; pointer returns what the cursor is on.',
          $position: 2,
        },
        referent: {
          description: 'Numbered item n from the last result list.',
          $position: 1,
        },
        layerId: {
          description: 'Optional layer filter for visible entity context.',
          $position: 2,
        },
      },
    },
  },
  get_current_view_state: {
    description:
      'Read the current camera, style, Context, Cockpit, HUD, detection, map stack, post-processing, scene-playback, tracked-entity, and layer state before choosing another action. Tracked aircraft emergency status is a crowd-sourced transponder broadcast, not a confirmed incident: quote emergencyBroadcast and never infer a hijack or an incident ending from a code change.',
    $position: 1,
  },
  set_hud: {
    description:
      'Control the intelligence HUD overlay: visibility and/or layout variant.',
    $position: 1,
    parameters: {
      properties: {
        visible: {
          description: 'auto restores style-driven show/hide.',
          $position: 2,
        },
      },
    },
  },
  set_cyber_sonar: {
    description:
      'Adjust the Sonar visual style, which works over any HUD layout. Never switches layout or HUD visibility. Omitted fields stay unchanged. Returns actual settings and separate map/contact sweep activity. A saved setting does not mean the effect is active.',
    $position: 1,
    parameters: {
      properties: {
        enabled: { description: 'Explicitly turn sonar on or off.' },
        rings: { description: 'Number of decorative sonar rings, 3–12.' },
        rangePct: {
          description:
            'Visual ring range, 60–120 percent; not geographic distance.',
        },
        intensityPct: {
          description: 'Sonar Power slider, 0–100 percent. Zero is valid.',
        },
        opacityPct: {
          description:
            'Contact opacity floor between passes, 35–100 percent; labels have a derived floor. Not whole-scene dimming.',
        },
        sectorDeg: { description: 'Sonar sweep sector width, 8–60 degrees.' },
      },
    },
  },
  set_detection: {
    description:
      'Control the detection overlay: on/off, density-derived Sparse/Balanced/Dense profile, and Elastic/Weighted layer allocation.',
    $position: 1,
    parameters: {
      properties: {
        enabled: {
          description:
            'false turns detection OFF; true restores the current density-derived profile.',
          $position: 1,
        },
        densityPct: {
          description:
            'Density snaps to 0, 25, 50, 75, or 100 and derives the active profile.',
          $position: 1,
        },
        allocationStrategy: {
          description:
            'Elastic splits evenly then lends unused slots; Weighted follows demand and semantic weight.',
          $position: 2,
        },
      },
    },
  },
  set_map_stack: {
    description:
      'Switch the basemap/imagery stack (NOT the satellites data layer and NOT a visual style filter).',
    $position: 1,
    parameters: {
      properties: {
        stack: {
          description:
            'photoreal = Google 3D. Use bing-aerial only when the user explicitly says "Bing aerial" — "satellite(s)" never means a basemap; only the explicit phrase "Esri" / "Esri imagery" means esri-imagery.',
          $position: 2,
        },
      },
    },
  },
  set_post_processing: {
    description:
      'Control bloom and sharpen post-processing toggles and intensities.',
    $position: 1,
    parameters: {
      properties: {
        bloom: {
          properties: {
            intensityPct: {
              description: '0-200 (UI percent).',
              $position: 1,
            },
          },
        },
        sharpen: {
          properties: {
            intensityPct: {
              description: '0-100 (UI percent).',
              $position: 1,
            },
          },
        },
      },
    },
  },
  open_stories: {
    description:
      'Open the Stories Explore list on request ("open Stories", "show the story list"). Turns off voice.',
    $position: 1,
  },
  control_scene: {
    description:
      'Cinematic scene playback: list scenes, play one scene by name, stop, advance, or read status. Play starts a single named scene and returns immediately.',
    $position: 1,
    parameters: {
      properties: {
        sceneId: {
          description: 'Scene id or (partial) title for play.',
          $position: 1,
        },
      },
    },
  },
  control_time: {
    description:
      'The world timeline: status, seek, play, pause, speed or live. status gives the time shown, live/playing, speed, the reachable earliest/latest, and the local date, weekday and time zone (read it when a calendar word needs today). A seek outside the timeline goes to its nearest end (clamped:true) and pauses play, like the slider. play runs from the time shown, never while live. Its returned time and live/playing are the state reached. NO_TIMELINE: no layer that is on has time to show. SCENE_PLAYING: a scene sets the time.',
    $position: 1,
    parameters: {
      properties: {
        at: {
          description:
            'seek to: ISO date-time ("2026-11-29T18:00"), local unless it ends in Z/offset; or a time of day ("18:00") on today\'s date plus dayOffset, never relative to the time shown.',
          $position: 1,
        },
        dayOffset: {
          description:
            'Days from today for a time-of-day at: "yesterday at 6 pm" = at "18:00", dayOffset -1.',
          $position: 1,
        },
        offsetMinutes: {
          description:
            'seek by a signed move: "rewind an hour" = -60, "back a day" = -1440. Minutes, not a timestamp.',
          $position: 1,
        },
        relativeTo: {
          description:
            'timeline (default, the time shown) or now ("two hours ago").',
          $position: 1,
        },
        speed: {
          description:
            'World time per second; for speed, or with play to set it first.',
          $position: 1,
        },
      },
    },
  },
  filter_flights: {
    description:
      "Choose what the Flights layer draws (turning it on if off): categories (the row's chips), airlines, aircraft types. Hidden flights leave the map and counts. set replaces the whole filter (name every part wanted); clear shows all; status reads. shown is the count drawn. Military is another layer.",
    $position: 1,
    parameters: {
      properties: {
        categories: {
          description: 'Categories to show; the rest are hidden.',
          $position: 1,
        },
        airlines: {
          description:
            'ICAO airline designators (callsign prefix): Delta DAL, United UAL.',
          $position: 1,
        },
        types: {
          description:
            'ICAO type designators (A320, B738); a family is each of its types.',
          $position: 1,
        },
      },
    },
  },
  control_cctv: {
    description:
      'CCTV camera operations: select by name; next/prev walk Context\'s Cameras list by view centre; nearest; focus flies to the open camera; toggle coverage wedges / projection overlay / auto-hop, "viewshed" for color-coded per-camera coverage volumes, and "adjust" for the on-camera calibration gizmo. Turns the CCTV layer on if off.',
    $position: 1,
    parameters: {
      properties: {
        cameraQuery: {
          description: 'Camera name or id for select.',
          $position: 1,
        },
        enabled: {
          description:
            'Explicit on/off for coverage/viewshed/adjust/projection/autohop; omit to toggle.',
          $position: 1,
        },
      },
    },
  },
  control_radio: {
    description:
      'Internet Radio. play starts sound from the current or nearest station; select starts sound from a station picked by category, name, country, coordinates or nearby place; enable shows the stations on the map with no sound; disable hides them and stops the sound. Also resume, pause, stop, next/previous, volume and status. The map does not move.',
    $position: 1,
    parameters: {
      properties: {
        action: {
          description:
            'play and select start sound (play with a category, place or station picks that station, as select does); enable and disable only show or hide the station markers.',
          $position: 2,
        },
        volumePct: {
          description:
            'Required for volume; sets the persistent Radio playback volume.',
          $position: 3,
        },
        category: {
          description: 'Station category used by select, next and previous.',
          $position: 2,
        },
        locationId: {
          description: 'Known nearby-city anchor for select.',
          $position: 2,
        },
        locationQuery: {
          description:
            'Place to search near, such as "Austin, Texas" or "Seattle". Selection does not fly the camera.',
          $position: 2,
        },
        country: {
          description:
            'Country code or name filter, for example US or United States.',
          $position: 2,
        },
        stationQuery: {
          description: 'Optional station name/tag substring.',
          $position: 2,
        },
      },
    },
  },
  track_entity: {
    description:
      'Find and follow a specific aircraft (callsign/ICAO hex), ship (name/MMSI), or satellite (name/NORAD id) on enabled layers. Camera follows the entity.',
    $position: 1,
    parameters: {
      properties: {
        query: {
          description:
            'Callsign, ship name, satellite name, ICAO hex, MMSI, or NORAD id. "pointer" = the contact under the cursor.',
          $position: 1,
        },
        referent: {
          description:
            'Numbered item n from the last result list (-1 = last); query may then be its label.',
          $position: 1,
        },
        layerId: {
          description:
            'Optional: flights, military, ais-live-vessels or satellites; the named layer is turned on if it is off, then searched. Without it, the enabled layers are searched. Other layers are not trackable; for fires use query "biggest fire" (turns the fires layer on).',
          $position: 1,
        },
      },
    },
  },
  stop_tracking: {
    description:
      'Stop following the tracked aircraft/satellite and clear any selected vessel.',
    $position: 1,
  },
  frame_overhead: {
    description:
      'Cinematically frame entities near the current view: pulls the camera back and angles it so nearby aircraft, ships, or satellites are visible together. Turns the framed layer on if off.',
    $position: 1,
    parameters: {
      properties: {
        radiusKm: {
          description:
            'Search radius around the view target. Defaults: 150 aircraft, 120 ships, 3000 satellites.',
          $position: 1,
        },
      },
    },
  },
  annotate_map: {
    description:
      'Mark places on the 3D map as you talk about them (see WHITEBOARD): pins, highlights, footprints, arrows, routes and labels. Give place names (or explicit lat/lng); the app resolves real positions and outlines.',
    $position: 1,
    parameters: {
      properties: {
        annotations: {
          description:
            'One or more things to mark. Mark multiple related places together when describing them as a group.',
          $position: 1,
          items: {
            properties: {
              type: {
                description:
                  'pin = planted marker at a spot; highlight = pulsing ring drawing the eye to a point; area = trace the outline of a building/campus/compound/district; arrow = a connector from one place to another (use target as the origin and toTarget as the destination); route = a path through several waypoints (use the points array); label = a floating text callout.',
                $position: 2,
              },
              target: {
                description:
                  'Place name to resolve ("Palace of Fine Arts, San Francisco"), "pointer" for the spot under the cursor, or "referent:n" for item n of the last list. A monument inside a larger landmark gets its own name + city ("Tejano Monument, Austin"), never "X at the Texas State Capitol".',
                $position: 2,
              },
              points: {
                description:
                  'For type=route: 2+ ordered waypoints the path passes through, each a place name (or coordinates / screen point).',
                $position: 1,
                items: {
                  properties: {
                    target: {
                      description: 'Waypoint place name.',
                      $position: 2,
                    },
                  },
                },
              },
              mode: {
                description:
                  'For type=route: travel mode for a real street-following route (the app returns distance + time). Pick from the verb the user used ("walk" → walking, "drive" → driving). Defaults to walking.',
                $position: 2,
              },
              latitude: {
                description:
                  'Explicit latitude (use only if no good place name exists).',
                $position: 3,
              },
              toTarget: {
                description: 'For type=arrow: the destination place name.',
                $position: 2,
              },
              label: {
                description:
                  'Short caption shown on the map (a few words). Optional.',
                $position: 2,
              },
              color: {
                description:
                  'Leave out for the highlight green; only when the user asks for a color or marks need telling apart.',
                $position: 2,
              },
              footprint: {
                description:
                  'For type=area/highlight: trace the real building or campus outline from map data. Defaults true for area.',
                $position: 1,
              },
              intent: {
                description:
                  'For type=area: "the_thing" (default) outlines the place itself (its footprint/boundary); "around_the_thing" highlights a surrounding zone (a buffered radius around it). Infer from phrasing: "the Capitol"/"show me X" → the_thing; "around/near/by X" or "the area around X" → around_the_thing.',
                $position: 2,
              },
              entityKind: {
                description:
                  'What the target IS (a fact, not a style): building = one structure; compound = campus/grounds/mall/park; district = neighborhood; street = a named road; point_feature = monument/statue/memorial/fountain, anchored as a precise point. Set it whenever you know it.',
                $position: 2,
              },
              screenX: {
                description:
                  'Fallback only, for a spot visible in the latest screenshot that you cannot name: normalized x (0=left, 1=right).',
                $position: 3,
              },
              screenY: {
                description: 'Fallback only: normalized y (0=top, 1=bottom).',
                $position: 3,
              },
              toScreenX: {
                description: 'For type=arrow: destination x (pixel fallback).',
                $position: 3,
              },
              toScreenY: {
                description: 'For type=arrow: destination y (pixel fallback).',
                $position: 3,
              },
            },
          },
        },
        flyTo: {
          description:
            'Frame the first mark; accepts places far from the view (failures list farMatches). Off-screen marks frame themselves.',
          $position: 1,
        },
        persist: {
          description:
            'Keep annotations until cleared (true, default) or let them auto-fade after ~20s (false).',
          $position: 1,
        },
      },
    },
  },
  clear_annotations: {
    description:
      'Erase ALL map annotations previously drawn with annotate_map. Call this ONLY when the user EXPLICITLY asks to clear or reset the map. Annotations accumulate and persist across navigation and topic changes by design — never clear on your own initiative.',
    $position: 1,
  },
  move_camera: {
    description:
      'Direct the camera like a drone operator: orbit the current view target, pan, tilt, or rotate — one bounded nudge (mode=once) or continuous motion until stopped (mode=continuous). Continuous motion also stops on any manual camera input or when a navigation tool runs. Say the RESULTING state when confirming ("Orbiting slowly"). Globe rotation (rotate_globe) spins Earth right continuously by default; explicit direction, mode and speed take precedence. From close in it zooms out first.',
    $position: 1,
    parameters: {
      properties: {
        direction: {
          description:
            'Pan/rotate/tilt steps; orbit/rotate_globe default right.',
          $position: 2,
        },
        mode: {
          description:
            'once = bounded eased nudge; continuous = until stop/manual input. rotate_globe defaults continuous; other motions default once.',
          $position: 2,
        },
        pitchDeg: {
          description: 'Absolute; -45 default, -89 top-down.',
          $position: 1,
        },
      },
    },
  },
  fly_route: {
    description:
      'Cinematic dolly along an EXISTING route annotation (drawn earlier with annotate_map type=route) — flies the street-following path from start to end. Omit label for the newest route. If no route is drawn, this fails with guidance: draw the route first.',
    $position: 1,
    parameters: {
      properties: {
        label: {
          description: 'Match an existing route mark by (partial) label.',
          $position: 1,
        },
      },
    },
  },
  resolve_area: {
    description:
      'Named place → reusable areaId for analyst_query scope {kind:area} and other area tools. draw=true outlines it ("outline Bagmati province"); around=true is "an area around <landmark>": its enclosing mapped area, else a buffer marked approximate (radiusM sizes a circle). reach: "within a 1 hour flight of <place>", drawn as an estimated circle; no query: from the selected aircraft. needsClarification: ask which, then call again with its candidateId. AREA_TIMEOUT: the lookup timed out; a retry can succeed.',
    $position: 1,
    parameters: {
      properties: {
        query: {
          description: 'The place as said, with any kind word.',
          $position: 1,
        },
        level: {
          description: 'Only when the user names the kind.',
          $position: 1,
        },
        within: {
          description: 'Country or state the user added.',
          $position: 1,
        },
        reach: {
          description: 'Flights only, not walks or drives.',
          $position: 1,
          properties: {
            by: {
              description: 'Only an aircraft the user named; never guess.',
              $position: 1,
            },
            roundTrip: {
              description: 'There and back in that time.',
              $position: 1,
            },
          },
        },
      },
    },
  },
  find_imagery: {
    description:
      'Satellite imagery (Sentinel-2 10 m ≤200 km, Sentinel-2/Landsat 30 m, VIIRS daily; 30 days): pins the best day in Recent Imagery. areaId from resolve_area; area=pointer for "this spot"; else the view. source s2: 10 m only. beforeDate: plus best day ≤ it, side by side. BOX_REFUSED: offer to zoom in. DISPLACED: leave it. SOURCES_OFF: ask which detail. kind, show: imagery kind, display preset; alone they switch the open box.',
    $position: 1,
    parameters: {
      properties: {
        maxCloudPct: {
          description: '"cloud-free" → 10.',
          $position: 1,
        },
      },
    },
  },
  osm_query: {
    description:
      'OpenStreetMap places of one kind ("hospitals in Kathmandu"). areaId from resolve_area; omit for the view. Shows numbered pins (referents), the last answer. "Which one…?": answer, then annotate_map type area, target "referent:n", label "name · fact". countScope bounding-box: approximate count. OSM_TIMEOUT: retry once. Combine freely: conditions (all must hold), near/farFrom another kind, sortBy distance (from center, else the view), near, farFrom or a number field. Say how many have a fact known; unknown is not "no". Tallest: sortBy heightM, limit 1; oldest: startYear, sortDir asc.',
    $position: 1,
    parameters: {
      properties: {
        conditions: {
          description:
            'sector (who runs it): public|private|other; access: public|customers|private; wheelchair: yes|limited|no; operator includes brand; a text value may be a list of alternatives.',
          $position: 1,
        },
      },
    },
  },
  analyst_query: {
    description:
      'Counts, lists, superlatives, attribute filters, and map spotlighting over layer records — "how many flights over Texas", "biggest fire near LA", "highlight tankers in the Strait of Hormuz", "only Starlink satellites", "hide tankers". Use show="highlight"|"only"|"hide" to spotlight, isolate, or hide matches on the map (turning off layers on and framing an out-of-view named place when needed); show="list" (default) answers without moving the camera. A requested list or ranking requires this tool even after set_context_mode returned a Contacts count; that count alone has no requested items. complete:false means the count is a floor ("at least") and rankings cover the records examined; partial names unanswered layers. Items carry lat/lon for a follow-up fly_to_location. Off layers: layersOff. ok:false codes: LAYER_OFF (all off), NOT_READY (loading), NEEDS_CLARIFICATION (ask which), FOLLOW_UP_MISMATCH (ask again without followUp), UNKNOWN_FIELD/UNKNOWN_SCOPE/BAD_VALUE (retry with the allowed values). Aircraft emergency fields describe broadcasts, not confirmed incidents: narrate emergencyBroadcast with emergencySource. emergencyKind values are general, unlawful, nordo, downed, minfuel and lifeguard; GEV treats the last two as priorities (emergency:false). lastContactAtMs says when the transponder was last heard, not when the status arrived.',
    $position: 1,
    parameters: {
      properties: {
        layers: {
          description:
            'Layers to query. fires → local-firms; ships → ais-live-vessels; buses/trains → transit; hurricanes → weather-cyclones; bases → military-installations; my receiver → local-adsb. Units differ per layer, so rank speed within one layer.',
          $position: 2,
        },
        scope: {
          description:
            'Always set it (see WHERE). Explicit "in view" uses view; "nearby" uses view when Contacts is off. Around the active Contacts subject uses radius with the requested km and center omitted, never view: the five closest within 250 km use scope:{kind:"radius",km:250}, sortBy:"distance", limit:5. For another requested radius use its actual km, not 250. pointer = "around here/this" while pointing (radius at the cursor); region = named area with name ("over Texas", "in Washington DC", "Strait of Hormuz"); radius = explicit center {lat, lon} with km (from resolve_area/search_places for a named radius, or omitted center around the active Contacts subject; radius never geocodes by name); anywhere = no place ("biggest anywhere", "today"); area + areaId from resolve_area; drawn = "my/selected area or shape"; annotation = "the area you outlined". Preserve explicit view, named place, pointer and explicit center even while Contacts is active; never invent coordinates.',
          $position: 2,
          properties: {
            name: {
              description:
                'For kind=region: a city, state, country, or named natural region ("Washington DC", "Texas", "France", "the Alps", "Strait of Hormuz").',
              $position: 1,
            },
            km: {
              description:
                'For kind=radius or pointer: the actual requested kilometers. An active-subject 250 km request uses 250; another requested radius keeps that number.',
              $position: 1,
            },
            center: {
              description:
                'Omit for a radius around the active Contacts subject. Supply only an explicitly requested coordinate or a resolved named-place coordinate; never invent 0,0 or replace an explicit center with the subject.',
              $position: 1,
            },
          },
        },
        filters: {
          description: `ANDed; values keep their type (numbers, true/false). Altitude is meters (40,000 ft = 12192). Time fields take ISO; ageHours = hours ago. Every layer has id, lat, lon. Fields — ${voiceQueryFieldHint()}.`,
          $position: 1,
        },
        sortBy: {
          description:
            'Exact layer field to rank by (e.g. speedKts for vessels, speedMps for flights/satellites, altitudeM, magnitude, frp), or "distance" (nearest first unless sortDir=desc).',
          $position: 1,
        },
        followUp: {
          description:
            'true = re-filter the last answer (its layers) instead of fresh data.',
          $position: 1,
        },
        enableLayers: {
          description: 'true = turn off layers on, then answer.',
          $position: 1,
        },
        show: {
          description:
            'list (default): count/list without moving the camera. highlight: spotlight matches on the map. only: isolate matches and hide non-matches on those layers. hide: hide matches while keeping the rest visible. Non-list modes turn off layers on and frame an out-of-view named place when needed.',
          $position: 1,
        },
      },
    },
  },
  clear_spotlight: {
    description: 'Clear the active spotlight.',
    $position: 1,
  },
  next_iss_pass: {
    description:
      'Next ISS pass over the camera location (or lat/lon): rise time, direction, peak elevation, duration and estimated visibility. Needs the satellites layer to have loaded once; if not, ask the user to enable it.',
    $position: 1,
    parameters: {
      properties: {
        latitude: {
          description:
            'Optional observer latitude. Omit to use the current camera position.',
          $position: 3,
        },
        longitude: {
          description:
            'Optional observer longitude. Omit to use the current camera position.',
          $position: 3,
        },
        minElevationDeg: {
          description:
            'Minimum peak elevation (deg) to count as a pass. Default 10.',
          $position: 3,
        },
      },
    },
  },
  next_satellite_pass: {
    description:
      'Predict the next pass in 24 hours for one satellite in the loaded catalog, identified by exact NORAD ID or name. Ambiguous names return candidates: ask for a choice rather than selecting one. Defaults to geometric passes; visibleOnly requires estimated illumination and a dark observer sky, which does not guarantee naked-eye visibility. Uses camera location unless coordinates are supplied.',
    $position: 1,
  },
  run_workflow: {
    description:
      'Analysis workflow by name at a place: "live cameras in Austin" (live_cameras), "next satellite pass over Kyiv" (satellite_pass). Shows in Context ▸ Runs; say its summary.',
    $position: 1,
    parameters: {
      properties: {
        place: {
          description: 'Place or coordinates as said; omit for here.',
          $position: 1,
        },
        where: {
          description: 'here: selected, else drawn, else view. drawn: my area.',
          $position: 1,
        },
        areaId: {
          description: 'resolve_area id or drawn area; beats place.',
          $position: 1,
        },
        buffer_km: {
          description: 'Grow (+) or shrink (-) it, km.',
          $position: 1,
        },
        satellite: {
          description: 'Satellite or NORAD ID said.',
          $position: 1,
        },
        params: {
          description: 'Other inputs by name.',
          $position: 1,
        },
      },
    },
  },
};
