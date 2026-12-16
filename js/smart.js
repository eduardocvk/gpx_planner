// Smart planning uses temporary overlays until the user applies a proposal.
const smart = { tool:'variants', generation:0, overlays:null, selected:null };
const criterionIds = ['avoidFerry','avoidSteps','avoidMajor','avoidDirt','avoidSteep'];
const poiCategories = {
  water:['Agua potable','["amenity"="drinking_water"]["drinking_water"!="no"]','["amenity"="fountain"]["drinking_water"="yes"]','["natural"="spring"]["drinking_water"="yes"]'],
  shops:['Alimentación','["shop"~"^(supermarket|convenience|bakery|grocery)$"]'],
  picnic:['Merenderos','["tourism"="picnic_site"]','["leisure"="picnic_table"]'],
  health:['Farmacias y salud','["amenity"~"^(pharmacy|clinic|hospital|doctors)$"]'],
  toilets:['Aseos','["amenity"="toilets"]'],
  food:['Bares, cafés y restaurantes','["amenity"~"^(cafe|restaurant|bar|pub|fast_food)$"]'],
  bike:['Servicios de bicicleta','["shop"="bicycle"]','["amenity"="bicycle_repair_station"]'],
  nature:['Miradores y cumbres','["tourism"="viewpoint"]','["natural"~"^(peak|saddle)$"]','["waterway"="waterfall"]'],
  rail:['Estación','["railway"~"^(station|halt)$"]'],
  parking:['Aparcamiento','["amenity"="parking"]["access"!="private"]'],
  sleep:['Alojamiento','["tourism"~"^(hotel|hostel|camp_site|guest_house|alpine_hut)$"]','["amenity"="shelter"]'],
  sights:['Patrimonio','["historic"~"^(castle|monument|ruins|memorial)$"]','["tourism"="museum"]']
};

function poiQuery(category,bbox) {
  const filters=[].concat(category).flatMap(t=>poiCategories[t].slice(1));
  return '[out:json][timeout:10];(' + filters.map(f=>'nwr'+f+'('+bbox+');').join('') + ');out center tags;';
}

function restoreCriteria(settings = {}) {
  creator.criteria = {};
  for (const id of criterionIds) creator.criteria[id] = ui(id).checked = settings?.[id] === true;
}

function configureDirections(body, criteria, alternatives) {
  const avoid = [];
  if (criteria.avoidFerry) avoid.push('ferries');
  if (criteria.avoidSteps && creator.profile.startsWith('cycling')) avoid.push('steps');
  if (avoid.length) body.options = {...body.options,avoid_features:avoid};
  body.extra_info = ['surface','waytype','steepness'];
  if (alternatives) body.alternative_routes = {target_count:3,weight_factor:1.6,share_factor:0.75};
  return body;
}

function matchesCriteria({extras}, criteria) {
  const excluded = (key, test) => extras[key]?.values?.some(([, , code])=>test(code));
  if (criteria.avoidMajor && excluded('waytype', n=>n===1)) return false;
  if (criteria.avoidDirt && excluded('surface', n=>[2,8,9,10,11,12,15,16,17].includes(n))) return false;
  if (criteria.avoidSteep && excluded('steepness', n=>Math.abs(n)>=4)) return false;
  return true;
}

