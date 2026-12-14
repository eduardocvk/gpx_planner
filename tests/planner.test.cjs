const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const src = file => fs.readFileSync(__dirname+'/../js/'+file+'.js','utf8');
const app = src('app'), editor = src('track-creator');
function section(code,start,end) {
  const pos = code.indexOf(start);
  assert.ok(pos >= 0 && code.indexOf(end,pos)>pos);
  return code.slice(pos,code.indexOf(end,pos));
}

test('Greenway keeps real climbs, rejects spikes and preserves sea level',()=>{
  const ctx = vm.createContext({creator:{profile:'cycling-greenway'}});
  vm.runInContext(section(editor,'function cleanElevations','let kilometerMarkers') +
    section(editor,'function haversineDistanceCreator','function generateCreatorGPX'),ctx);
  const out = Array.from({length:121},(_,i)=>[40+i*0.00045,-3,200-i+Math.max(0,40-2*Math.abs(i-60))]);
  out[23][2] = 50;
  const route=ctx.cleanElevations(out.concat([...out].reverse()));
  assert.ok(route[23][2]>160);
  assert.ok(route[60][2]-route[40][2]>10);
  assert.ok(route.at(-1)[2]-route[120][2]>105);
  assert.equal(ctx.cleanElevations([[1,1,-1],[1.01,1,0],[1.02,1,2]])[0][2],-1);
});

function devices() {
  const remote = new Map(), writes=[];
  function device() {
    const local=new Map();
    const context=vm.createContext({
      openDB:async()=>local,ownerId:()=> 'A',localRows:async()=>[...local.values()],
      writeRows:async(db,rows,keys=[])=>{keys.forEach(k=>db.delete(k));rows.forEach(t=>db.set(t.id,t))},
      supabaseClient:{from(){
        const request={
          select(){return this},eq(field,value){if(field==='id')this.id=value;return this},
          order(){return this},range(start,end){return {data:[...remote.values()].slice(start,end+1)}},
          in(field,ids){return {data:ids.map(id=>remote.get(id))}},
          delete(){return {eq:()=>({eq:(field,id)=>{remote.delete(id);return {}}})}},
          insert(row){this.row=row;return this},update(row){this.row=row;return this},
          single(){const id=this.id||this.row.id; writes.push(id);remote.set(id,{...this.row,id});return {}}
        };
        return request;
      }}
    });
    vm.runInContext(section(app,'function prepareTrackForCloud','// Copy legacy')+
      section(app,'function syncDecision','async function loadHistory'),context);
    return {local,sync:()=>context.synchronizeLibrary('A')};
  }
  return {a:device(),b:device(),writes,remote};
}
test('Two clients exchange plans, skip unchanged rows and propagate offline deletion',async()=>{
  const {a,b,writes,remote}=devices();
  const track={id:1,nombre:'Ruta',plan:{waypoints:[[1,2],[3,4]]},updatedAt:'2026-10-10T00:00:00Z'};
  a.local.set(1,track);
  await a.sync(); await b.sync(); await a.sync();
  assert.deepEqual(b.local.get(1).plan,track.plan);
  assert.deepEqual(writes,['1']);
  b.local.set(1,{...b.local.get(1),inCloud:false,updatedAt:'2026-10-11T00:00:00Z',nombre:'Editada'});
  await b.sync(); await a.sync();
  assert.equal(a.local.get(1).nombre,'Editada');
  a.local.set(1,{id:1,deleted:true});
  await a.sync(); await b.sync();
  assert.equal(b.local.size,0);
  assert.equal(remote.size,0);
  assert.deepEqual(writes,['1','1']);
});
test('A failed index read never purges local GPX',async()=>{
  const {a,remote}=devices();
  a.local.set(2,{id:2,inCloud:true});
  remote.values=()=>{throw new Error('offline')};
  await assert.rejects(a.sync,/offline/);
  assert.equal(a.local.size,1);
});
test('Concurrent edits keep both GPX versions', async()=>{
  const {a,b}=devices();
  a.local.set(1,{id:1,nombre:'Ruta',updatedAt:'2026-01-01'});
  await a.sync(); await b.sync();
  a.local.set(1,{...a.local.get(1),nombre:'A',updatedAt:'2026-02-01',inCloud:false});
  b.local.set(1,{...b.local.get(1),nombre:'B',updatedAt:'2026-03-01',inCloud:false});
  await a.sync(); await b.sync(); await b.sync(); await a.sync();
  assert.deepEqual([...a.local.values()].map(t=>t.nombre).sort(),['A','B (copia local)']);
});


test('Routed legs never fall back to straight lines on missing or invalid directions',async()=>{
  for (const response of [{ok:false,status:410},{ok:false,status:429},
      {ok:true,json:async()=>({features:[]})},{ok:true,json:async()=>({features:[{geometry:{coordinates:[[1,2]]}}]})}]) {
    const ctx=vm.createContext({creator:{profile:'cycling-road'},fetch:async()=>response,
      AbortSignal,interpolateSegmentPoints(){throw Error('unexpected interpolation')}});
    vm.runInContext(section(editor,'async function fetchRoute','async function calculateLeg'),ctx);
    await assert.rejects(ctx.fetchRoute({lat:40,lng:-3},{lat:41,lng:-4}),/tramo|Límite|vía/);
  }
});

test('Smart filters preserve round trips and respect the selected activity',()=>{
  const ctx=vm.createContext({creator:{profile:'cycling-road'}});
  vm.runInContext(src('smart'),ctx);
  const criteria={avoidSteps:true,avoidFerry:true,avoidDirt:true,avoidSteep:true,avoidMajor:true};
  const loop=ctx.configureDirections({options:{round_trip:{length:10000}}},criteria,false);
  assert.equal(loop.options.round_trip.length,10000);
  assert.deepEqual([...loop.options.avoid_features],['ferries','steps']);
  ctx.creator.profile='foot-hiking';
  const leg=ctx.configureDirections({},criteria,true);
  assert.deepEqual([...leg.options.avoid_features],['ferries']);
  assert.equal(leg.alternative_routes.target_count,3);
  for (const [field,code] of [['surface',8],['waytype',1],['steepness',-4],['steepness',4]]) {
    const route={extras:{[field]:{values:[[1,2,code]]}}};
    assert.equal(ctx.matchesCriteria(route,criteria),false);
    assert.equal(ctx.matchesCriteria(route,{}),true);
  }
  assert.match(ctx.poiQuery('food','1,2,3,4'),/cafe/);
});

test('Loop keeps every original point when split into editable legs',()=>{
  const ctx=vm.createContext({});
  vm.runInContext(src('smart'),ctx);
  const points=[[0,0],[0,1],[0,2],[0,3],[0,4],[1,3],[1,2],[1,1],[0,0]];
  const legs=ctx.splitLoop({points,km:8,distances:points.map((_,i)=>i)});
  assert.equal(legs.length,4);
  assert.deepEqual(Array.from(legs).flatMap((leg,i)=>leg.slice(i?1:0)),points);
  assert.equal(ctx.loopBearing({points}),90);
});
