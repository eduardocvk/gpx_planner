// =============================================
// GPX TRACKER - Track Creator Module
// Draws tracks on the map (manual or road-following)
// =============================================

const DEFAULT_ORS_KEY = 'eyJvcmciOiI1YjNjZTM1OTc4NTExMTAwMDFjZjYyNDgiLCJpZCI6ImYyMjk4YTk2YzU1ODQ4NzRhZjM1NjAxNDQzMDY2YmVkIiwiaCI6Im11cm11cjY0In0=';

// --- Creator State ---
const creator = {
  map: null,
  chart: null,
  initialized: false,
  mode: 'road',                   // 'manual' | 'road'
  profile: 'cycling-road',
  apiKey: DEFAULT_ORS_KEY,
  waypoints: [],                  // [{lat, lng}] user-placed points
  waypointMeta: [],               // [{id, label}] stable identity and display name
  routeSegments: [],              // Arrays of [lat, lng, ele] between waypoints
  polyline: null,
  markers: [],
  midpointMarkers: [],
  undoStack: [],                  // Each entry: { waypoints, routeSegments } snapshot
  totalDistance: 0,
  elevationGain: 0,
  editingTrackId: null,           // Preserved track ID when editing an existing track
  surfaceSummary: null,
  fountainsLayer: null,
  fountainsVisible: false,
  waypointSortable: null,
  deleteMode: false,              // Click a waypoint marker to remove it
  isRouting: false                // Prevent double-clicks while routing
};
let creatorSurfaceTimer = null;
let creatorSurfaceRequestId = 0;
let creatorFountainsTimer = null;
let creatorFountainsRequestId = 0;

// =============================================
// 1. INITIALIZATION
// =============================================

function initCreator() {
  if (creator.initialized) {
    setTimeout(() => {
      if (creator.map) creator.map.invalidateSize();
      if (creator.chart) creator.chart.resize();
    }, 200);
    return;
  }

  // Load API key from localStorage or use built-in key
  creator.apiKey = localStorage.getItem('ors-api-key') || DEFAULT_ORS_KEY;

  // Init map
  creator.map = L.map('mapCrear', {
    zoomControl: true,
    attributionControl: true
  }).setView([40.4167, -3.7033], 6);

  const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
    maxZoom: 19
  });

  const satLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    attribution: '&copy; Esri',
    maxZoom: 19
  });

  osmLayer.addTo(creator.map);

  creator.fountainsLayer = L.layerGroup();

  const layers = {
    '🗺️ Mapa': osmLayer,
    '🛰️ Satélite': satLayer
  };
  addVectorMap(osmLayer, layers);
  L.control.layers(layers, {
    '🚰 Fuentes de agua potable': creator.fountainsLayer
  }, { position: 'topright' }).addTo(creator.map);

  creator.map.on('overlayadd', event => {
    if (event.layer !== creator.fountainsLayer) return;
    creator.fountainsVisible = true;
    scheduleCreatorFountains(getAllFlatPoints(), true);
  });
  creator.map.on('overlayremove', event => {
    if (event.layer === creator.fountainsLayer) creator.fountainsVisible = false;
  });

  // Init chart
  const chartEl = document.getElementById('chartCrear');
  if (chartEl) {
    creator.chart = echarts.init(chartEl);
    window.addEventListener('resize', () => {
      if (creator.chart) creator.chart.resize();
    });
  }

  // Click handler
  creator.map.on('click', (e) => {
    if (creator.isRouting || creator.deleteMode) return;
    addWaypoint(e.latlng);
  });

  // Setup event listeners
  setupCreatorEvents();

  creator.initialized = true;
  setupWorkspace();
  setupSmartPlan();
  renderWaypointList();

  setTimeout(() => {
    if (creator.map) creator.map.invalidateSize();
    if (creator.chart) creator.chart.resize();
  }, 200);
}

function setupCreatorEvents() {
  // Mode toggle
  const modeToggle = document.getElementById('creatorModeToggle');
  if (modeToggle) {
    modeToggle.addEventListener('change', () => {
      if (creator.isRouting) { modeToggle.checked = creator.mode === 'road'; return; }
      creator.mode = modeToggle.checked ? 'road' : 'manual';
      refreshSmartPlan();
      persistDraft();
      const profSelector = document.getElementById('profileSelector');
      if (profSelector) profSelector.style.display = creator.mode === 'road' ? 'inline-block' : 'none';
    });
  }

  // Profile selector
  const profileSelect = document.getElementById('creatorProfile');
  if (profileSelect) {
    profileSelect.addEventListener('change', () => {
      changeActivity(profileSelect.value);
    });
  }

  // Location search & Geolocation
  setupLocationSearch();
  document.getElementById('btnGeolocate')?.addEventListener('click', geolocateUser);
  document.getElementById('btnFitCreatorRoute')?.addEventListener('click', fitCreatorRoute);
  document.getElementById('btnAddWaypointSearch')?.addEventListener('click', () => {
    const input = document.getElementById('locationSearch');
    input?.focus();
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  // Buttons
  document.getElementById('btnUndo')?.addEventListener('click', undoLastAction);
  document.getElementById('btnReturnToStart')?.addEventListener('click', returnToStart);
  document.getElementById('btnReverseTrack')?.addEventListener('click', reverseCreatedTrack);
  document.getElementById('btnDeletePoint')?.addEventListener('click', () => setDeletePointMode(!creator.deleteMode));
  document.getElementById('btnClearTrack')?.addEventListener('click', clearCreatedTrack);
  document.getElementById('btnSaveCreated')?.addEventListener('click', saveCreatedTrack);
  document.getElementById('btnDownloadCreated')?.addEventListener('click', downloadCreatedTrack);
  document.getElementById('btnAnalyzeCreated')?.addEventListener('click', analyzeCreatedTrack);
  document.getElementById('btnCreatorHelp')?.addEventListener('click', openCreatorHelp);
  document.getElementById('btnCloseCreatorHelp')?.addEventListener('click', closeCreatorHelp);
  document.getElementById('creatorHelpModal')?.addEventListener('click', event => {
    if (event.target.id === 'creatorHelpModal') closeCreatorHelp();
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeCreatorHelp();
    const vistaCrear = document.getElementById('vistaCrear');
    if (vistaCrear && !vistaCrear.classList.contains('hidden')) {
      if (e.target.closest('input, textarea, select')) return;
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        e.preventDefault();
        travelHistory(redoPlans, creator.undoStack);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        undoLastAction();
      }
    }
  });
}

// =============================================
// LOCATION SEARCH & GEOLOCATION
// =============================================

let searchDebounceTimeout = null;

function setupLocationSearch() {
  const searchInput = document.getElementById('locationSearch');
  const resultsContainer = document.getElementById('searchResults');

  if (!searchInput || !resultsContainer) return;

  searchInput.addEventListener('input', () => {
    clearTimeout(searchDebounceTimeout);
    const query = searchInput.value.trim();

    if (query.length < 2) {
      resultsContainer.classList.add('hidden');
      resultsContainer.innerHTML = '';
      return;
    }

    searchDebounceTimeout = setTimeout(() => {
      performLocationSearch(query);
    }, 350);
  });

  // Hide dropdown when clicking outside
  document.addEventListener('click', (e) => {
    if (!searchInput.contains(e.target) && !resultsContainer.contains(e.target)) {
      resultsContainer.classList.add('hidden');
    }
  });
}

async function searchCreatorPlaces(query) {
  creator.apiKey = creator.apiKey || DEFAULT_ORS_KEY;
  const params = new URLSearchParams({ text: query, size: '6', lang: 'es' });
  if (creator.map) {
    const center = creator.map.getCenter();
    params.set('focus.point.lat', center.lat.toFixed(6));
    params.set('focus.point.lon', center.lng.toFixed(6));
  }
  const response = await fetch(`https://api.heigit.org/pelias/v1/autocomplete?${params}`, {
    headers: { Authorization: creator.apiKey }
  });
  if (!response.ok) throw new Error(`Geocodificación HTTP ${response.status}`);
  const data = await response.json();
  return (data.features || []).map(feature => ({
    lat: Number(feature.geometry?.coordinates?.[1]),
    lon: Number(feature.geometry?.coordinates?.[0]),
    label: feature.properties?.label || feature.properties?.name || query
  })).filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lon));
}

async function performLocationSearch(query) {
  const searchInput = document.getElementById('locationSearch');
  const resultsContainer = document.getElementById('searchResults');
  const spinner = document.getElementById('searchSpinner');

  if (spinner) spinner.classList.remove('hidden');

  try {
    const data = await searchCreatorPlaces(query);
    if (searchInput.value.trim() !== query) { spinner?.classList.add('hidden'); return; }

    if (spinner) spinner.classList.add('hidden');

    if (!data || data.length === 0) {
      resultsContainer.innerHTML = `<div class="p-3 text-gray-400 font-medium">No se encontraron resultados</div>`;
      resultsContainer.classList.remove('hidden');
      return;
    }

    resultsContainer.innerHTML = '';
    data.forEach(item => {
      const div = document.createElement('div');
      div.className = 'p-2.5 hover:bg-blue-50 cursor-pointer font-medium text-gray-700 transition-colors flex items-center gap-2';
      div.innerHTML = `
        <svg class="w-4 h-4 text-blue-500 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
        </svg>
        <span class="truncate">${escapeCreatorHtml(item.label)}</span>
      `;

      div.addEventListener('click', () => {
        const lat = item.lat;
        const lon = item.lon;

        if (creator.map) {
          creator.map.flyTo([lat, lon], 14, { duration: 1.5 });

          // Temporary search highlight marker
          if (window._searchMarker) creator.map.removeLayer(window._searchMarker);
          window._searchMarker = L.circleMarker([lat, lon], {
            radius: 10,
            color: '#3b82f6',
            fillColor: '#60a5fa',
            fillOpacity: 0.6,
            weight: 3
          }).addTo(creator.map);

          setTimeout(() => {
            if (window._searchMarker) {
              creator.map.removeLayer(window._searchMarker);
              window._searchMarker = null;
            }
          }, 4000);
        }

        searchInput.value = '';
        resultsContainer.classList.add('hidden');
        addWaypoint(L.latLng(lat, lon), { label: item.label });
      });

      resultsContainer.appendChild(div);
    });

    resultsContainer.classList.remove('hidden');
  } catch (err) {
    console.error('Search error:', err);
    if (spinner) spinner.classList.add('hidden');
    resultsContainer.innerHTML = `<div class="p-3 text-red-500 font-medium">Error al buscar</div>`;
    resultsContainer.classList.remove('hidden');
  }
}