function describeRoute(route) {
  const points = route.points;
  let km=0, ascent=0, peak=null, left=0;
  route.distances = [0];
  const clean = cleanElevations(points);
  for (let i=1;i<points.length;i++) {
    const a=clean[i-1], b=clean[i];
    km += haversineDistanceCreator(a[0],a[1],b[0],b[1]);
    if (b[2]-a[2]>=1) ascent += b[2]-a[2];
    // Maximum uphill grade over a window of at least 100 m.
    while (km-route.distances[left+1]>=0.1) left++;
    const span=km-route.distances[left];
    if (span>=0.1) peak=Math.max(peak ?? 0,(b[2]-clean[left][2])/(10*span));
    route.distances.push(km);
  }
  route.km = km;
  const hasHeight=route.hasElevation ?? points.every(p=>Number.isFinite(p[2]));
  route.ascent=hasHeight ? Math.round(ascent) : null;
  route.label=km.toFixed(2)+' km · '+(hasHeight ? '+'+route.ascent+' m' : 'sin altitud');
  const paved=new Set([1,3,4,5,6,7,14,18]), unpaved=new Set([2,8,9,10,11,12,13,15,16,17]);
  let hard=0, soft=0;
  for (const [from,to,code] of route.extras?.surface?.values || []) {
    const length=route.distances[to]-route.distances[from];
    if (!(length>0)) continue;
    if (paved.has(code)) hard+=length;
    if (unpaved.has(code)) soft+=length;
  }
  const surface=hard+soft ? Math.round(100*hard/km)+' % pavimentado · '+Math.round(100*soft/km)+' % sin pavimentar'+
    (km-hard-soft>km*0.005 ? ' · resto desconocido' : '') : 'Sin datos de firme';
  route.detail='Pendiente máx. (≥100 m) '+(hasHeight && peak!==null ? peak.toFixed(1)+' %' : '—')+' · '+surface;
  return route;
}

// Prefer the requested side of the starting point using the actual geometry.
function loopBearing(route) {
  const [lat,lon] = route.points[0];
  let far=0, angle=0;
  for (const [y,x] of route.points) {
    const dx=(x-lon)*Math.cos(lat*Math.PI/180), dy=y-lat;
    const r=dx*dx+dy*dy;
    if (r>far) { far=r; angle=Math.atan2(dx,dy)*180/Math.PI; }
  }
  return (angle+360)%360;
}

async function proposeLoops(start, km, heading, generation, target=null) {
  const routes=[];
  const base=Math.floor(Math.random()*100000);
  for (let i=0;i<3 && generation===smart.generation;i++) {
    const body = configureDirections({
      coordinates:[[start.lng,start.lat]], elevation:true,
      options:{round_trip:{length:km*1000,points:3,seed:base+i}}
    },creator.criteria,false);
    let route;
    try {
      [route] = await requestDirections(body);
    } catch (error) {
      if (routes.length) break;
      throw error;
    }
    if (!matchesCriteria(route,creator.criteria) || route.points.length<5) continue;
    const first=route.points[0],last=route.points.at(-1);
    if (haversineDistanceCreator(first[0],first[1],last[0],last[1])>0.05) continue;
    describeRoute(route);
    const bearing=loopBearing(route);
    const deviation=Math.abs((bearing-Number(heading)+540)%360-180);
    route.score=Math.abs(route.km-km)/km+(heading==='' ? 0 : deviation/90);
    if (target!==null) {
      route.score+=route.ascent===null ? Infinity : Math.abs(route.ascent-target)/Math.max(100,target);
      route.detail+=(route.ascent===null ? ' · Desnivel desconocido' :
        ' · '+(route.ascent>target?'+':'')+(route.ascent-target)+' m respecto al objetivo');
    }
    route.label += ' · '+['N','NE','E','SE','S','SO','O','NO'][Math.round(bearing/45)%8];
    routes.push(route);
  }
  return routes.sort((a,b)=>a.score-b.score);
}

function splitLoop(route) {
  const cuts=[0];
  for (let i=1;i<4;i++) {
    const index=route.distances.findIndex(d=>d>=route.km*i/4);
    if (index>cuts.at(-1) && index<route.points.length-1) cuts.push(index);
  }
  cuts.push(route.points.length-1);
  return cuts.slice(1).map((end,i)=>route.points.slice(cuts[i],end+1));
}

function clearSmartPreview() {
  smart.generation++;
  smart.controller?.abort();
  smart.controller=null;
  ui('smartStop').hidden=true;
  smart.overlays?.clearLayers();
  smart.selected=null;
  ui('smartResults').replaceChildren();
  ui('smartActions').hidden=true;
  ui('smartStatus').textContent='';
  ui('smartFind').disabled=false;
}

