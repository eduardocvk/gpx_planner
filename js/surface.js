// Distances stay in GPX kilometres. ORS "values" contain half-open edge ranges.
const surfaceEdges = new Map();
const surfaceKeyPoint = (lat, lon) => lat.toFixed(7) + ',' + lon.toFixed(7);
function surfaceEdgeKey(a, b) {
  return a < b ? a + ':' + b : b + ':' + a;
}

function classifyHeiSurface(surface, way) {
  if ([9, 10].includes(way)) return 'unknown';
  if (way === 8) return 'trail';
  // "asphalt" is the persisted key for all paved surfaces, including concrete.
  if ([1, 3, 4, 5, 6, 7, 14, 18].includes(surface)) return 'asphalt';
  if (way === 4 || (way === 7 && surface !== 0)) return 'trail';
  if (way === 5 || [2, 8, 9, 10, 11, 12, 13, 15, 16, 17].includes(surface)) return 'track';
  return 'unknown';
}

function surfaceTypesForEdges(extras, count) {
  function expand(name) {
    const codes = new Uint8Array(count);
    for (const [from, to, code] of extras?.[name]?.values || []) {
      if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= count && to > from) {
        codes.fill(code, from, to);
      }
    }
    return codes;
  }
  const surfaces = expand('surface'), ways = expand('waytype');
  return Array.from(surfaces, (code, i) => classifyHeiSurface(code, ways[i]));
}

// Keep the original three-coordinate plan format, including on undo and reversal.
function rememberSurfaceEdges(coords, extras) {
  if (!extras?.surface && !extras?.waytype) return;
  const types = surfaceTypesForEdges(extras, coords.length - 1);
  let prev = surfaceKeyPoint(coords[0][1], coords[0][0]);
  for (let i = 1; i < coords.length; i++) {
    const next = surfaceKeyPoint(coords[i][1], coords[i][0]);
    surfaceEdges.set(surfaceEdgeKey(prev, next), types[i - 1]);
    prev = next;
  }
  while (surfaceEdges.size > 40000) surfaceEdges.delete(surfaceEdges.keys().next().value);
}

function surfaceGeometry(points) {
  let hash = 2166136261, prev;
  const edges = [];
  for (const p of points) {
    const key = surfaceKeyPoint(p.lat, p.lon);
    for (const char of key + ';') hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    if (prev) edges.push(surfaceEdges.get(surfaceEdgeKey(prev, key)));
    prev = key;
  }
  return {key:'surface-v2:' + points.length + ':' + (hash >>> 0), edges};
}

function usableSurface(summary) {
  return ['asphalt', 'track', 'trail'].some(k => summary?.[k]?.km > 0);
}

function surfaceSummary(km, source) {
  const total = Object.values(km).reduce((a, b) => a + b, 0);
  const summary = {source};
  for (const [type, distance] of Object.entries(km)) {
    summary[type] = {km:distance, percentage:total ? distance * 100 / total : 0};
  }
  return summary;
}

function surfaceMessage(summary) {
  if (!usableSurface(summary)) return 'Sin coincidencias fiables';
  const coverage = 100 - summary.unknown.percentage;
  const label = summary.source === 'overpass' ? 'OpenStreetMap' : 'HeiGIT';
  return label + ' · ' + coverage.toFixed(1) + ' % identificado' + (summary.partial ? ' · Parcial' : '');
}

// A directions response is only a candidate, never a replacement for the GPX.
// Compare samples at equivalent progress between consecutive anchors. Reject
// shortcuts, large detours and samples more than 25 m from the original line.
function matchSurfaceLegs(points, anchors, feature, distances, matched) {
  const coords = feature?.geometry?.coordinates;
  const stops = feature?.properties?.way_points;
  if (!coords?.length || stops?.length !== anchors.length) throw Error('Geometría incompleta');
  const types = surfaceTypesForEdges(feature.properties.extras, coords.length - 1);
  const line = [];
  let length = 0;
  for (const [lon,lat] of coords) {
    const prev = line.at(-1);
    if (prev) length += haversineDistance(prev.lat,prev.lon,lat,lon);
    line.push({lat,lon,distance:length});
  }
  for (let j = 1; j < anchors.length; j++) {
    const start = anchors[j-1].distance, span = anchors[j].distance - start;
    const a = stops[j-1], b = stops[j];
    const routed = line[b]?.distance - line[a]?.distance;
    if (!(routed > 0) || Math.abs(span - routed) > Math.max(0.025, span * 0.3)) continue;
    const count = Math.ceil(span / 0.02);
    let edge = a;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const sample = start + t * span;
      if (matched.has(sample)) continue;
      const at = line[a].distance + t * routed;
      while (edge < b - 1 && line[edge+1].distance < at) edge++;
      const type = types[edge];
      if (!type || type === 'unknown') continue;
      const p = interpolateTrackPoint(points, sample);
      const q = interpolateTrackPoint(line, at);
      if (haversineDistance(p.lat,p.lon,q.lat,q.lon) > 0.025) continue;
      matched.add(sample);
      distances[type] += span / count;
      distances.unknown -= span / count;
    }
  }
}

