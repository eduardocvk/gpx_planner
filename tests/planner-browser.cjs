// Run with Playwright available on NODE_PATH. All storage is isolated.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const server = http.createServer((req,res)=>{
  let file = new URL(req.url,'http://localhost').pathname.slice(1) || 'index.html';
  if (!/^(sw.js|index.html|css\/style.css|js\/[\w-]+\.js|manifest.json|icons\/[\w.-]+)$/.test(file)) return res.writeHead(404).end();
  res.setHeader('content-type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/json');
  fs.createReadStream(file).pipe(res);
});
server.listen(0,'127.0.0.1',async ()=>{
  let browser;
  try {
    browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']});
    const p = await browser.newPage({serviceWorkers:'block',viewport:{width:1280,height:800}});
    await p.addInitScript(()=>Object.defineProperty(navigator.serviceWorker,'register',{value:async()=>({scope:'test'})}));
    const errors=[];
    p.on('console',m=>{ if(/Save error|TypeError|WebGL/.test(m.text()))console.log(m.text().slice(0,120)) });
    p.on('pageerror', e=>{errors.push(e.message); console.log(e.message)});
    p.on('requestfailed',r=>{if(r.resourceType()==='script') console.log('script failed',r.url().split('?')[0],r.failure())});
    p.setDefaultTimeout(7500);
    p.on('dialog', d=>d.accept());
    await p.route('**/v2/directions/**',r=>{
      const [a,b]=r.request().postDataJSON().coordinates;
      r.fulfill({json:{features:[{geometry:{coordinates:[[...a,150],[...b,200]]}}]}});
    });
    await p.route('**/interpreter*',r=>r.fulfill({json:{elements:[]}}));
    const create=async()=>{
      await p.click('#tabCrear');
      await p.waitForSelector('#mapCrear .leaflet-control-zoom');
    };
    const url='http://127.0.0.1:'+server.address().port;
    await p.goto(url+'/manifest.json');
    await p.evaluate(()=>new Promise((resolve,reject)=>{
      const req=indexedDB.open('gpx-tracker-db',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('tracks',{keyPath:'id'});
      req.onsuccess=()=>{
        const tx=req.result.transaction('tracks','readwrite');
        tx.objectStore('tracks').put({id:42,nombre:'Anterior',fecha:'2026-01-01',distancia:1,desnivelPositivo:0,gpxContent:'<gpx/>'});
        tx.oncomplete=()=>resolve(true);
        tx.onerror=()=>reject(tx.error);
      };
    }));
    await p.goto(url,{waitUntil:'domcontentloaded',timeout:40000});
    await p.waitForSelector('#tablaHistorial .btn-edit');
    assert.match(await p.innerText('#tablaHistorial'),/Anterior/);
    await create();
    if (process.env.SURFACE_LIVE) {
      await p.unroute('**/v2/directions/**');
      await p.unroute('**/interpreter*');
      const calls=[];
      p.on('response',r=>{
        if (/directions|interpreter/.test(r.url())) {
          calls.push(new URL(r.url()).pathname);
          console.log(r.status(),calls.at(-1));
        }
      });
      p.on('console',m=>{ if (/superficie|surface analysis/i.test(m.text())) console.log(m.text().slice(0,160)) });
      await p.evaluate(async()=>{
        await addWaypoint(L.latLng(40.4168,-3.7038));
        await addWaypoint(L.latLng(40.423,-3.718));
      });
      await p.waitForFunction(()=>creator.surfaceSummary,null,{timeout:25000});
      console.log('Crear',await p.innerText('#creatorSurfaceSection'));
      assert.equal(calls.length,1);
      const gpx=await p.evaluate(()=>generateCreatorGPX('Madrid'));
      const imported=await browser.newPage({serviceWorkers:'block',viewport:{width:390,height:800}});
      await imported.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
      await imported.click('#tabCrear');
      for (const [name,text] of [['Madrid',gpx],['Corto','<gpx><trk><name>Corto</name><trkseg>'+
          Array.from({length:25},(_,i)=>'<trkpt lat="'+(40.4168+i*0.00015)+'" lon="-3.6889"><ele>'+(650+i)+'</ele></trkpt>').join('')+
          '</trkseg></trk></gpx>']]) {
        await imported.setInputFiles('#gpxFile',{name:name+'.gpx',mimeType:'application/gpx+xml',buffer:Buffer.from(text)});
        await imported.waitForFunction(n=>document.getElementById('trackName').textContent===n,name);
        await imported.click('[aria-controls=routeSurface]');
        await imported.waitForFunction(()=>document.getElementById('surfaceLegend').children.length>0,null,{timeout:40000});
        console.log(name,await imported.innerText('#surfaceSection'));
        if (process.env.SURFACE_SCREENSHOT) {
          await imported.waitForTimeout(1400);
          await imported.screenshot({path:process.env.SURFACE_SCREENSHOT+name+'.png'});
        }
        assert.match(await imported.innerText('#surfaceStatus'),/HeiGIT/);
        await imported.click('#tabCrear');
      }
      assert.deepEqual(errors,[]);
      return;
    }
    if (process.env.POI_LIVE) {
      await p.unroute('**/interpreter*');
      await p.evaluate(()=>addWaypoint(L.latLng(40.4168,-3.7038)));
      await p.click('#smartPlan > summary');
      await p.click('[data-tool=places]');
      await p.check('#poiTypes input[value=food]');
      await p.click('#smartFind');
      await p.waitForFunction(()=>!document.querySelector('#smartFind').disabled,null,{timeout:90000});
      console.log(await p.innerText('#smartStatus'));
      assert.ok(await p.locator('#smartResults button').count()>0);
      assert.deepEqual(errors,[]);
      return;
    }
    if (process.env.PLANNER_LIVE) {
      await p.unroute('**/v2/directions/**');
      const result = await p.evaluate(async()=>{
        const places = await searchCreatorPlaces('Madrid');
        const a = L.latLng(40.4168,-3.7038), b = L.latLng(40.423,-3.718);
        await addWaypoint(a);
        await addWaypoint(b);
        return [places.length,creator.routeSegments[0]?.length || 0,creator.elevationGain];
      });
      console.log('Search results, geometry points, ascent', result);
      assert.ok(result[0] && result[1]>2);
      await p.click('#btnRecalculate');
      await p.waitForFunction(()=>!creator.isRouting && document.querySelector('#creatorSaveStatus').innerText.includes('recalculada'));
      await p.click('#smartPlan > summary');
      await p.click('#smartFind');
      const results = p.locator('#smartResults button');
      await results.first().waitFor({timeout:25000});
      console.log(await results.allTextContents());
      if (await p.isEnabled('#smartApply')) await p.click('#smartApply');
      else assert.match(await p.innerText('#smartStatus'),/actual/);
      const original=await p.evaluate(()=>JSON.stringify(creator.routeSegments));
      await p.click('[data-tool=loop]');
      await p.fill('#loopKm','10');
      await p.selectOption('#loopHeading','90');
      await p.click('#smartFind');
      await results.first().waitFor({timeout:45000});
      console.log(await results.allTextContents());
      await p.click('#smartApply');
      assert.equal(await p.innerText('#creatorPoints'),'5');
      await p.click('#btnUndo');
      assert.equal(await p.evaluate(()=>JSON.stringify(creator.routeSegments)),original);
      const [lat,lon]=await p.evaluate(()=>creator.routeSegments[0][15]);
      await p.route('**/interpreter*',r=>r.fulfill({json:{elements:[{id:1,type:'node',lat,lon,tags:{name:'Café'}}]}}));
      await p.click('[data-tool=places]');
      await p.route('**/openpoiservice/**',r=>r.fulfill({status:503}));
      await p.check('#poiTypes input[value=food]');
      await p.uncheck('#poiTypes input[value=water]');
      await p.click('#smartFind');
      await results.first().waitFor();
      await p.click('#smartApply');
      await p.waitForFunction(()=>creator.waypoints.length===3);
      assert.deepEqual(errors,[]);
      return;
    }
    await p.fill('#creatorTrackName','Prueba');
    await p.mouse.click(650,350);
    await p.mouse.click(960,490);
    await p.waitForFunction(()=>document.querySelector('#creatorPoints').textContent==='2');
    const path = p.locator('#mapCrear .leaflet-overlay-pane path.leaflet-interactive').first();
    const [x,y] = await path.evaluate(el=>{
      const point = el.getPointAtLength(el.getTotalLength()*0.32).matrixTransform(el.getScreenCTM());
      return [point.x,point.y];
    });
    await p.mouse.move(x,y);
    await p.mouse.down();
    await p.mouse.move(x+18,y-65,{steps:6});
    await p.mouse.up();
    await p.waitForFunction(()=>document.querySelector('#creatorPoints').textContent==='3');
    await p.click('#btnUndo');
    await p.click('#toggleProfile');
    await p.click('#togglePlan');
    await p.click('#btnUndo');
    await p.click('#btnRedo');
    await p.click('#togglePlan');
    await p.waitForSelector('#mapCrear canvas');
    await p.waitForFunction(()=>creator.map.hasLayer(creator.polyline) && Array.from(Object.values(creator.map._layers)).some(l=>l.getMaplibreMap?.()?.isStyleLoaded()),null,{timeout:15000});
    console.log(await p.evaluate(()=>[document.querySelector('#creatorPoints').innerText,document.querySelector('#mapCrear canvas')?.width, document.querySelector('#chartCrear canvas')?.width,document.querySelector('#mapCrear .leaflet-control-layers').innerText]));
    await p.reload({waitUntil:'domcontentloaded',timeout:40000});
    await create();
    await p.waitForFunction(()=>document.querySelector('#creatorPoints').textContent==='2');
    assert.equal(await p.inputValue('#creatorTrackName'),'Prueba');
    await p.selectOption('#creatorProfile','cycling-mountain');
    await p.waitForSelector('#routingSpinner',{state:'hidden'});
    await p.click('#btnSaveCreated');
    await p.waitForFunction(()=>document.querySelector('#creatorSaveStatus').innerText.includes('Guardado'));
    await p.click('#tabHistorial');
    await p.locator('.btn-edit:visible').first().click();
    await p.waitForSelector('#mapCrear');
    assert.equal(await p.inputValue('#creatorProfile'),'cycling-mountain');
    const checkWidth=async()=>{
      // Wait for the responsive panel and chart to finish resizing.
      await p.evaluate(async()=>{
        const animations=document.getAnimations().filter(a=>a.effect.getComputedTiming().endTime<1500);
        await Promise.allSettled(animations.map(a=>a.finished));
      });
      await p.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth,null,{timeout:2500});
    };
    for (const width of [1280,920,390,320]) {
      await p.setViewportSize({width,height:800});
      await p.click('#toggleProfile');
      if (width <= 900) {
        assert.ok(await p.isVisible('.app-header #creatorDistance'));
        assert.equal(await p.isVisible('.planner-sidebar-heading'),false);
        assert.ok(await p.isVisible('#planPanel #btnCreatorHelp'));
        assert.ok((await p.locator('#mapCrear').boundingBox()).height >= 690);
        assert.ok(await p.evaluate(()=>document.querySelector('.app-header').scrollWidth<=innerWidth));
      } else {
        assert.ok(await p.isVisible('#profileDock #creatorDistance'));
      }
      console.log(width,await p.evaluate(()=>['#profileDock','#togglePlan','.creator-actions','#mapCrear .leaflet-control-layers','#mapCrear'].map(s=>{
        const el=document.querySelector(s),{x,y,width,height}=el.getBoundingClientRect();
        return [x,y,width,height,el.contains(document.elementFromPoint(x+width/2,y+height/2))];
      })));
      await checkWidth();
    }
    await p.click('#smartPlan > summary');
    await p.click('#avoidPanel > summary');
    await p.check('#avoidDirt');
    await p.route('**/v2/directions/**',r=>{
      const body=r.request().postDataJSON();
      const [a,b]=body.coordinates;
      const features=[8,3].map(code=>({
        geometry:{coordinates:[[...a,150],[(a[0]+b[0])/2,a[1]+0.001*code,160],[...b,200]]},
        properties:{extras:{surface:{values:[[0,2,code]]}}}
      }));
      r.fulfill({json:{features}});
    });
    await p.click('#smartFind');
    await p.waitForSelector('#smartResults button');
    assert.equal(await p.locator('#smartResults button').count(),1);
    await checkWidth();
    await p.click('#smartApply');
    assert.ok(await p.evaluate(()=>creator.routeSegments[0][1][0]===creator.waypoints[0].lat+0.003));
    await p.click('#btnUndo');
    await p.click('[data-tool=places]');
    await p.check('#poiTypes input[value=food]');
    await p.selectOption('#poiRadius','1000');
    await p.selectOption('#poiScope','start');
    const [lat,lon]=await p.evaluate(()=>creator.routeSegments[0][0]);
    await p.route('**/openpoiservice/**',r=>r.fulfill({json:{features:[{
      geometry:{coordinates:[lon,lat]},properties:{osm_type:1,osm_id:55,category_ids:{564:{}},osm_tags:{name:'El Ancla del Lago'}}
    }]}}));
    await p.click('#smartFind');
    await p.waitForSelector('#smartResults button');
    assert.match(await p.innerText('#smartResults'),/El Ancla del Lago.*Km 0\.0/s);
    await p.locator('#smartResults button').first().click();
    const tip=p.locator('#mapCrear .smart-map-tooltip');
    await tip.waitFor();
    const tipBox=await tip.boundingBox();
    console.log('Etiqueta',tipBox);
    assert.ok(tipBox.width>80 && tipBox.height<40);
    await p.click('#smartMap');
    await p.waitForFunction(()=>{
      const box=document.querySelector('#mapCrear .smart-map-tooltip')?.getBoundingClientRect();
      return box && box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth;
    });
    if (process.env.POI_SCREENSHOT) await tip.screenshot({path:process.env.POI_SCREENSHOT});
    await tip.locator('span').evaluate(span=>span.textContent='NombreMuyLargoSinEspaciosParaComprobarElAjusteDelTexto');
    assert.ok(await tip.evaluate(el=>el.offsetWidth<=211 && el.scrollWidth<=el.clientWidth));
    await checkWidth();
    await p.click('#smartCancel');
    await p.click('[data-tool=loop]');
    await p.fill('#loopAscent','75');
    let ascent=25;
    await p.route('**/v2/directions/**',r=>{
      const [[x,y]]=r.request().postDataJSON().coordinates;
      const coordinates=[[x,y,100],[x+0.02,y,100+ascent],[x+0.02,y+0.02,100],[x,y+0.02,100],[x,y,100]];
      ascent+=25;
      return r.fulfill({json:{features:[{geometry:{coordinates}}]}});
    });
    await p.click('#smartFind');
    await p.waitForSelector('#smartResults button');
    assert.match(await p.locator('#smartResults button').first().innerText(),/0 m respecto al objetivo/);
    await checkWidth();
    await p.click('#smartCancel');
    await p.click('#btnAnalyzeCreated');
    await p.waitForSelector('#vistaAnalizar');
    await p.waitForSelector('#map canvas.maplibregl-canvas');
    await p.waitForSelector('#analysisDock #statusContainer');
    assert.equal(await p.locator('#installBanner').count(),0);
    assert.equal(await p.isVisible('#btnInstall'),false);
    const offerInstall=()=>p.evaluate(()=>{
      const event=new Event('beforeinstallprompt',{cancelable:true});
      event.prompt=async()=>{window.promptCount=(window.promptCount||0)+1};
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.ok(await offerInstall());
    const installBox=await p.locator('#btnInstall').boundingBox();
    const analyzeBox=await p.locator('#tabAnalizar').boundingBox();
    assert.ok(installBox.x>=analyzeBox.x+analyzeBox.width && installBox.x+installBox.width<=320);
    await p.click('#btnInstall');
    assert.equal(await p.evaluate(()=>window.promptCount),1);
    assert.equal(await p.isVisible('#btnInstall'),false);
    await offerInstall();
    await p.evaluate(()=>window.dispatchEvent(new Event('appinstalled')));
    assert.equal(await p.isVisible('#btnInstall'),false);
    assert.equal(await p.isVisible('#analysisPanel'),false);
    await p.waitForTimeout(350);
    const mapView=()=>p.evaluate(()=>[map.getZoom(),map.getCenter().lat,map.getCenter().lng,map.getSize().y]);
    const beforePanels=await mapView();
    for (const id of ['routeProfile','routeSurface','routeClimbs']) {
      await p.click('[aria-controls="'+id+'"]');
      assert.equal(await p.isVisible('#'+id),true);
      assert.equal(await p.locator('#analyzerDetails > div:visible').count(),1);
      if (id==='routeSurface') {
        await p.waitForSelector('#surfaceLegend .surface-legend-item');
        const tops=await p.locator('#surfaceLegend .surface-legend-item').evaluateAll(items=>items.map(i=>i.offsetTop));
        assert.equal(tops.length,4);
        assert.equal(new Set(tops).size,1);
        await p.click('#retrySurface');
        await p.waitForSelector('#surfaceLegend .surface-legend-item');
      }
      if (id==='routeProfile') assert.ok((await p.locator('#chartContainer').boundingBox()).height<=150);
      assert.deepEqual(await mapView(),beforePanels);
      await checkWidth();
    }
    await p.keyboard.press('Escape');
    assert.equal(await p.isVisible('#analysisPanel'),false);
    await p.click('[aria-controls="routeProfile"]');
    await p.click('#btnToggleChartFullscreen');
    await p.keyboard.press('Escape');
    assert.ok(await p.isVisible('#routeProfile'));
    await p.click('#closeAnalysisPanel');
    assert.deepEqual(await mapView(),beforePanels);
    for (const id of ['map','mapCrear']) {
      const selected=await p.locator('#'+id+' .leaflet-control-layers-base label').evaluateAll(
        labels=>labels.find(label=>label.querySelector('input:checked'))?.textContent);
      assert.match(selected,/OpenFreeMap/);
    }
    const fallback = await browser.newPage({serviceWorkers:'block'});
    await fallback.addInitScript(()=>HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext,{
      apply(fn,canvas,args){return args[0]==='webgl2'?null:Reflect.apply(fn,canvas,args)}
    }));
    await fallback.goto(p.url(),{waitUntil:'domcontentloaded'});
    await fallback.click('#tabCrear');
    await fallback.waitForSelector('#mapCrear .leaflet-tile');
    assert.equal(await fallback.locator('#mapCrear canvas').count(),0);
    assert.deepEqual(errors,[]);
  } catch(e) {console.error(e);process.exitCode=1}
  finally {await browser?.close();server.close()}
});