function refreshSmartPlan() {
  clearSmartPreview();
  const leg = ui('smartLeg');
  const previous = leg.value;
  leg.replaceChildren();
  creator.routeSegments.forEach((_,i)=>leg.add(new Option(indexToLetter(i)+' → '+indexToLetter(i+1),i)));
  if (!leg.length) leg.add(new Option('Añade dos puntos',''));
  else if (previous!=='' && Number(previous)<leg.length) leg.value=previous;
  ui('stepsOption').hidden=!creator.profile.startsWith('cycling');
  ui('avoidPanel').hidden=smart.tool==='places';
  ui('smartFind').textContent={variants:'Buscar alternativas',loop:'Proponer circulares',places:'Buscar lugares'}[smart.tool];
}

function setupSmartPlan() {
  smart.overlays=L.layerGroup().addTo(creator.map);
  for (const [id,[name]] of Object.entries(poiCategories)) {
    const label=document.createElement('label');
    const input=document.createElement('input');
    input.type='checkbox';
    input.value=id;
    input.checked=id==='water';
    label.append(input,name);
    ui('poiTypes').append(label);
  }
  ui('smartStop').onclick=clearSmartPreview;
  restoreCriteria();
  refreshSmartPlan();
  ui('smartPlan').addEventListener('toggle',()=>{
    if (!ui('smartPlan').open) clearSmartPreview();
  });
  for (const button of document.querySelectorAll('#smartPlan [data-tool]')) {
    button.onclick=()=>{
      smart.tool=button.dataset.tool;
      for (const other of document.querySelectorAll('#smartPlan [data-tool]')) {
        const active=other===button;
        other.setAttribute('aria-pressed',String(active));
        ui(other.dataset.tool).hidden=!active;
      }
      refreshSmartPlan();
    };
  }
  ui('smartPlan').addEventListener('change',e=>{
    clearSmartPreview();
    ui('poiRadiusLabel').hidden=ui('poiScope').value==='map';
    if (criterionIds.includes(e.target.id)) {
      creator.criteria[e.target.id]=e.target.checked;
      persistDraft();
      ui('smartStatus').textContent='Para aplicar los cambios al recorrido actual, pulsa Recalcular por vías y sendas.';
    }
  });
  ui('smartFind').onclick=findProposals;
  ui('smartCancel').onclick=clearSmartPreview;
  ui('smartMap').onclick=()=>ui('mapCrear').scrollIntoView({block:'center',behavior:'smooth'});
  ui('smartApply').onclick=applyProposal;
}