function geolocateUser() {
  if (!navigator.geolocation) {
    alert('Tu navegador no soporta geolocalización.');
    return;
  }

  const spinner = document.getElementById('searchSpinner');
  if (spinner) spinner.classList.remove('hidden');

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (spinner) spinner.classList.add('hidden');
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      if (creator.map) {
        creator.map.flyTo([lat, lon], 15, { duration: 1.5 });
      }
    },
    (err) => {
      if (spinner) spinner.classList.add('hidden');
      alert('No se pudo obtener la ubicación: ' + err.message);
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

function escapeCreatorHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML.replaceAll('"', '&quot;');
}


// =============================================
// 2. WAYPOINT MANAGEMENT
// =============================================

function createWaypointMeta(label = '') {
  return {
    id: `wp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    label: label || 'Punto en el mapa'
  };
}

function ensureWaypointMeta() {
  while (creator.waypointMeta.length < creator.waypoints.length) creator.waypointMeta.push(createWaypointMeta());
  if (creator.waypointMeta.length > creator.waypoints.length) creator.waypointMeta.length = creator.waypoints.length;
}

async function addWaypoint(latlng, options = {}) {
  if (creator.isRouting) return;
  // Save snapshot for undo
  pushUndoState();

  creator.waypoints.push(latlng);
  creator.waypointMeta.push(createWaypointMeta(options.label));

  if (creator.waypoints.length === 1) {
    // First point — just add marker
    addWaypointMarker(latlng, 0);
    updateCreatorStats();
    return;
  }

  const prevWp = creator.waypoints[creator.waypoints.length - 2];

  if (creator.mode === 'road') {
    creator.apiKey = creator.apiKey || DEFAULT_ORS_KEY;

    creator.isRouting = true;
    showRoutingSpinner(true);

    try {
      const segment = await fetchRoute(prevWp, latlng);
      if (segment && segment.length > 0) {
        creator.routeSegments.push(segment);
        addWaypointMarker(latlng, creator.waypoints.length - 1);
        rebuildPolyline();
        updateMidpoints();
        updateCreatorStats();
      } else {
        // Routing failed, remove waypoint
        creator.waypoints.pop();
        creator.waypointMeta.pop();
        creator.undoStack.pop();
      }
    } catch (err) {
      console.error('Routing error:', err);
      showCreatorNotice(err.message + ' No se añadió el punto.', 'warning');
      creator.waypoints.pop();
      creator.waypointMeta.pop();
      creator.undoStack.pop();
    } finally {
      creator.isRouting = false;
      showRoutingSpinner(false);
    }
  } else {
    creator.isRouting = true;
    // Manual mode — straight line with interpolated terrain elevation lookup
    showRoutingSpinner(true);
    try {
      const linePoints = interpolateSegmentPoints(prevWp, latlng, 0.05);
      const seg = await enrichElevations(linePoints);
      creator.routeSegments.push(seg);
      addWaypointMarker(latlng, creator.waypoints.length - 1);
      rebuildPolyline();
      updateMidpoints();
      updateCreatorStats();
    } finally {
      creator.isRouting = false;
      showRoutingSpinner(false);
    }
  }
}

function interpolateSegmentPoints(from, to, stepKm = 0.05) {
  const dist = haversineDistanceCreator(from.lat, from.lng, to.lat, to.lng);
  const numSteps = Math.max(2, Math.ceil(dist / stepKm));
  const points = [];
  for (let i = 0; i <= numSteps; i++) {
    const frac = i / numSteps;
    const lat = from.lat + (to.lat - from.lat) * frac;
    const lng = from.lng + (to.lng - from.lng) * frac;
    points.push([lat, lng, 0]);
  }
  return points;
}

function indexToLetter(index) {
  let result = '';
  let i = index;
  while (i >= 0) {
    result = String.fromCharCode((i % 26) + 65) + result;
    i = Math.floor(i / 26) - 1;
  }
  return result;
}

function addWaypointMarker(latlng, index) {
  const isFirst = index === 0;
  const color = creator.deleteMode ? '#e11d48' : (isFirst ? '#10b981' : '#3b82f6');
  const label = indexToLetter(index);

  const icon = L.divIcon({
    html: `<div style="background:${color};color:white;width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:11px;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,0.3);cursor:${creator.deleteMode ? 'pointer' : 'grab'};">${creator.deleteMode ? '−' : label}</div>`,
    className: '',
    iconSize: [24, 24],
    iconAnchor: [12, 12]
  });

  const marker = L.marker(latlng, { icon, draggable: !creator.deleteMode }).addTo(creator.map);

  marker.on('click', e => {
    if (!creator.deleteMode) return;
    if (e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
    deleteWaypointAt(index);
  });

  marker.on('dragend', async () => {
    if (creator.isRouting) { marker.setLatLng(creator.waypoints[index]); return; }
    pushUndoState();
    const newPos = marker.getLatLng();
    creator.waypoints[index] = newPos;
    ensureWaypointMeta();
    creator.waypointMeta[index].label = 'Punto movido en el mapa';
    await recalculateSegmentsAround(index);
  });

  creator.markers.push(marker);
}

function rebuildAllMarkers() {
  // Remove all markers
  creator.markers.forEach(m => creator.map.removeLayer(m));
  creator.markers = [];

  // Recreate
  creator.waypoints.forEach((wp, i) => addWaypointMarker(wp, i));
}


// =============================================
// 3. ROUTING (OpenRouteService & Elevation)
// =============================================

async function enrichElevations(points, forceRefresh = false) {
  if (!points || points.length === 0) return points;

  // Check if elevation data is missing (points have 0 elevation)
  const needsEle = points.some(p => !p[2] || p[2] === 0);
  if (!needsEle && !forceRefresh) return points;

  try {
    const chunkSize = 80;
    const enriched = [];

    for (let i = 0; i < points.length; i += chunkSize) {
      const chunk = points.slice(i, i + chunkSize);
      const lats = chunk.map(p => p[0].toFixed(5)).join(',');
      const lons = chunk.map(p => p[1].toFixed(5)).join(',');

      const url = `https://elevation-api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;
      const res = await fetch(url);

      if (res.ok) {
        const data = await res.json();
        if (data.elevation && data.elevation.length === chunk.length) {
          chunk.forEach((p, idx) => {
            const terrainElevation = data.elevation[idx];
            const shouldReplace = forceRefresh || !p[2] || p[2] <= 10;
            const ele = shouldReplace && terrainElevation !== null && terrainElevation !== undefined
              ? Math.round(terrainElevation)
              : (p[2] || 0);
            enriched.push([p[0], p[1], ele]);
          });
          continue;
        }
      }
      enriched.push(...chunk);
    }
    return enriched;
  } catch (err) {
    console.warn('Open-Meteo elevation fallback error:', err);
    return points;
  }
}

async function fetchRoute(from, to) {
  const criteria = creator.criteria || {};
  const filters = criteria.avoidDirt || criteria.avoidMajor || criteria.avoidSteep;
  const body = { coordinates:[[from.lng,from.lat],[to.lng,to.lat]], elevation:true };
  if (Object.values(criteria).some(Boolean)) configureDirections(body, criteria, filters);
  const routes = await requestDirections(body);
  const route = filters ? routes.find(r => matchesCriteria(r,criteria)) : routes[0];
  if (!route) throw new Error('Ninguna ruta cumple los filtros. Revisa las restricciones.');
  return enrichElevations(route.points);
}

async function requestDirections(body) {
  // Use POST request to /v2/directions/{profile}/geojson so ORS returns 3D coordinates [lon, lat, ele]
  const routingProfile = creator.profile === 'cycling-greenway' ? 'cycling-regular' : creator.profile;
  const url = `https://api.heigit.org/openrouteservice/v2/directions/${routingProfile}/geojson`;

  const requestOptions = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': creator.apiKey },
    body: JSON.stringify(body)
  };
  let response = null;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch(url, { ...requestOptions, signal: AbortSignal.timeout(12000) });
      if (response.ok || ![500, 502, 503, 504].includes(response.status)) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 450 * (attempt + 1)));
  }

  // A failed request must never create a manual segment in routed mode.
  if (!response) throw new Error('No hay conexión con el servicio de rutas.', {cause:lastError});
  if (response.status === 429) throw new Error('Límite de rutas alcanzado. Inténtalo más tarde.');
  if (!response.ok) throw new Error('No se pudo calcular el tramo (' + response.status + '). Prueba en una vía cercana.');
  const data = await response.json();
  const routes = [];
  for (const feature of data.features || []) {
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2 ||
        !coords.every(c => Number.isFinite(c?.[0]) && Number.isFinite(c?.[1]))) continue;
    routes.push({
      points: coords.map(([lon,lat,ele]) => [lat,lon,Number.isFinite(ele) ? Math.round(ele) : 0]),
      extras: feature.properties?.extras || {}
    });
  }
  if (!routes.length) throw new Error('No se encontró una vía entre estos puntos.');
  return routes;
}

