// Coordinates are [latitude, longitude] internally and [longitude, latitude] in GeoJSON.
const poiIds = {
  water:[166,565], food:[561,564,566,569,570], bike:[429,585], nature:[627,335,337],
  rail:[597,604], parking:[601], sleep:[101,103,106,107,108,110,175],
  sights:[224,237,240,243,134], shops:[518,451,426,475], picnic:[625,281],
  health:[208,202,204,206], toilets:[179]
};

function poiLocator(points) {
  const km=[0];
  for (let i=1;i<points.length;i++) km.push(km[i-1]+haversineDistanceCreator(
    points[i-1][0],points[i-1][1],points[i][0],points[i][1]));
  return ({lat,lon})=>{
    const scale=111195*Math.cos(lat*Math.PI/180);
    let offset=Infinity, pass=0;
    for (let i=0;i<points.length;i++) {
      const a=points[i], b=points[i+1] || a;
      const x=(a[1]-lon)*scale, y=(a[0]-lat)*111195;
      const dx=(b[1]-a[1])*scale, dy=(b[0]-a[0])*111195;
      const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
      const d=Math.hypot(x+t*dx,y+t*dy);
      if (d<offset) {
        offset=d;
        pass=km[i]+t*((km[i+1] ?? km[i])-km[i]);
      }
    }
    return {pass,offset};
  };
}

// Cover each segment with padded boxes, clipping to a shared grid to bound API area.
function poiBoxes(points,radius,bounds) {
  const cells=new Map();
  function cover(s,w,n,e) {
    const height=0.04;
    // Keep a constant grid throughout a search.
    const step=gridWidth;
    for (let y=Math.floor(s/height);y<=Math.floor(n/height);y++) {
      for (let x=Math.floor(w/step);x<=Math.floor(e/step);x++) {
        const key=x+','+y;
        const old=cells.get(key) || [90,180,-90,-180];
        cells.set(key,[Math.min(old[0],Math.max(s,y*height)),Math.min(old[1],Math.max(w,x*step)),
          Math.max(old[2],Math.min(n,(y+1)*height)),Math.max(old[3],Math.min(e,(x+1)*step))]);
        if (cells.size>120) throw new Error('Zona demasiado grande. Acerca el mapa o reduce el radio o el recorrido.');
      }
    }
  }
  let latitude=bounds ? Math.max(Math.abs(bounds[0]),Math.abs(bounds[2])) : 0;
  for (const p of points) latitude=Math.max(latitude,Math.abs(p[0]));
  const gridWidth=0.05*Math.max(0.1,Math.cos((latitude+0.1)*Math.PI/180));
  if (bounds) cover(...bounds);
  else {
    const dy=radius/111000, dx=dy/Math.max(0.001,Math.cos((latitude+dy)*Math.PI/180));
    points.forEach(([lat,lon],i)=>{
      const [a,b]=points[i-1] || points[i];
      const count=Math.max(1,Math.ceil(Math.max(Math.abs(lat-a),Math.abs(lon-b))/0.015));
      for (let j=0;j<count;j++) {
        const y=a+(lat-a)*j/count, x=b+(lon-b)*j/count;
        const yy=a+(lat-a)*(j+1)/count, xx=b+(lon-b)*(j+1)/count;
        cover(Math.min(y,yy)-dy,Math.min(x,xx)-dx,Math.max(y,yy)+dy,Math.max(x,xx)+dx);
      }
    });
  }
  return [...cells.values()].filter(([s,w,n,e])=>s<n && w<e);
}