function previewChoices(choices, isPoi) {
  smart.overlays.clearLayers();
  ui('smartResults').replaceChildren();
  smart.selected=null;
  ui('smartActions').hidden=true;
  if (!choices.length) return;
  const colors=['#dd5318','#853ed3','#007967'];
  const list=ui('smartResults');
  const entries=[];
  function select(index, focus) {
    const selected=entries[index];
    smart.selected=selected.choice;
    ui('smartApply').disabled=!!selected.choice.current;
    ui('smartApply').textContent=selected.choice.current ? 'Ruta actual' : isPoi ? 'Añadir parada' : 'Usar ruta';
    ui('smartActions').hidden=false;
    entries.forEach(({button,shape},i)=>{
      button.setAttribute('aria-pressed',String(i===index));
      shape.setStyle(isPoi ? {radius:i===index ? 10 : 6,fillOpacity:i===index?1:0.7} :
        {opacity:i===index?1:0.55, weight:i===index?6:4, dashArray:i===index?'':'6 6'});
    });
    selected.shape.bringToFront();
    if (isPoi && focus) {
      selected.shape.openTooltip();
      creator.map.panTo(selected.shape.getLatLng());
    }
  }
  choices.forEach((choice,i)=>{
    const color=isPoi?'#126844':colors[i%colors.length];
    const shape=isPoi ? L.circleMarker([choice.lat,choice.lon],{color:'white',fillColor:color,weight:2,bubblingMouseEvents:false})
      : L.polyline(choice.points,{color,bubblingMouseEvents:false});
    shape.addTo(smart.overlays);
    const button=document.createElement('button');
    button.textContent=(i+1)+'. '+choice.label;
    if (choice.detail) {
      const detail=document.createElement('small');
      detail.textContent=choice.detail;
      button.append(detail);
    }
    button.style.borderLeft='5px solid '+color;
    button.onclick=()=>select(i,true);
    const tooltip=document.createElement('span');
    tooltip.textContent=choice.label;
    tooltip.style.cssText='display:block;max-width:180px;white-space:normal;overflow-wrap:anywhere';
    shape.bindTooltip(tooltip);
    shape.on('click',()=>{
      select(i,false);
      button.scrollIntoView({block:'nearest'});
    });
    list.append(button);
    entries.push({shape,button,choice});
  });
  select(0,false);
  const bounds=L.latLngBounds([]);
  entries.forEach(({shape})=>bounds.extend(isPoi?shape.getLatLng():shape.getBounds()));
  creator.map.fitBounds(bounds,{...plannerPadding(),maxZoom:16});
}

async function findProposals() {
  if (creator.isRouting) return;
  clearSmartPreview();
  const generation=smart.generation;
  const status=ui('smartStatus');
  const start=creator.waypoints[0];
  const isPoi=smart.tool==='places';
  if (!start && !(isPoi && ui('poiScope').value==='map')) { status.textContent='Marca primero el inicio en el mapa.'; return; }
  if (creator.mode==='manual' && !isPoi) { status.textContent='Activa Vías / Sendas para calcular rutas.'; return; }
  ui('smartFind').disabled=true;
  status.textContent='Buscando…';
  try {
    let choices;
    if (isPoi) {
      const types=[...ui('poiTypes').querySelectorAll('input:checked')].map(input=>input.value);
      if (!types.length) throw new Error('Selecciona al menos una categoría.');
      const scope=ui('poiScope').value, radius=Number(ui('poiRadius').value);
      const order=ui('poiOrder').value;
      const points=creator.routeSegments.length?getAllFlatPoints():start?[[start.lat,start.lng]]:[];
      const view=creator.map.getBounds();
      const bounds=scope==='map' ? [view.getSouth(),view.getWest(),view.getNorth(),view.getEast()] : null;
      smart.controller=new AbortController();
      ui('smartStop').hidden=false;
      const show=(items,final)=>{
        const key=points.length<2 || order==='near' ? 'distance' : order==='offset' ? 'offset' : 'pass';
        items.sort((a,b)=>a[key]-b[key] || a.offset-b.offset);
        const rows=items.slice(0,60).map(p=>{
          const category=poiCategories[p.type][0];
          const position=points.length>1 ? 'Km '+p.pass.toFixed(1)+' · '+Math.round(p.offset)+' m del trazado' :
            Math.round(p.distance)+' m del '+(bounds?'centro':'inicio');
          return {...p,label:p.name || category,detail:(p.name ? category+' · ' : '')+position};
        });
        if (final) previewChoices(rows,true);
        else {
          ui('smartResults').replaceChildren(...rows.map(row=>{
            const line=document.createElement('p');
            line.textContent=row.label+' · '+row.detail;
            return line;
          }));
        }
      };
      const progress=(items,i,total)=>{
        if (generation!==smart.generation) return;
        status.textContent='Consulta '+i+' de '+total+' · '+items.length+' lugares';
        show(items,false);
      };
      const {items,failed,limited}=await searchPois(points,{types,radius,scope,bounds,progress,signal:smart.controller.signal});
      if (generation!==smart.generation) return;
      show(items,true);
      status.textContent=(items.length ? items.length+' lugares'+(items.length>60?' · Primeros 60':'')+'. ' :
        'Sin coincidencias en las zonas consultadas. ')+(failed ? 'Consultas pendientes: '+failed+'. Vuelve a buscar para reintentar. ' : '')+
        (limited ? 'Resultados limitados por el proveedor. Reduce la zona o las categorías.' : '');
      return;
    } else if (smart.tool==='loop') {
      if (!ui('loopKm').value || !ui('loopKm').checkValidity()) throw new Error('Elige entre 1 y 100 km enteros.');
      const goal=ui('loopAscent');
      if (!goal.checkValidity()) throw new Error('Introduce un desnivel entero de cero o más metros.');
      choices=await proposeLoops(start,Number(ui('loopKm').value),ui('loopHeading').value,generation,goal.value===''?null:Number(goal.value));
    } else {
      const i=Number(ui('smartLeg').value);
      const a=creator.waypoints[i], b=creator.waypoints[i+1];
      if (!b) throw new Error('Marca dos puntos para comparar recorridos.');
      const body=configureDirections({coordinates:[[a.lng,a.lat],[b.lng,b.lat]],elevation:true},creator.criteria,true);
      const segment=creator.routeSegments[i];
      choices=(await requestDirections(body)).filter(r=>matchesCriteria(r,creator.criteria)).map(describeRoute);
      for (const route of choices) {
        route.current=segment.length===route.points.length && segment.every(([lat,lon],j)=>
          lat===route.points[j][0] && lon===route.points[j][1]);
        if (route.current) route.label+=' · Actual';
      }
      choices.sort((a,b)=>Number(a.current)-Number(b.current));
    }
    if (generation!==smart.generation) return;
    choices=Array.from(new Map(choices.map(c=>[JSON.stringify(c.points),c])).values());
    if (!choices.length) throw new Error('Sin propuestas compatibles. Prueba otros filtros o puntos.');
    status.textContent=
      choices.length===1 && choices[0].current ? 'Solo se encontró el trazado actual. Prueba otro tramo o añade una parada.' :
      choices.length===1 ? 'Solo hay una propuesta disponible.' : 'Elige una propuesta para verla en el mapa.';
    previewChoices(choices.slice(0,60),false);
  } catch (error) {
    if (generation===smart.generation) status.textContent=error.message;
  } finally {
    if (generation===smart.generation) {
      ui('smartFind').disabled=false;
      ui('smartStop').hidden=true;
      smart.controller=null;
    }
  }
}