async function calculateLeg(a,b) {
  return creator.mode === 'manual' ? enrichElevations(interpolateSegmentPoints(a,b,0.05)) : fetchRoute(a,b);
}

async function recalculateSegmentsAround(index) {
  creator.isRouting = true;
  showRoutingSpinner(true);
  try {
    const next = creator.routeSegments.slice();
    for (const i of [index-1,index]) {
      if (i >= 0 && i < next.length) next[i] = await calculateLeg(creator.waypoints[i],creator.waypoints[i+1]);
    }
    creator.routeSegments = next;
    rebuildPolyline();
    updateMidpoints();
    updateCreatorStats();
    return true;
  } catch {
    restorePlan(creator.undoStack.pop());
    showCreatorNotice('No se pudo mover el punto. Se conserva el recorrido anterior.', 'warning');
    return false;
  } finally {
    creator.isRouting = false;
    showRoutingSpinner(false);
  }
}

// =============================================
// 4. POLYLINE & MIDPOINTS
// =============================================

function rebuildPolyline() {
  if (creator.polyline) creator.map.removeLayer(creator.polyline);

  const allPoints = getAllFlatPoints();
  if (allPoints.length < 2) {
    creator.polyline = null;
    return;
  }

  creator.polyline = L.polyline(allPoints.map(p => [p[0], p[1]]), {
    color: '#1768df', weight: 5, opacity: 0.92, bubblingMouseEvents: false
  }).addTo(creator.map);
  creator.polyline.on('click contextmenu', e => routeMenu(e.latlng));
  creator.polyline.on('mousedown', startLineDrag);
}

function getAllFlatPoints() {
  const flat = [];
  for (let i = 0; i < creator.routeSegments.length; i++) {
    const seg = creator.routeSegments[i];
    for (let j = 0; j < seg.length; j++) {
      // Avoid duplicates at segment joins
      if (flat.length > 0 && j === 0) {
        const last = flat[flat.length - 1];
        if (Math.abs(last[0] - seg[0][0]) < 0.00001 && Math.abs(last[1] - seg[0][1]) < 0.00001) {
          continue;
        }
      }
      flat.push(seg[j]);
    }
  }
  return cleanElevations(flat);
}

function cleanElevations(rawPoints) {
  if (!rawPoints || rawPoints.length === 0) return rawPoints;

  // Shallow copy points [lat, lon, ele]
  const points = rawPoints.map(p => [p[0], p[1], p[2] || 0]);

  // Sea level and below are valid. Only repair isolated missing spikes.
  for (let i=1; i<points.length-1; i++) {
    if (points[i][2] === 0 && Math.min(points[i-1][2],points[i+1][2]) > 25)
      points[i][2] = (points[i-1][2]+points[i+1][2])/2;
  }
  if (points.length < 3) return points;

  const cumulativeDistance = [0];
  for (let i = 1; i < points.length; i++) {
    cumulativeDistance.push(cumulativeDistance[i - 1] + haversineDistanceCreator(
      points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]
    ));
  }

  // Step 2: distance-based median. A point-count window was too narrow on
  // detailed geometries and failed to remove broad DEM ravines below bridges.
  const filtered = points.map(point => [...point]);
  const isGreenway = creator.profile === 'cycling-greenway';
  const halfWindowKm = isGreenway ? 0.32 : creator.profile === 'cycling-road' ? 0.18
    : creator.profile === 'cycling-mountain' ? 0.3 : 0.25;
  const deviationThreshold = isGreenway ? 4 : creator.profile === 'cycling-road' ? 4 : 18;
  let windowStart = 0;
  let windowEnd = 0;
  for (let i = 1; i < points.length - 1; i++) {
    while (windowStart < i && cumulativeDistance[i] - cumulativeDistance[windowStart] > halfWindowKm) windowStart++;
    while (windowEnd < points.length - 1 && cumulativeDistance[windowEnd + 1] - cumulativeDistance[i] <= halfWindowKm) windowEnd++;
    const values = points.slice(windowStart, windowEnd + 1).map(point => point[2]).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    const deviations = values.map(value => Math.abs(value - median)).sort((a, b) => a - b);
    const mad = deviations[Math.floor(deviations.length / 2)];
    const outlierLimit = isGreenway || creator.profile === 'cycling-road'
      ? Math.max(deviationThreshold, mad * 3)
      : Math.max(deviationThreshold, mad * 3.5);
    if (Math.abs(points[i][2] - median) > outlierLimit) filtered[i][2] = median;
  }

  // Step 3: cap physically implausible point-to-point gradients. Road routing
  // gets a stricter limit; MTB and hiking retain legitimately steeper terrain.
  const maxGrade = isGreenway ? 0.04 : creator.profile === 'cycling-road' ? 0.18
    : creator.profile === 'cycling-mountain' ? 0.32 : 0.45;
  for (let i = 1; i < filtered.length; i++) {
    const distanceMeters = haversineDistanceCreator(filtered[i - 1][0], filtered[i - 1][1], filtered[i][0], filtered[i][1]) * 1000;
    const maxChange = Math.max(3, distanceMeters * maxGrade + 1.5);
    filtered[i][2] = Math.max(filtered[i - 1][2] - maxChange, Math.min(filtered[i - 1][2] + maxChange, filtered[i][2]));
  }
  for (let i = filtered.length - 2; i >= 0; i--) {
    const distanceMeters = haversineDistanceCreator(filtered[i][0], filtered[i][1], filtered[i + 1][0], filtered[i + 1][1]) * 1000;
    const maxChange = Math.max(3, distanceMeters * maxGrade + 1.5);
    filtered[i][2] = Math.max(filtered[i + 1][2] - maxChange, Math.min(filtered[i + 1][2] + maxChange, filtered[i][2]));
  }

  // Step 4: smooth over physical distance instead of a fixed number of points.
  const smoothRadiusKm = isGreenway ? 0.14 : creator.profile === 'cycling-road' ? 0.08 : 0.05;
  let smoothed = filtered.map((point, index) => {
    if (index === 0 || index === filtered.length - 1) return [point[0], point[1], Math.round(point[2])];
    let weighted = 0;
    let weightTotal = 0;
    for (let sampleIndex = index; sampleIndex >= 0 && cumulativeDistance[index] - cumulativeDistance[sampleIndex] <= smoothRadiusKm; sampleIndex--) {
      const weight = 1 - (cumulativeDistance[index] - cumulativeDistance[sampleIndex]) / (smoothRadiusKm * 1.25);
      weighted += filtered[sampleIndex][2] * weight;
      weightTotal += weight;
    }
    for (let sampleIndex = index + 1; sampleIndex < filtered.length && cumulativeDistance[sampleIndex] - cumulativeDistance[index] <= smoothRadiusKm; sampleIndex++) {
      const weight = 1 - (cumulativeDistance[sampleIndex] - cumulativeDistance[index]) / (smoothRadiusKm * 1.25);
      weighted += filtered[sampleIndex][2] * weight;
      weightTotal += weight;
    }
    return [point[0], point[1], Math.round(weighted / weightTotal)];
  });

  // Preserve sustained changes of gradient, including on the way back.
  return smoothed;
}

let kilometerMarkers = [];
function updateKilometerMarkers(flatPoints, totalDist) {
  kilometerMarkers.forEach(m => creator.map.removeLayer(m));
  kilometerMarkers = [];

  if (!flatPoints || flatPoints.length < 2 || totalDist < 1) return;

  // Interval rule: 1 km if <= 30 km, 5 km if > 30 km
  const interval = totalDist <= 30 ? 1 : 5;
  let nextKmTarget = interval;
  let accumulatedDist = 0;

  for (let i = 1; i < flatPoints.length; i++) {
    const prev = flatPoints[i - 1];
    const curr = flatPoints[i];
    const segDist = haversineDistanceCreator(prev[0], prev[1], curr[0], curr[1]);

    while (accumulatedDist + segDist >= nextKmTarget && nextKmTarget < totalDist) {
      const ratio = (nextKmTarget - accumulatedDist) / segDist;
      const kmLat = prev[0] + ratio * (curr[0] - prev[0]);
      const kmLng = prev[1] + ratio * (curr[1] - prev[1]);

      const kmIcon = L.divIcon({
        html: `<div class="km-marker-badge">${nextKmTarget}k</div>`,
        className: '',
        iconSize: [32, 18],
        iconAnchor: [16, 9]
      });

      const marker = L.marker([kmLat, kmLng], {
        icon: kmIcon,
        interactive: false,
        zIndexOffset: -100
      }).addTo(creator.map);

      kilometerMarkers.push(marker);
      nextKmTarget += interval;
    }

    accumulatedDist += segDist;
  }
}