async function matchSurfaceBatch(points, anchors, distances, signal, profile, matched) {
  const response = await fetch('https://api.heigit.org/openrouteservice/v2/directions/'+profile+'/geojson', {
    method:'POST',
    headers:{'Content-Type':'application/json', Authorization:creator.apiKey},
    body:JSON.stringify({coordinates:anchors.map(p=>[p.lon,p.lat]), instructions:false,
      preference:'shortest', extra_info:['surface','waytype']}),
    signal:AbortSignal.any([signal, AbortSignal.timeout(12000)])
  });
  if (!response.ok) {
    const error = Error('HeiGIT HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  const data = await response.json();
  matchSurfaceLegs(points, anchors, data.features?.[0], distances, matched);
}

async function getRouteSurfaceSummary(points, signal, refresh = false) {
  signal.throwIfAborted();
  const {key,edges} = surfaceGeometry(points);
  if (!refresh && edges.includes(undefined)) {
    try {
      const cached = JSON.parse(localStorage.getItem(key));
      if (usableSurface(cached?.summary) && Date.now() - cached.time < 7 * 86400000) return cached.summary;
    } catch {}
  }
  const distances = {asphalt:0,track:0,trail:0,unknown:0};
  const ranges = [];
  for (let i = 0; i < edges.length; i++) {
    const start = points[i].distance, end = points[i+1].distance;
    if (end <= start) continue;
    distances[edges[i] || 'unknown'] += end - start;
    if (edges[i] === undefined) {
      if (ranges.at(-1)?.end === start) ranges.at(-1).end = end;
      else ranges.push({start,end});
    }
  }

  let failures = 0, requests = 0, footRequests = 0, partial = false;
  const spacing = Math.max(0.1, points.at(-1).distance / 320);
  for (const {start,end} of ranges) {
    const count = Math.ceil((end-start)/spacing);
    for (let offset = 0; offset < count; offset += 40) {
      signal.throwIfAborted();
      if (failures >= 2 || requests >= 10) { partial = true; break; }
      const anchors = [];
      for (let j = offset; j <= Math.min(count,offset+40); j++) {
        anchors.push(interpolateTrackPoint(points,start + (end-start)*j/count));
      }
      try {
        requests++;
        const matched = new Set();
        const before = distances.unknown;
        try {
          await matchSurfaceBatch(points,anchors,distances,signal,'cycling-regular',matched);
        } catch (error) {
          // A footpath can be outside the cycling network.
          if (error.status !== 404 || footRequests >= 3) throw error;
        }
        const span = anchors.at(-1).distance - anchors[0].distance;
        if (before - distances.unknown < span * 0.6 && footRequests < 3) {
          footRequests++;
          await matchSurfaceBatch(points,anchors,distances,signal,'foot-walking',matched);
        }
      } catch (error) {
        signal.throwIfAborted();
        failures += [401,403,429].includes(error.status) ? 2 : 1;
        partial = true;
        console.warn('Superficie HeiGIT',error.message);
      }
    }
  }
  signal.throwIfAborted();
  distances.unknown = Math.max(0,distances.unknown);
  let summary = surfaceSummary(distances,'heigit');
  if (!usableSurface(summary)) {
    summary = await overpassSurface(points,signal);
  } else if (partial) {
    summary.partial = true;
  }
  if (usableSurface(summary) && !partial) {
    try { localStorage.setItem(key,JSON.stringify({time:Date.now(),summary})); } catch {}
  }
  return summary;
}