async function poiRequest(url,options,signal) {
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort',cancel);
  const timer=setTimeout(cancel,12000);
  try {
    const response=await fetch(url,{...options,signal:controller.signal});
    if (!response.ok) throw new Error('HTTP '+response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
  }
}

// Reserve local storage for the editable plan. Only evict our own POI entries.
function cachePoiBox(key,result) {
  try {
    const data=JSON.stringify(result);
    let size=data.length;
    const entries=[];
    for (let i=0;i<localStorage.length;i++) {
      const name=localStorage.key(i);
      if (!name?.startsWith('poi-v1:') || name===key) continue;
      const value=localStorage.getItem(name);
      const entry=JSON.parse(value);
      size+=value.length;
      entries.push({name,time:entry.time,length:value.length});
    }
    for (const entry of entries.sort((a,b)=>a.time-b.time)) {
      if (size<=750000 && result.time-entry.time<86400000) break;
      localStorage.removeItem(entry.name);
      size-=entry.length;
    }
    if (size<=750000) localStorage.setItem(key,data);
  } catch { /* Optional cache may be unavailable in private browsing. */ }
}

async function poiBox(box,types,ids,signal) {
  const [s,w,n,e]=box;
  const key='poi-v1:'+ids.join(',')+':'+box.join(',');
  try {
    const cached=JSON.parse(localStorage.getItem(key));
    if (cached && Date.now()-cached.time<(cached.items.length ? 86400000 : 300000)) return cached;
  } catch {}
  let items, limited=false;
  try {
    const data=await poiRequest('https://api.heigit.org/openpoiservice/v0/pois',{
      method:'POST',headers:{Authorization:creator.apiKey,'Content-Type':'application/json'},
      body:JSON.stringify({request:'pois',geometry:{bbox:[[w,s],[e,n]]},
        filters:{category_ids:ids},limit:500})
    },signal);
    limited=data.features.length>=500;
    items=data.features.map(({geometry,properties:p})=>{
      const [lon,lat]=geometry.coordinates;
      const type=types.find(t=>poiIds[t].some(id=>p.category_ids?.[id]));
      return {id:p.osm_type+'/'+p.osm_id,lat,lon,type,name:p.osm_tags?.name};
    });
  } catch (error) {
    signal?.throwIfAborted();
    console.warn('Consulta de lugares HeiGIT',error.message);
    const data=await poiRequest('https://overpass.private.coffee/api/interpreter',{
      method:'POST',body:new URLSearchParams({data:poiQuery(types,box.join(','))})
    },signal);
    if (data.remark || !Array.isArray(data.elements)) throw new Error('Respuesta incompleta');
    items=data.elements.map(p=>({
      id:({node:1,way:2,relation:3}[p.type] || p.type)+'/'+p.id,
      lat:p.lat ?? p.center?.lat,lon:p.lon ?? p.center?.lon,name:p.tags?.name,
      type:types.find(t=>poiCategories[t].slice(1).some(filter=>{
        const [,tag,pattern]=filter.match(/^\["([^"]+)"[~=]"([^"]+)"/);
        return new RegExp('^(?:'+pattern+')$').test(p.tags?.[tag] || '');
      })) || types[0]
    }));
  }
  items=items.filter(p=>p.type && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const result={items,limited,time:Date.now()};
  cachePoiBox(key,result);
  return result;
}

async function searchPois(points,{types=['water'],radius=400,scope='route',bounds,signal,progress}={}) {
  const zone=scope==='start' ? points.slice(0,1) : scope==='end' ? points.slice(-1) : points;
  const boxes=poiBoxes(zone,radius,bounds);
  // Share water queries across GPX rounding and small route edits.
  // Expand only the fetch area; distance filtering still uses the original track.
  if (!bounds && types.length===1 && types[0]==='water') {
    for (const box of boxes) {
      for (let i=0;i<4;i++) box[i]=(i<2 ? Math.floor : Math.ceil)(box[i]*1000)/1000;
    }
  }
  // HeiGIT accepts at most five category IDs per request.
  const ids=types.flatMap(t=>poiIds[t]);
  const groups=[];
  for (let i=0;i<ids.length;i+=5) groups.push(ids.slice(i,i+5));
  const total=boxes.length*groups.length;
  const locate=poiLocator(points), near=scope==='route' ? locate : poiLocator(zone);
  const results=new Map();
  let failed=0, limited=false, done=0;
  const requests=boxes.flatMap(box=>groups.map(group=>({box,group})));
  for (const {box,group} of requests) {
    signal?.throwIfAborted();
    let batch;
    const categories=types.filter(t=>poiIds[t].some(id=>group.includes(id)));
    try { batch=await poiBox(box,categories,group,signal); }
    catch (error) {
      signal?.throwIfAborted();
      failed++;
      console.warn('Consulta de lugares fallida',error.message);
    }
    signal?.throwIfAborted();
    if (batch) {
      limited ||= batch.limited;
      for (const item of batch.items) {
        if (results.has(item.id)) continue;
        const position=locate(item);
        const distance=bounds ? 1000*haversineDistanceCreator(item.lat,item.lon,
          (bounds[0]+bounds[2])/2,(bounds[1]+bounds[3])/2) : near===locate ? position.offset : near(item).offset;
        if (bounds || distance<=radius) results.set(item.id,{...item,...position,distance});
      }
    }
    done++;
    if (done<total) progress?.([...results.values()],done,total);
    if (failed===3 && done===3) break;
  }
  if (failed && failed===done) throw new Error('No se pudo consultar el servicio de lugares. Comprueba la conexión y vuelve a buscar.');
  return {items:[...results.values()],failed,limited};
}