function updateMidpoints() {
  // Remove existing midpoints
  creator.midpointMarkers.forEach(m => creator.map.removeLayer(m));
  creator.midpointMarkers = [];

  if (creator.waypoints.length < 2 || creator.deleteMode) return;

  for (let i = 0; i < creator.waypoints.length - 1; i++) {
    const a = creator.waypoints[i];
    const b = creator.waypoints[i + 1];
    const leg = creator.routeSegments[i];
    const [midLat,midLng] = leg.length > 2 ? leg[Math.floor(leg.length/2)] : [(a.lat+b.lat)/2,(a.lng+b.lng)/2];

    const ghostIcon = L.divIcon({
      html: '<div class="ghost-marker"></div>',
      className: '',
      iconSize: [16, 16],
      iconAnchor: [8, 8]
    });

    const midMarker = L.marker([midLat, midLng], {
      icon: ghostIcon,
      draggable: true,
      opacity: 0.7
    }).addTo(creator.map);

    const segIndex = i; // Capture for closure
    midMarker.on('dragend', async () => {
      const newPos = midMarker.getLatLng();
      insertWaypointAt(segIndex + 1, newPos);
    });

    creator.midpointMarkers.push(midMarker);
  }
}

async function insertWaypointAt(index, latlng, label = 'Punto en el mapa') {
  if (creator.isRouting) return;
  creator.isRouting = true;
  showRoutingSpinner(true);
  try {
    const legs = [];
    if (index) legs.push(await calculateLeg(creator.waypoints[index-1], latlng));
    legs.push(await calculateLeg(latlng, creator.waypoints[index]));
    pushUndoState();
    creator.waypoints.splice(index,0,latlng);
    creator.waypointMeta.splice(index,0,createWaypointMeta(label));
    creator.routeSegments.splice(Math.max(0,index-1),index ? 1 : 0,...legs);
    rebuildAllMarkers();
    rebuildPolyline();
    updateCreatorStats();
  } catch {
    showCreatorNotice('No se pudo insertar la parada. Prueba en otra vía.', 'warning');
  } finally {
    updateMidpoints();
    creator.isRouting = false;
    showRoutingSpinner(false);
  }
}

function setDeletePointMode(active) {
  creator.deleteMode = Boolean(active && creator.waypoints.length > 0);
  const button = document.getElementById('btnDeletePoint');
  button?.classList.toggle('is-active', creator.deleteMode);
  if (button) {
    button.title = creator.deleteMode
      ? 'Pulsa un punto rojo para eliminarlo'
      : 'Seleccionar un punto para eliminarlo';
  }
  rebuildAllMarkers();
  updateMidpoints();

  const status = document.getElementById('creatorSaveStatus');
  if (status) {
    status.className = creator.deleteMode ? 'text-xs font-bold text-rose-600' : 'text-xs font-bold';
    status.textContent = creator.deleteMode ? 'Pulsa el punto que quieras eliminar' : '';
  }
}

async function deleteWaypointAt(index) {
  if (creator.isRouting || index < 0 || index >= creator.waypoints.length) return;
  pushUndoState();
  const previousState = creator.undoStack[creator.undoStack.length - 1];
  const oldCount = creator.waypoints.length;
  creator.waypoints.splice(index, 1);
  creator.waypointMeta.splice(index, 1);

  creator.isRouting = true;
  showRoutingSpinner(true);
  try {
    if (oldCount <= 2) {
      creator.routeSegments = [];
    } else if (index === 0) {
      creator.routeSegments.shift();
    } else if (index === oldCount - 1) {
      creator.routeSegments.pop();
    } else {
      const previous = creator.waypoints[index - 1];
      const next = creator.waypoints[index];
      let replacement;
      if (creator.mode === 'road') {
        replacement = await fetchRoute(previous, next);
      } else {
        replacement = await enrichElevations(interpolateSegmentPoints(previous, next, 0.05));
      }
      creator.routeSegments.splice(index - 1, 2, replacement);
    }

    rebuildAllMarkers();
    rebuildPolyline();
    updateMidpoints();
    updateCreatorStats();
    if (creator.waypoints.length === 0) setDeletePointMode(false);
  } catch (err) {
    console.error('Delete waypoint error:', err);
    creator.undoStack.pop();
    restorePlan(previousState);
    alert('No se pudo recalcular la ruta al eliminar el punto: ' + err.message);
  } finally {
    creator.isRouting = false;
    showRoutingSpinner(false);
  }
}

function reverseCreatedTrack() {
  if (creator.waypoints.length < 2 || creator.isRouting) return;
  pushUndoState();
  setDeletePointMode(false);
  creator.waypoints = [...creator.waypoints].reverse();
  creator.waypointMeta = [...creator.waypointMeta].reverse();
  creator.routeSegments = [...creator.routeSegments]
    .reverse()
    .map(segment => [...segment].reverse().map(point => [...point]));
  rebuildAllMarkers();
  rebuildPolyline();
  updateMidpoints();
  updateCreatorStats();

  const status = document.getElementById('creatorSaveStatus');
  if (status) {
    status.className = 'text-xs font-bold text-blue-600';
    status.textContent = '↔ Sentido de la ruta invertido';
    setTimeout(() => {
      if (status.textContent.includes('invertido')) status.textContent = '';
    }, 2200);
  }
}


// =============================================
// 5. UNDO
// =============================================

function pushUndoState() {
  redoPlans.length = 0;
  creator.undoStack.push(capturePlan());
  // Limit undo stack
  if (creator.undoStack.length > 50) creator.undoStack.shift();
}

function undoLastAction() {
  travelHistory(creator.undoStack,redoPlans);
}

// =============================================
// 6. RETURN TO START
// =============================================

async function returnToStart() {
  if (creator.isRouting) return;
  if (creator.waypoints.length < 2) {
    alert('Necesitas al menos 2 puntos para crear el regreso.');
    return;
  }

  const lastWp = creator.waypoints[creator.waypoints.length - 1];
  const firstWp = creator.waypoints[0];

  // Check if already closed
  if (Math.abs(lastWp.lat - firstWp.lat) < 0.0001 && Math.abs(lastWp.lng - firstWp.lng) < 0.0001) {
    alert('El track ya está cerrado.');
    return;
  }

  pushUndoState();

  if (creator.mode === 'road') {
    creator.isRouting = true;
    showRoutingSpinner(true);
    try {
      const segment = await fetchRoute(lastWp, firstWp);
      if (segment && segment.length > 0) {
        creator.routeSegments.push(segment);
        creator.waypoints.push(L.latLng(firstWp.lat, firstWp.lng));
        creator.waypointMeta.push(createWaypointMeta(creator.waypointMeta[0]?.label || 'Regreso al inicio'));
        rebuildAllMarkers();
        rebuildPolyline();
        updateMidpoints();
        updateCreatorStats();
      }
    } catch (err) {
      console.error('Return routing error:', err);
      showCreatorNotice(err.message, 'warning');
      creator.undoStack.pop(); // Rollback undo
    } finally {
      creator.isRouting = false;
      showRoutingSpinner(false);
    }
  } else {
    // Manual: straight line back
    const seg = [[lastWp.lat, lastWp.lng, 0], [firstWp.lat, firstWp.lng, 0]];
    creator.routeSegments.push(seg);
    creator.waypoints.push(L.latLng(firstWp.lat, firstWp.lng));
    creator.waypointMeta.push(createWaypointMeta(creator.waypointMeta[0]?.label || 'Regreso al inicio'));
    rebuildAllMarkers();
    rebuildPolyline();
    updateMidpoints();
    updateCreatorStats();
  }
}


// =============================================
// 7. CLEAR
// =============================================

function clearCreatedTrack() {
  if (creator.isRouting) return;
  if (creator.waypoints.length === 0) return;
  if (!confirm('¿Borrar el track actual?')) return;

  pushUndoState();

  creator.waypoints = [];
  creator.waypointMeta = [];
  creator.routeSegments = [];
  creator.editingTrackId = null;
  creator.surfaceSummary = null;
  creator.deleteMode = false;
  document.getElementById('btnDeletePoint')?.classList.remove('is-active');

  // Remove all from map
  creator.markers.forEach(m => creator.map.removeLayer(m));
  creator.markers = [];
  creator.midpointMarkers.forEach(m => creator.map.removeLayer(m));
  creator.midpointMarkers = [];
  kilometerMarkers.forEach(m => creator.map.removeLayer(m));
  kilometerMarkers = [];

  if (creator.polyline) {
    creator.map.removeLayer(creator.polyline);
    creator.polyline = null;
  }

  updateCreatorStats();
}

async function saveCreatedTrack() {
  if (creator.isRouting) return;
  if (creator.waypoints.length < 2) return;

  const nameInput = document.getElementById('creatorTrackName');
  const name = (nameInput?.value || '').trim() || 'Track creado ' + new Date().toLocaleDateString('es-ES');

  const gpxContent = generateCreatorGPX(name);
  if (!gpxContent) return;

  const btn = document.getElementById('btnSaveCreated');
  const statusEl = document.getElementById('creatorSaveStatus');
  btn.disabled = true;
  if (statusEl) {
    statusEl.className = 'text-xs font-bold text-blue-600 animate-pulse';
    statusEl.textContent = 'Guardando...';
  }

  try {
    // Parse the generated GPX to get stats (reuse global parseGPX)
    const parsed = parseGPX(gpxContent);

    const savedRevision = draftRevision;
    const trackData = {
      plan: capturePlan(),
      fecha: new Date().toISOString(),
      nombre: parsed.nombre,
      distancia: parsed.distancia,
      desnivelPositivo: parsed.desnivelPositivo,
      desnivelNegativo: parsed.desnivelNegativo,
      altitudMax: parsed.altitudMax,
      altitudMin: parsed.altitudMin,
      gpxContent: gpxContent
    };
    if (creator.surfaceSummary) trackData.surfaceSummary = creator.surfaceSummary;

    // If editing an existing track, include its ID to update it
    if (creator.editingTrackId) {
      trackData.id = creator.editingTrackId;
    }

    const saveResult = await saveTrackToDB(trackData);

    if (saveResult.cancelled) {
      if (statusEl) {
        statusEl.className = 'text-xs font-bold text-gray-500';
        statusEl.textContent = 'Guardado cancelado';
      }
      btn.disabled = false;
      return;
    }

    if (savedRevision === draftRevision) {
      creator.editingTrackId = saveResult.id;
      persistDraft(true);
    }
    if (typeof loadHistory === 'function') {
      saveResult.pending = Boolean(ownerId()) && !await loadHistory();
      if (!ownerId()) await loadHistory();
    }

    if (statusEl) {
      statusEl.className = 'text-xs font-bold text-green-600';
      statusEl.textContent = saveResult.pending ? 'Guardado local · pendiente de sincronizar' : saveResult.overwritten
        ? '✓ Track sobrescrito'
        : trackData.plan.editingTrackId ? '✓ Track actualizado' : '✓ Guardado en Mis Tracks';
      setTimeout(() => { statusEl.textContent = ''; }, 3000);
    }
    btn.disabled = false;
  } catch (err) {
    console.error('Save error:', err);
    if (statusEl) {
      statusEl.className = 'text-xs font-bold text-red-600';
      statusEl.textContent = '✕ Error al guardar';
    }
    btn.disabled = false;
  }
}