async function applyProposal() {
  const choice=smart.selected;
  if (!choice || choice.current || creator.isRouting) return;
  if (smart.tool==='places') {
    const point=L.latLng(choice.lat,choice.lon);
    clearSmartPreview();
    if (creator.routeSegments.length) await insertWaypointAt(nearestLeg(point),point,choice.label);
    else await addWaypoint(point,{label:choice.label});
    return;
  }
  const loop=smart.tool==='loop';
  if (loop && creator.routeSegments.length && !confirm('¿Sustituir el recorrido por la circular desde A? Puedes deshacerlo.')) return;
  const index=Number(ui('smartLeg').value);
  pushUndoState();
  clearSmartPreview();
  if (loop) {
    creator.routeSegments=splitLoop(choice);
    const start=creator.waypoints[0], first=creator.waypointMeta[0];
    creator.waypoints=[start,...creator.routeSegments.slice(1).map(leg=>L.latLng(leg[0].slice(0,2))),start];
    creator.waypointMeta=[first,...creator.routeSegments.slice(1).map((_,i)=>createWaypointMeta('Parada '+(i+1))),createWaypointMeta(first.label)];
  } else {
    creator.routeSegments[index]=choice.points;
  }
  rebuildAllMarkers();
  rebuildPolyline();
  updateMidpoints();
  updateCreatorStats();
  fitCreatorRoute();
  showCreatorNotice(loop?'Circular aplicada':'Tramo actualizado');
}
