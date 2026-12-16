const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = name=>fs.readFileSync(__dirname+'/../js/'+name+'.js','utf8');
const app = source('app');
function part(a,b) { return app.slice(app.indexOf(a),app.indexOf(b,app.indexOf(a))); }
function setup(fetch) {
  const cache=new Map();
  const ctx=vm.createContext({creator:{apiKey:'test'},fetch,AbortSignal,URLSearchParams,cache,
    localStorage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)}});
  vm.runInContext(source('surface')+'\n'+part('function haversineDistance(', 'function parseGPX')+
    part('function classifyOSMWay','function renderSurfaceSummary')+
    part('async function fetchOSMWaysForSurface','async function analyzeRouteSurface')+
    part('function interpolateTrackPoint','function getClimbCategory'),ctx);
  return ctx;
}
const signal=new AbortController().signal;
const points=[{lat:0,lon:0,distance:0},{lat:0,lon:0.001,distance:0.111195}];
function feature(coords,values) {
  return {geometry:{coordinates:coords},properties:{way_points:coords.map((_,i)=>i),extras:{surface:{values}}}};
}
const response=f=>({ok:true,json:async()=>({features:[f]})});
test('Uses original edges by length, including reversed edges, without network calls',async()=>{
  const ctx=setup();
  ctx.rememberSurfaceEdges([[0,0],[0.001,0],[0.004,0]],{surface:{values:[[0,1,14],[1,2,10]]}});
  const r=await ctx.getRouteSurfaceSummary([...points,{lat:0,lon:0.004,distance:0.44478}],signal);
  assert.ok(Math.abs(r.asphalt.percentage-25)<0.001);
  assert.ok(Math.abs(r.track.percentage-75)<0.001);
  assert.equal((await ctx.getRouteSurfaceSummary([{...points[1],distance:0},{...points[0],distance:0.111195}],signal)).asphalt.percentage,100);
  assert.equal(ctx.classifyHeiSurface(11,4),'trail');
  assert.equal(ctx.classifyHeiSurface(0,0),'unknown');
  assert.equal(ctx.classifyHeiSurface(3,9),'unknown');
});
test('Geometric cache distinguishes routes with common endpoints and length',()=>{
  const ctx=setup();
  const key=lat=>ctx.surfaceGeometry([points[0],{lat,lon:0.0005,distance:0.055},points[1]]).key;
  assert.notEqual(key(0.0001),key(-0.0001));
});
test('Walking profile fills missing sections without double counting. Reopening uses cache',async()=>{
  let calls=0;
  const ctx=setup((url,options)=>{
    calls++;
    const coords=JSON.parse(options.body).coordinates;
    return response(feature(coords,url.includes('foot-walking')?[[0,2,11]]:[[0,1,3]]));
  });
  const result=await ctx.getRouteSurfaceSummary(points,signal);
  assert.ok(Math.abs(result.asphalt.percentage-50)<0.001);
  assert.ok(Math.abs(result.track.percentage-50)<0.001);
  await ctx.getRouteSurfaceSummary(points,signal);
  assert.equal(calls,2);
});
test('Distant parallel roads and detours do not change the GPX',()=>{
  const ctx=setup();
  const km={unknown:0.111195,asphalt:0};
  for (const coords of [[[0,0.001],[0.001,0.001]],[[0,0],[0.002,0]]]) {
    ctx.matchSurfaceLegs(points,points,feature(coords,[[0,1,3]]),km,new Set());
  }
  assert.equal(km.asphalt,0);
});
test('Partial data survives a failed second profile without caching the failure',async()=>{
  const ctx=setup((url,options)=>url.includes('foot-walking') ? {ok:false,status:503} :
    response(feature(JSON.parse(options.body).coordinates,[[0,1,3]])));
  const result=await ctx.getRouteSurfaceSummary(points,signal);
  assert.ok(Math.abs(result.unknown.percentage-50)<0.001);
  assert.equal(ctx.cache.size,0);
});
test('Overpass fallback, no caching empty data, and cancellation',async()=>{
  let elements=[];
  const ctx=setup(url=>url.includes('heigit')?{ok:false,status:503}:{ok:true,json:async()=>({elements})});
  const empty=await ctx.getRouteSurfaceSummary(points,signal);
  assert.equal(ctx.usableSurface(empty),false);
  assert.equal(ctx.cache.size,0);
  elements=[{type:'way',tags:{highway:'track'},geometry:points}];
  const r=await ctx.getRouteSurfaceSummary(points,signal);
  assert.equal(r.source,'overpass');
  assert.equal(r.track.percentage,100);
  await assert.rejects(ctx.getRouteSurfaceSummary(points,AbortSignal.abort()),{name:'AbortError'});
});