// =============================================
// 12. EDIT EXISTING SAVED TRACK
// =============================================

function editTrackInCreator(track, options = {}) {
  try {
    const asCopy = Boolean(options.asCopy);
    const safeGPX = (typeof ensureValidGPXContent === 'function') ? ensureValidGPXContent(track) : track.gpxContent;
    const parsed = parseGPX(safeGPX);
    if (!parsed.puntos || parsed.puntos.length === 0) {
      alert('El track no contiene puntos válidos');
      return;
    }

    if (!creator.initialized) {
      initCreator();
    }

    if (creator.isRouting) return;
    if (creator.waypoints.length && !confirm('¿Sustituir la ruta del editor por esta?')) return;
    redoPlans.length = 0;
    // Reset creator state for editing
    creator.waypoints = [];
    creator.waypointMeta = [];
    creator.routeSegments = [];
    creator.undoStack = [];
    creator.editingTrackId = asCopy ? null : track.id;
    creator.surfaceSummary = track.surfaceSummary || null;
    creator.deleteMode = false;
    document.getElementById('btnDeletePoint')?.classList.remove('is-active');

    if (validPlan(track.plan)) {
      restorePlan({...track.plan, editingTrackId:creator.editingTrackId, name:asCopy ? track.nombre+' - Variante' : track.nombre});
      switchToTab('crear');
      setTimeout(fitCreatorRoute,220);
      return;
    }
    const points = parsed.puntos;

    // Preserve original indexes. Coordinate lookups are ambiguous when a route
    // crosses or revisits the same place and can make a segment jump to the end.
    const selectedIndexes = [];
    if (points.length <= 60) {
      for (let i = 0; i < points.length; i++) selectedIndexes.push(i);
    } else {
      const step = Math.ceil(points.length / 30);
      selectedIndexes.push(0);
      for (let i = step; i < points.length - 1; i += step) selectedIndexes.push(i);
      selectedIndexes.push(points.length - 1);
    }

    creator.waypoints = selectedIndexes.map(index => L.latLng(points[index].lat, points[index].lon));
    creator.waypointMeta = selectedIndexes.map((_, index) => createWaypointMeta(
      index === 0 ? 'Inicio del track' : index === selectedIndexes.length - 1 ? 'Final del track' : `Punto ${index + 1}`
    ));

    // Build segments between waypoints from original detailed points
    creator.routeSegments = [];
    for (let i = 0; i < selectedIndexes.length - 1; i++) {
      const idxA = selectedIndexes[i];
      const idxB = selectedIndexes[i + 1];
      const wpA = creator.waypoints[i];
      const wpB = creator.waypoints[i + 1];
      const segPoints = points.slice(idxA, idxB + 1).map(p => [p.lat, p.lon, p.ele || 0]);
      creator.routeSegments.push(segPoints.length > 0 ? segPoints : [[wpA.lat, wpA.lng, 0], [wpB.lat, wpB.lng, 0]]);
    }

    const nameInput = document.getElementById('creatorTrackName');
    if (nameInput) nameInput.value = asCopy ? `${track.nombre} - Variante` : track.nombre;

    rebuildAllMarkers();
    rebuildPolyline();
    updateMidpoints();
    updateCreatorStats();

    switchToTab('crear');
    setTimeout(() => fitCreatorRoute(), 220);

    const status = document.getElementById('creatorSaveStatus');
    if (asCopy && status) {
      status.className = 'text-xs font-bold text-violet-600';
      status.textContent = 'Copia abierta: se guardará como una ruta nueva';
      setTimeout(() => {
        if (status.textContent.includes('Copia abierta')) status.textContent = '';
      }, 3500);
    }

  } catch (err) {
    console.error('Error opening track for editing:', err);
    alert('Error al abrir el track para editar: ' + err.message);
  }
}

function duplicateTrackInCreator(track) {
  editTrackInCreator(track, { asCopy: true });
}

function fitCreatorRoute() {
  if (!creator.map) return;
  if (!creator.polyline) {
    if (creator.waypoints.length === 1) creator.map.setView(creator.waypoints[0],14);
    return;
  }
  const bounds = creator.polyline.getBounds();
  if (!bounds?.isValid()) return;
  creator.map.invalidateSize();
  creator.map.fitBounds(bounds, {
    ...plannerPadding(),
    maxZoom: 16,
    animate: false
  });
}

function openCreatorHelp() {
  document.getElementById('creatorHelpModal')?.classList.remove('hidden');
  document.body.classList.add('creator-help-open');
}

function closeCreatorHelp() {
  document.getElementById('creatorHelpModal')?.classList.add('hidden');
  document.body.classList.remove('creator-help-open');
}

function analyzeCreatedTrack() {
  if (creator.isRouting) return;
  if (creator.waypoints.length < 2) return;
  const name = (document.getElementById('creatorTrackName')?.value || '').trim() || 'Ruta sin guardar';
  const gpxContent = generateCreatorGPX(name);
  if (gpxContent && typeof processAndDisplay === 'function') {
    processAndDisplay(gpxContent, `${name}.gpx`, { nombre: name, gpxContent, plan:capturePlan(), surfaceSummary: creator.surfaceSummary });
  }
}

function scheduleCreatorSurfaceAnalysis(rawPoints) {
  clearTimeout(creatorSurfaceTimer);
  const requestId = ++creatorSurfaceRequestId;
  creator.surfaceSummary = null;
  const section = document.getElementById('creatorSurfaceSection');
  if (!rawPoints || rawPoints.length < 2) {
    section?.classList.add('hidden');
    creatorSurfaceRequestId++;
    return;
  }

  const snapshot = rawPoints.map(point => [...point]);
  creatorSurfaceTimer = setTimeout(async () => {

    let distance = 0;
    const points = snapshot.map((point, index) => {
      if (index > 0) {
        const previous = snapshot[index - 1];
        distance += haversineDistanceCreator(previous[0], previous[1], point[0], point[1]);
      }
      return { lat: point[0], lon: point[1], ele: point[2] || 0, distance };
    });
    renderSurfaceSummary(null, 'Actualizando…', 'creator');
    try {
      const summary = await getRouteSurfaceSummary(points);
      if (requestId === creatorSurfaceRequestId) {
        creator.surfaceSummary = summary;
        renderSurfaceSummary(summary, 'Estimación OSM', 'creator');
      }
    } catch (error) {
      if (requestId !== creatorSurfaceRequestId) return;
      console.warn('Creator surface analysis error:', error);
      renderSurfaceSummary({
        asphalt: { km: 0, percentage: 0 }, track: { km: 0, percentage: 0 },
        trail: { km: 0, percentage: 0 }, unknown: { km: distance, percentage: 100 }
      }, 'Sin datos OSM', 'creator');
    }
  }, 1400);
}

function sampleCreatorRoute(rawPoints, maxSamples = 24) {
  if (!rawPoints?.length) return [];
  if (rawPoints.length <= maxSamples) return rawPoints.map(point => ({ lat: point[0], lon: point[1] }));
  const cumulative = [0];
  for (let index = 1; index < rawPoints.length; index++) {
    cumulative.push(cumulative[index - 1] + haversineDistanceCreator(
      rawPoints[index - 1][0], rawPoints[index - 1][1], rawPoints[index][0], rawPoints[index][1]
    ));
  }
  const total = cumulative[cumulative.length - 1];
  const samples = [];
  let cursor = 0;
  for (let sampleIndex = 0; sampleIndex < maxSamples; sampleIndex++) {
    const target = total * sampleIndex / (maxSamples - 1);
    while (cursor < cumulative.length - 1 && cumulative[cursor] < target) cursor++;
    const point = rawPoints[cursor];
    samples.push({ lat: point[0], lon: point[1] });
  }
  return samples;
}

async function fetchCreatorFountains(rawPoints, category = 'water') {
  // Keep the complete route corridor, including the middle of sparse segments.
  const samples = [];
  rawPoints.forEach((point, index) => {
    if (!index) { samples.push({ lat: point[0], lon: point[1] }); return; }
    const previous = rawPoints[index - 1];
    const steps = Math.max(1, Math.ceil(haversineDistanceCreator(previous[0], previous[1], point[0], point[1]) / 0.5));
    for (let step = 1; step <= steps; step++) {
      const lat = previous[0] + (point[0] - previous[0]) * step / steps;
      const lon = previous[1] + (point[1] - previous[1]) * step / steps;
      const last = samples[samples.length - 1];
      if ((step === steps && index === rawPoints.length - 1) || haversineDistanceCreator(last.lat, last.lon, lat, lon) >= 0.2) samples.push({ lat, lon });
    }
  });
  if (!samples.length) return [];
  const routeKey = samples.map(point => `${point.lat.toFixed(6)},${point.lon.toFixed(6)}`).join(',');
  let hash = 2166136261;
  for (const char of routeKey) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const cacheKey = (category === 'water' ? '' : category + ':') + `fountains-v2:${samples.length}:${hash >>> 0}`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
    if (cached?.items && Date.now() - cached.savedAt < 7 * 24 * 60 * 60 * 1000) return cached.items;
  } catch (_) {}

  const results = new Map();
  const endpoints = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter'
  ];
  // Bounded requests; overlap one point so the corridor is continuous.
  for (let offset = 0; offset < samples.length; offset += 99) {
    const batch = samples.slice(offset, offset + 100);
    const south = Math.min(...batch.map(point => point.lat)) - 0.006;
    const north = Math.max(...batch.map(point => point.lat)) + 0.006;
    const lonPadding = 0.006 / Math.max(0.01, Math.cos(Math.max(Math.abs(south), Math.abs(north)) * Math.PI / 180));
    const bbox = `${Math.max(-90, south)},${Math.max(-180, Math.min(...batch.map(point => point.lon)) - lonPadding)},${Math.min(90, north)},${Math.min(180, Math.max(...batch.map(point => point.lon)) + lonPadding)}`;
    // Bounding-box lookups are faster than large Overpass around queries.
    // Filter against the original segments below to retain the 400 m corridor.
    const query = category !== 'water' ? poiQuery(category,bbox) : `[out:json][timeout:25];(nwr(${bbox})["amenity"="drinking_water"]["drinking_water"!="no"];nwr(${bbox})["amenity"="fountain"]["drinking_water"="yes"];nwr(${bbox})["natural"="spring"]["drinking_water"="yes"];);out center body;`;
    let lastError = null;
    let completed = false;
    for (const endpoint of endpoints) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (data.remark || !Array.isArray(data.elements)) throw new Error(data.remark || 'Respuesta OSM incompleta');
        const items = (data.elements || [])
          .map(item => ({ id: `${item.type}/${item.id}`, lat: item.lat ?? item.center?.lat, lon: item.lon ?? item.center?.lon, name: item.tags?.name || '' }))
          .filter(item => Number.isFinite(item.lat) && Number.isFinite(item.lon));
        items.forEach(item => results.set(item.id, item));
        completed = true;
        break;
      } catch (error) {
        lastError = error;
      } finally {
        clearTimeout(timeout);
      }
    }
    if (!completed) throw lastError || new Error('OpenStreetMap no respondió');
  }
  const items = [...results.values()].filter(item => {
    const lonScale = 111.195 * Math.cos(item.lat * Math.PI / 180);
    const xy = point => [(point[1] - item.lon) * lonScale, (point[0] - item.lat) * 111.195];
    if (rawPoints.length === 1) return haversineDistanceCreator(item.lat, item.lon, rawPoints[0][0], rawPoints[0][1]) <= 0.4;
    for (let index = 1; index < rawPoints.length; index++) {
      const [ax, ay] = xy(rawPoints[index - 1]);
      const [bx, by] = xy(rawPoints[index]);
      const dx = bx - ax, dy = by - ay;
      const t = dx * dx + dy * dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
      if (Math.hypot(ax + t * dx, ay + t * dy) <= 0.4) return true;
    }
    return false;
  });
  try { localStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), items })); } catch (_) {}
  return items;
}

function renderFountainsOnLayer(layer, items) {
  if (!layer) return;
  layer.clearLayers();
  const icon = L.divIcon({
    className: '',
    html: '<span class="fountain-map-marker" aria-hidden="true">🚰</span>',
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });
  items.forEach(item => {
    const name = item.name ? escapeCreatorHtml(item.name) : 'Fuente de agua potable';
    L.marker([item.lat, item.lon], { icon })
      .bindTooltip(`<strong>${name}</strong><br><span>Registrada en OpenStreetMap</span>`)
      .addTo(layer);
  });
}

function renderCreatorFountains(items) {
  renderFountainsOnLayer(creator.fountainsLayer, items);
}

function scheduleCreatorFountains(rawPoints, immediate = false) {
  clearTimeout(creatorFountainsTimer);
  const requestId = ++creatorFountainsRequestId;
  creator.fountainsLayer?.clearLayers();
  if (!creator.fountainsVisible) return;
  if (!rawPoints || rawPoints.length < 2) {
    creator.fountainsLayer?.clearLayers();
    if (immediate) showCreatorNotice('Crea una ruta para buscar fuentes cercanas.', 'info');
    return;
  }
  const snapshot = rawPoints.map(point => [...point]);
  creatorFountainsTimer = setTimeout(async () => {
    showCreatorNotice('Buscando fuentes junto al recorrido…', 'info');
    try {
      const items = await fetchCreatorFountains(snapshot);
      if (requestId !== creatorFountainsRequestId || !creator.fountainsVisible) return;
      renderCreatorFountains(items);
      showCreatorNotice(items.length
        ? `${items.length} ${items.length === 1 ? 'fuente encontrada' : 'fuentes encontradas'} junto al recorrido.`
        : 'No hay fuentes de agua potable registradas junto al recorrido.', 'info');
    } catch (error) {
      if (requestId !== creatorFountainsRequestId) return;
      console.warn('Creator fountain search error:', error);
      showCreatorNotice('No se pudieron consultar las fuentes. Desactiva y activa la capa para reintentar.', 'warning');
    }
  }, immediate ? 0 : 1600);
}

function getWaypointRole(index) {
  if (index === 0) return 'Inicio';
  if (index === creator.waypoints.length - 1) return 'Destino';
  return `Parada ${index}`;
}

function renderWaypointList() {
  const list = document.getElementById('plannerWaypointList');
  const count = document.getElementById('plannerWaypointCount');
  if (!list) return;
  ensureWaypointMeta();
  if (count) count.textContent = creator.waypoints.length;
  creator.waypointSortable?.destroy?.();
  creator.waypointSortable = null;

  if (!creator.waypoints.length) {
    list.innerHTML = '<p class="planner-waypoints-empty">Busca un lugar o pulsa sobre el mapa para empezar.</p>';
    return;
  }

  list.innerHTML = '';
  creator.waypoints.forEach((waypoint, index) => {
    const meta = creator.waypointMeta[index];
    const row = document.createElement('div');
    row.className = 'planner-waypoint-row';
    row.dataset.waypointId = meta.id;
    row.innerHTML = `
      <button type="button" class="planner-drag-handle" aria-label="Cambiar orden de ${escapeCreatorHtml(meta.label)}" title="Arrastra para cambiar el orden">⋮⋮</button>
      <span class="planner-waypoint-badge">${indexToLetter(index)}</span>
      <label class="planner-waypoint-field">
        <span class="planner-waypoint-role">${getWaypointRole(index)}</span>
        <input class="planner-waypoint-input" value="${escapeCreatorHtml(meta.label)}" aria-label="${getWaypointRole(index)}: buscar dirección" autocomplete="off">
      </label>
      <button type="button" class="planner-waypoint-remove" aria-label="Eliminar ${getWaypointRole(index)}" title="Eliminar punto">×</button>
      <div class="planner-waypoint-results hidden"></div>`;

    const input = row.querySelector('.planner-waypoint-input');
    const results = row.querySelector('.planner-waypoint-results');
    let timer = null;
    let requestToken = 0;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      requestToken++;
      const query = input.value.trim();
      if (query.length < 3) {
        results.classList.add('hidden');
        return;
      }
      timer = setTimeout(async () => {
        const token = ++requestToken;
        results.classList.remove('hidden');
        results.innerHTML = '<div class="planner-waypoint-result">Buscando…</div>';
        try {
          const places = await searchCreatorPlaces(query);
          if (token !== requestToken) return;
          results.innerHTML = places.length
            ? places.map((place, placeIndex) => `<button type="button" class="planner-waypoint-result" data-place-index="${placeIndex}">${escapeCreatorHtml(place.label)}</button>`).join('')
            : '<div class="planner-waypoint-result">Sin resultados</div>';
          results.querySelectorAll('[data-place-index]').forEach(button => {
            button.addEventListener('click', () => {
              const place = places[Number(button.dataset.placeIndex)];
              results.classList.add('hidden');
              replaceCreatorWaypoint(index, place);
            });
          });
        } catch (error) {
          if (token === requestToken) results.innerHTML = '<div class="planner-waypoint-result">No se pudo buscar ahora</div>';
        }
      }, 350);
    });
    row.addEventListener('focusout', event => {
      if (!row.contains(event.relatedTarget)) {
        clearTimeout(timer);
        requestToken++;
        input.value = meta.label;
        results.classList.add('hidden');
      }
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') results.classList.add('hidden');
    });
    row.querySelector('.planner-waypoint-remove').addEventListener('click', () => deleteWaypointAt(index));
    list.appendChild(row);
  });

  if (window.Sortable && creator.waypoints.length > 1) {
    creator.waypointSortable = new Sortable(list, {
      handle: '.planner-drag-handle',
      animation: 170,
      ghostClass: 'sortable-ghost',
      chosenClass: 'sortable-chosen',
      onEnd: event => reorderCreatorWaypoints(event.oldIndex, event.newIndex)
    });
  }
}

async function replaceCreatorWaypoint(index, place) {
  if (creator.isRouting || !place || index < 0 || index >= creator.waypoints.length) return;
  pushUndoState();
  creator.waypoints[index] = L.latLng(place.lat, place.lon);
  creator.waypointMeta[index].label = place.label;
  rebuildAllMarkers();
  if (creator.waypoints.length > 1) {
    if (!await recalculateSegmentsAround(index)) return;
  } else updateCreatorStats();
  creator.map?.flyTo([place.lat, place.lon], 14, { duration: 0.8 });
}

async function rebuildCreatorRouteSegments(previous) {
  const segments = [];
  for (let index = 1; index < creator.waypoints.length; index++) {
    const from = creator.waypoints[index - 1];
    const to = creator.waypoints[index];
    const old = previous?.waypointMeta.findIndex((m,i) =>
      m.id === creator.waypointMeta[index-1].id && previous.waypointMeta[i+1]?.id === creator.waypointMeta[index].id);
    segments.push(old >= 0 ? previous.routeSegments[old] : await calculateLeg(from,to));
  }
  creator.routeSegments = segments;
}

async function reorderCreatorWaypoints(fromIndex, toIndex) {
  if (creator.isRouting || fromIndex === toIndex || fromIndex == null || toIndex == null) {
    renderWaypointList();
    return;
  }
  pushUndoState();
  const previousState = creator.undoStack[creator.undoStack.length - 1];
  const [waypoint] = creator.waypoints.splice(fromIndex, 1);
  const [meta] = creator.waypointMeta.splice(fromIndex, 1);
  creator.waypoints.splice(toIndex, 0, waypoint);
  creator.waypointMeta.splice(toIndex, 0, meta);
  creator.isRouting = true;
  showRoutingSpinner(true);
  renderWaypointList();
  try {
    await rebuildCreatorRouteSegments(previousState);
    rebuildAllMarkers();
    rebuildPolyline();
    updateMidpoints();
    updateCreatorStats();
  } catch (error) {
    creator.undoStack.pop();
    restorePlan(previousState);
    showCreatorNotice('No se pudo recalcular el nuevo orden.', 'warning');
  } finally {
    creator.isRouting = false;
    showRoutingSpinner(false);
  }
}


// =============================================
// 8. STATS & LIVE CHART
// =============================================

function updateCreatorStats() {
  refreshSmartPlan();
  const allPoints = getAllFlatPoints();
  renderWaypointList();
  persistDraft();
  ui('btnRedo').disabled = !redoPlans.length;
  let dist = 0;
  let gain = 0;

  for (let i = 1; i < allPoints.length; i++) {
    dist += haversineDistanceCreator(allPoints[i - 1][0], allPoints[i - 1][1], allPoints[i][0], allPoints[i][1]);
    const diff = (allPoints[i][2] || 0) - (allPoints[i - 1][2] || 0);
    // Ignore micro elevation jitter under 1 meter
    if (diff >= 1.0) gain += diff;
  }

  creator.totalDistance = dist;
  creator.elevationGain = Math.round(gain);

  const distEl = document.getElementById('creatorDistance');
  if (distEl) distEl.textContent = dist.toFixed(2) + ' km';

  const eleEl = document.getElementById('creatorEleGain');
  if (eleEl) eleEl.textContent = Math.round(gain) + ' m';

  const pointsEl = document.getElementById('creatorPoints');
  if (pointsEl) pointsEl.textContent = creator.waypoints.length;

  // Update kilometer milestone badges on map
  updateKilometerMarkers(allPoints, dist);

  // Enable/disable buttons
  const hasPoints = creator.waypoints.length > 0;
  const hasTrack = creator.waypoints.length >= 2;
  document.getElementById('btnUndo').disabled = creator.undoStack.length === 0;
  ui('btnRecalculate').disabled = !hasTrack;
  document.getElementById('btnReturnToStart').disabled = !hasTrack;
  document.getElementById('btnReverseTrack').disabled = !hasTrack;
  document.getElementById('btnDeletePoint').disabled = !hasPoints;
  document.getElementById('btnClearTrack').disabled = !hasPoints;
  document.getElementById('btnSaveCreated').disabled = !hasTrack;
  document.getElementById('btnDownloadCreated').disabled = !hasTrack;
  document.getElementById('btnAnalyzeCreated').disabled = !hasTrack;
  if (!hasPoints && creator.deleteMode) {
    creator.deleteMode = false;
    document.getElementById('btnDeletePoint')?.classList.remove('is-active');
  }

  // Render live elevation chart
  renderCreatorChart(allPoints);
  scheduleCreatorSurfaceAnalysis(allPoints);
  scheduleCreatorFountains(allPoints);
}

function renderCreatorChart(allPoints) {
  creator.hoverPoint?.remove();
  creator.hoverPoint = null;
  const noDataMsg = document.getElementById('noDataMessageCrear');

  if (!creator.chart) return;

  if (allPoints.length < 2) {
    if (noDataMsg) noDataMsg.classList.remove('hidden');
    creator.chart.clear();
    return;
  }

  if (noDataMsg) noDataMsg.classList.add('hidden');

  // Build chart series data [dist, ele]
  let currentDist = 0;
  const chartData = [[0, allPoints[0][2] || 0]];

  for (let i = 1; i < allPoints.length; i++) {
    currentDist += haversineDistanceCreator(allPoints[i - 1][0], allPoints[i - 1][1], allPoints[i][0], allPoints[i][1]);
    chartData.push([parseFloat(currentDist.toFixed(2)), Math.round(allPoints[i][2] || 0)]);
  }

  creator.chart.setOption({
    grid: { left: '12%', right: '5%', bottom: '15%', top: '10%' },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(255, 255, 255, 0.95)',
      borderColor: '#e2e8f0',
      textStyle: { fontSize: 12, fontFamily: 'Inter' },
      formatter: (params) => {
        const p = allPoints[params[0]?.dataIndex];
        if (!p) return '';
        creator.hoverPoint ||= L.circleMarker(p.slice(0,2), {radius:6,color:'white',fillColor:'#146b47',fillOpacity:1,interactive:false});
        creator.hoverPoint.setLatLng(p.slice(0,2)).addTo(creator.map);
        const d = params[0].value[0];
        const ele = params[0].value[1];
        return `<b>Dist.:</b> ${d.toFixed(2)} km<br><b>Alt.:</b> ${ele} m`;
      }
    },
    xAxis: {
      type: 'value',
      name: 'km',
      splitLine: { show: false },
      axisLabel: { fontSize: 10, fontFamily: 'Inter' }
    },
    yAxis: {
      type: 'value',
      name: 'm',
      scale: true,
      axisLabel: { fontSize: 10, fontFamily: 'Inter' }
    },
    dataZoom: [
      { type: 'inside' }
    ],
    series: [{
      type: 'line',
      data: chartData,
      symbol: 'none',
      smooth: true,
      lineStyle: { width: 2.5, color: '#10b981' },
      areaStyle: {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(16, 185, 129, 0.5)' },
          { offset: 1, color: 'rgba(16, 185, 129, 0.02)' }
        ])
      }
    }]
  }, true);
}

function haversineDistanceCreator(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}


// =============================================
// 9. GPX GENERATION
// =============================================

function generateCreatorGPX(name) {
  const allPoints = getAllFlatPoints();
  if (allPoints.length < 2) return null;

  const now = new Date().toISOString();
  let trkpts = '';

  for (const p of allPoints) {
    const lat = p[0].toFixed(7);
    const lon = p[1].toFixed(7);
    const ele = (p[2] || 0).toFixed(1);
    trkpts += `      <trkpt lat="${lat}" lon="${lon}"><ele>${ele}</ele></trkpt>\n`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="GPX Tracker Creator"
  xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${escapeXml(name)}</name>
    <time>${now}</time>
  </metadata>
  <trk>
    <name>${escapeXml(name)}</name>
    <trkseg>
${trkpts}    </trkseg>
  </trk>
</gpx>`;
}

function escapeXml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}


// =============================================
// 10. SAVE & DOWNLOAD
// =============================================

function downloadCreatedTrack() {
  if (creator.isRouting) return;
  if (creator.waypoints.length < 2) return;

  const nameInput = document.getElementById('creatorTrackName');
  const name = (nameInput?.value || '').trim() || 'Track creado ' + new Date().toLocaleDateString('es-ES');

  const gpxContent = generateCreatorGPX(name);
  if (!gpxContent) return;

  // Reuse global downloadGPX function
  downloadGPX(gpxContent, name + '.gpx');
}


// =============================================
// 11. UI HELPERS
// =============================================

function showRoutingSpinner(show) {
  if (show) clearSmartPreview();
  ui('planPanel').inert = show;
  const spinner = document.getElementById('routingSpinner');
  if (spinner) {
    spinner.classList.toggle('hidden', !show);
  }
}

function showCreatorNotice(message, type = 'info') {
  const status = document.getElementById('creatorSaveStatus');
  if (!status) return;
  status.className = `creator-map-notice ${type === 'warning' ? 'is-warning' : ''}`;
  status.textContent = message;
  clearTimeout(showCreatorNotice.timer);
  showCreatorNotice.timer = setTimeout(() => {
    if (status.textContent === message) status.textContent = '';
  }, 5500);
}


// Editable plans keep raw segments, including manual sections and unsmoothed elevations.
const redoPlans = [];
const ui = id => document.getElementById(id);
function capturePlan() {
  const {waypoints, waypointMeta, routeSegments, mode, profile, editingTrackId} = creator;
  return {version:1, mode, profile, criteria:{...creator.criteria}, editingTrackId, name:ui('creatorTrackName').value,
    waypoints:waypoints.map(p => [p.lat,p.lng]), waypointMeta:waypointMeta.map(m => ({...m})),
    routeSegments:routeSegments.slice()};
}

function validPlan(p) {
  return p?.version === 1 && Array.isArray(p.waypoints) &&
    p.waypoints.every(w => Array.isArray(w) && w.length === 2 && w.every(Number.isFinite)) &&
    p.waypointMeta?.length === p.waypoints.length &&
    p.waypointMeta.every(m => typeof m?.label === 'string') &&
    p.routeSegments?.length === Math.max(0,p.waypoints.length-1) &&
    p.routeSegments.every(seg => Array.isArray(seg) && seg.length >= 2 &&
      seg.every(x => Number.isFinite(x?.[0]) && Number.isFinite(x?.[1]))) &&
    ['road','manual'].includes(p.mode) && Array.from(ui('creatorProfile').options).some(o => o.value === p.profile);
}

function restorePlan(plan) {
  creator.waypoints = plan.waypoints.map(w => L.latLng(w));
  creator.waypointMeta = plan.waypointMeta.map(m => ({...m}));
  creator.routeSegments = plan.routeSegments.slice();
  creator.mode = plan.mode;
  creator.profile = plan.profile;
  restoreCriteria(plan.criteria);
  creator.editingTrackId = plan.editingTrackId;
  ui('creatorTrackName').value = plan.name;
  ui('creatorModeToggle').checked = plan.mode === 'road';
  ui('profileSelector').style.display = plan.mode === 'road' ? 'block' : 'none';
  ui('creatorProfile').value = plan.profile;
  rebuildAllMarkers();
  rebuildPolyline();
  updateMidpoints();
  updateCreatorStats();
}

const draftDB = () => draftDB.connection ||= openDatabase('gpx-planner-drafts');
let draftQueue = Promise.resolve();
let draftRevision = 0;
const draftKey = () => ownerId() || 'local';
function persistDraft(clear = false) {
  const plan = capturePlan();
  if (!validPlan(plan)) return;
  const id = draftKey();
  const revision = ++draftRevision;
  draftQueue = draftQueue.then(async () => {
    if (revision !== draftRevision) return;
    const db = await draftDB();
    await writeRows(db, clear || !plan.waypoints.length ? [] : [{id,plan}], [id]);
  }).catch(() => showCreatorNotice('No hay espacio para el borrador. Descarga el GPX.', 'warning'));
}
async function recoverDraft() {
  const revision = draftRevision;
  const drafts = await readRows(await draftDB());
  const draft = drafts.find(d => d.id === draftKey());
  if (revision !== draftRevision || creator.waypoints.length || !validPlan(draft?.plan)) return;
  restorePlan(draft.plan);
  fitCreatorRoute();
  showCreatorNotice('Borrador recuperado en este dispositivo');
}

function travelHistory(from, to) {
  if (creator.isRouting || !from.length) return;
  to.push(capturePlan());
  restorePlan(from.pop());
}

async function changeActivity(profile, force = false) {
  if (creator.isRouting) { ui('creatorProfile').value = creator.profile; return; }
  if (!force && profile === creator.profile) return;
  if (!creator.routeSegments.length || creator.mode === 'manual') {
    creator.profile = profile;
    updateCreatorStats();
    return;
  }
  if (!confirm('¿Recalcular toda la ruta con esta actividad? También se sustituirán los tramos manuales. Puedes deshacerlo.')) {
    ui('creatorProfile').value = creator.profile;
    return;
  }
  pushUndoState();
  creator.profile = profile;
  creator.isRouting = true;
  showRoutingSpinner(true);
  try {
    await rebuildCreatorRouteSegments();
    rebuildPolyline();
    updateMidpoints();
    updateCreatorStats();
    fitCreatorRoute();
    showCreatorNotice('Ruta recalculada. Puedes deshacer el cambio.');
  } catch {
    restorePlan(creator.undoStack.pop());
    showCreatorNotice('No se pudo recalcular. Se conserva el recorrido anterior.', 'warning');
  } finally {
    creator.isRouting = false;
    showRoutingSpinner(false);
  }
}

function nearestLeg(point) {
  let best = Infinity, leg = 0;
  const project = p => creator.map.latLngToLayerPoint(p);
  const target = project(point);
  creator.routeSegments.forEach((segment,i) => {
    let a = project(segment[0]);
    for (const p of segment.slice(1)) {
      const b = project(p);
      const distance = L.LineUtil.pointToSegmentDistance(target,a,b);
      if (distance < best) { leg = i; best = distance; }
      a = b;
    }
  });
  return leg + 1;
}

function routeMenu(point) {
  if (creator.isRouting || creator.deleteMode) return;
  const menu = document.createElement('div');
  menu.className = 'route-menu';
  const action = (label, run) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      creator.map.closePopup();
      if (!creator.isRouting) run();
    };
    menu.append(button);
  };
  if (creator.routeSegments.length) action('Insertar en el tramo más cercano', () => insertWaypointAt(nearestLeg(point),point));
  if (creator.waypoints.length) action('Empezar aquí', () => insertWaypointAt(0,point));
  action(creator.waypoints.length ? 'Terminar aquí' : 'Empezar aquí', () => addWaypoint(point));
  L.popup({autoPanPaddingTopLeft:plannerPadding().paddingTopLeft}).setLatLng(point).setContent(menu).openOn(creator.map);
}

function plannerPadding() {
  const desktop = matchMedia('(min-width:901px)').matches;
  const panel = ui('vistaCrear').classList.contains('panel-closed') ? 0 : 390;
  const profile = ui('profileDock').offsetHeight;
  return {paddingTopLeft:[desktop ? panel+45 : 32,75],paddingBottomRight:[45,profile+38]};
}

function setupWorkspace() {
  const view = ui('vistaCrear');
  ui('chartCrear').addEventListener('pointerleave', () => creator.hoverPoint?.remove());
  const toggle = (id, cls, inverted) => {
    ui(id).onclick = () => {
      const active = view.classList.toggle(cls);
      ui(id).setAttribute('aria-expanded', String(inverted ? !active : active));
      creator.hoverPoint?.remove();
      creator.chart?.resize();
      creator.map.invalidateSize();
      if (creator.polyline) fitCreatorRoute();
    };
  };
  toggle('togglePlan','panel-closed',true);
  toggle('toggleProfile','profile-open',false);
  ui('btnRecalculate').onclick = () => changeActivity(creator.profile, true);
  ui('btnRedo').onclick = () => travelHistory(redoPlans,creator.undoStack);
  ui('creatorTrackName').addEventListener('input', () => persistDraft());
  creator.map.on('contextmenu', event => routeMenu(event.latlng));
  recoverDraft().catch(() => showCreatorNotice('Borrador local no disponible','warning'));
}

function addVectorMap(osm, layers, target = creator.map, activate = true) {
  if (!L.maplibreGL || !window.maplibregl) return;
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) return;
  probe.getExtension('WEBGL_lose_context')?.loseContext();
  const vector = L.maplibreGL({
    style:'https://tiles.openfreemap.org/styles/liberty', interactive:false,
    attribution:'<a href="https://openfreemap.org/">OpenFreeMap</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  });
  layers['Vectorial · OpenFreeMap'] = vector;
  vector.on('add', () => {
    const gl = vector.getMaplibreMap();
    const fallback = () => {
      if (target.hasLayer(vector) && vector.getMaplibreMap() === gl) {
        target.removeLayer(vector);
        osm.addTo(target);
        if (target === creator.map) showCreatorNotice('Mapa vectorial no disponible. Usando OpenStreetMap.');
      }
    };
    const timeout = setTimeout(fallback, 12000);
    gl.once('load', () => clearTimeout(timeout));
    gl.once('remove', () => clearTimeout(timeout));
    gl.on('error', event => {
      if (!event.sourceId && !gl.isStyleLoaded()) fallback();
    });
  });
  if (!activate) return;
  try {
    vector.addTo(target);
    target.removeLayer(osm);
  } catch {
    if (target.hasLayer(vector)) target.removeLayer(vector);
    osm.addTo(target);
  }
}

function startLineDrag(event) {
  if (creator.isRouting || creator.deleteMode || event.originalEvent.button !== 0) return;
  const map = creator.map;
  const index = nearestLeg(event.latlng);
  const a = creator.waypoints[index-1], b = creator.waypoints[index];
  if (!a || !b) return;
  map.dragging.disable();
  let preview;
  function move(e) {
    const p = map.mouseEventToLatLng(e);
    if (!preview && map.latLngToContainerPoint(p).distanceTo(event.containerPoint) < 6) return;
    if (!preview) preview = L.polyline([], {interactive:false,color:'#146b47',dashArray:'6 6'}).addTo(map);
    preview.setLatLngs([a,p,b]);
  }
  function finish(e) {
    document.removeEventListener('mousemove',move);
    document.removeEventListener('mouseup',finish);
    window.removeEventListener('blur',finish);
    map.dragging.enable();
    if (!preview) return;
    map.removeLayer(preview);
    if (e.type === 'mouseup' && map.getContainer().contains(e.target)) insertWaypointAt(index,map.mouseEventToLatLng(e));
  }
  document.addEventListener('mousemove',move);
  document.addEventListener('mouseup',finish);
  window.addEventListener('blur',finish);
}
