import { deepStrictEqual } from "node:assert";
import { it, expect } from "vitest";
import { defineElastic, register, counter, log, quantity, max, each, set, table } from "../src/index.js";
import { simulate, explore } from "../src/testing.js";
import { SimWorld } from "../src/core/sim.js";
import { Leader } from "../src/core/leader.js";
import { settled } from "../src/core/elastic.js";
import { seeded } from "../src/core/clock.js";
import { size, Till } from "../src/core/escrow.js";
import { Schema } from "../src/core/schema.js";

const pin = {scaleDownUtil:-1, scaleUpUtil:99, retireAfterMs:1e12, spawnOpsPerSec:1e9, leaderMinOpsPerSec:1e9};
const home = "us-east";
const def = defineElastic({
  name:"Probe",state:{n:counter(),q:quantity(),b:quantity(), bytes:register(new Uint8Array([0])), items:log<string>()},
  create(s,a:{q?:number}) { s.q.put(a.q??0); s.b.put(5); s.bytes.set(new Uint8Array([0])); },
  methods:({merge,exclusive,read})=>({
    add: merge((s,a:unknown)=>{s.n.add(1);return Array.isArray(a)}),
    bump: exclusive(s=>s.n.add(1)),
    count: read(s=>s.n.peek()),
    pop: exclusive((s,a:number[])=>{s.n.add(1); return a.pop()}),
    put: merge((s,n:number)=>s.q.put(n)),
    mint: exclusive((s,n:number)=>s.q.put(n)),
    take: merge((s,n:number)=>s.q.take(n)?.first??null),
    buy: merge((s,a:number[])=>{const n=a.pop()!; return s.q.take(n)?.count??null}),
    both: merge((s,n:number)=>{s.q.take(1); s.b.take(n); throw Error("cancel")}),
    peek: read(s=>s.q.peek()),
    exact: exclusive({sees:"acknowledged"},s=>s.n.value()),
    freshBuy: exclusive({sees:"acknowledged"},s=>[s.q.value(),s.q.take(1)?.first??null]),
    amount: merge((s,n:number)=>s.q.take(n)?.count??null),
    give: exclusive(s=>s.q.take(1)),
    asyncOp: exclusive<unknown,void>(s=>Promise.resolve(s.n.add(1))),
    cast: merge(s=>(s.n as any).value()),
    bad: merge(s=>(s.bytes as any).set(new Uint8Array([5]))),
    corrupt: read(s=>{s.bytes.peek().forEach((_,i,a)=>{a[i]=42});throw Error("cancel")}),
    bytes: read(s=>s.bytes.peek()[0]),
    append: exclusive((s,v:string)=>s.items.append(v)),
    list: read(s=>s.items.peek()),
  })
});
const leader = (w:SimWorld)=>[...w.nodes.values()].find(x=>x instanceof Leader) as Leader;
const world = (o:any={})=>new SimWorld(def.core,{seed:1,jitter:0,config:pin,...o});
async function start(w:SimWorld,q=0,region="eu"){
  await w.client.create({q});
  const name=await leader(w).spawnCopy(region);
  await w.client.topology(true);
  await w.clock.sleep(300);
  return name;
}
it("A1 throwing read cannot change bytes",async()=>{
  const w=simulate(def,{copies:"autoscale"});
  await w.create("x",{});
  const x=w.get("x",{region:home});
  await expect(x.corrupt()).rejects.toMatchObject({ran:"no"});
  expect(await x.bytes()).toBe(0);
});
it("A2 a retry gets the original arguments even after pop",async()=>{
  const w=world();
  await w.run(async()=>{
    await start(w,20);
    expect(await w.client.call("eu","buy",[10])).toMatchObject({ok:true,value:10});
  });
});
it("A3 a replay compares original input",async()=>{
  const w=world();
  await w.run(async()=>{
    await w.client.create({});
    const call=()=>w.client.call(home,"pop",[7],{key:"k"});
    expect(await call()).toMatchObject({value:7});
    expect(await call()).toMatchObject({value:7,replayed:true});
  });
});
it("K1 a copy merge and an exclusive cannot both own a key",async()=>{
  const w=world({config:{...pin,gossipMs:2000}});
  await w.run(async()=>{
    await start(w);
    expect(await w.client.call("eu","add",{}, {key:"x",first:true})).toMatchObject({ok:true});
    const second=await w.client.call(home,"bump",{}, {key:"x"});
    const count=settled(def,(await w.client.audit())!.state).n.value();
    expect({second,count}).toMatchObject({second:{code:"bad_argument"},count:1});
  });
});
it("K2 object and array arguments differ",async()=>{
  const w=world();
  await w.run(async()=>{
    await w.client.create({});
    expect(await w.client.call(home,"add",{x:1},{key:"x"})).toMatchObject({value:false});
    expect(await w.client.call(home,"add",[["x",1]],{key:"x"})).toMatchObject({code:"bad_argument"});
  });
});
it("K3 a stale router must never replay a write as a read",async()=>{
  const old=defineElastic({name:def.name,state:def.state,create(){},methods:({read})=>({add:read(s=>s.n.peek())})});
  const upgraded=defineElastic({name:def.name,version:2,state:def.state,create(){},methods:({merge})=>({add:merge(s=>(s.n.add(1),s.n.peek()))})});
  let lost=false;
  const w=new SimWorld(old.core,{seed:1,config:pin,fault:m=>m.method==="op"&&!lost?(lost=true,"reply"):null});
  await w.run(async()=>{
    await w.client.create({});
    w.upgrade(leader(w).name,upgraded.core);
    await w.clock.sleep(100);
    const out=await w.client.call(home,"add",{});
    const n=settled(upgraded,(await w.client.audit())!.state).n.value();
    expect({out,n}).toMatchObject({n:expect.any(Number)});
    expect(n,JSON.stringify(out)).toBeLessThanOrEqual(1);
  });
});
it("K4 handoff cannot revive an expired key",async()=>{
  const w=world({config:{...pin,opTimeoutMs:400,keys:{ttlMs:1000}}});
  await w.run(async()=>{
    await w.client.create({});
    const add=()=>w.client.call(home,"add",{}, {key:"k"});
    expect(await add()).toMatchObject({ok:true});
    await w.clock.sleep(1100);
    await w.client.moveLeader("eu");
    const again=await add();
    expect((await w.client.call(home,"count",{})), JSON.stringify(again)).toMatchObject({value:2});
  });
});
it("K5 a cold directory lookup respects the call deadline",async()=>{
  const w=world();
  await w.run(async()=>{
    await w.client.create({});
    const start=w.clock.now();
    const out=await w.router().call("asia","bump",{}, {timeoutMs:10});
    expect(w.clock.now()-start,JSON.stringify(out)).toBeLessThanOrEqual(10);
  });
});
it("K6 one call does not mutate two lives",async()=>{
  let lost=false;
  const w=world({fault:(m:any)=>m.method==="op"&&!lost?(lost=true,"reply"):null});
  await w.run(async()=>{
    await w.client.create({});
    const op=w.client.call(home,"bump",{}, {key:"x"});
    await w.clock.sleep(15);
    expect(settled(def,(await w.client.audit())!.state).n.value()).toBe(1);
    await w.client.destroy(); await w.client.create({});
    const out=await op;
    expect(settled(def,(await w.client.audit())!.state).n.value(),JSON.stringify(out)).toBe(0);
  });
});
it("Q1 a successful exclusive mint is immediately sellable",async()=>{
  const w=world();
  await w.run(async()=>{
    await start(w,0,home);
    expect(await w.client.call(home,"take",1)).toMatchObject({value:null});
    expect(await w.client.call(home,"mint",1)).toMatchObject({ok:true});
    expect(await w.client.call(home,"take",1)).toMatchObject({value:0});
  });
});
it("Q2 an acknowledged put cannot disappear at the serial ceiling",async()=>{
  const w=world();
  await w.run(async()=>{
    await start(w,Number.MAX_SAFE_INTEGER);
    const out=await w.client.call("eu","put",1);
    if(!out.ok) return expect(out.code).toBe("bad_argument");
    await w.clock.sleep(500);
    const a=(await w.client.audit())!;
    expect({consistent:a.consistent,left:settled(def,a.state).q.value(),minted:a.pools.q.minted}).toEqual({consistent:true,left:a.pools.q.minted,minted:Number.MAX_SAFE_INTEGER+1});
  });
});
it("Q3 losing put gossip cannot turn my own refund into sold out",async()=>{
  let drop=false;
  const w=world({fault:(m:any)=>drop&&m.method==="gossip"?"request":null});
  await w.run(async()=>{
    await start(w);
    drop=true;
    expect(await w.client.call("eu","put",1)).toMatchObject({ok:true});
    const out=await w.client.call("eu","take",1);
    if(out.ok) expect(out.value).toBe(0);
    else expect(out.code).toBe("unreachable");
  });
});
it("Q4 reject invalid takes and puts, roll back both quantities",async()=>{
  const w=simulate(def);
  await w.create("q",{q:20});
  const x=w.get("q",{region:"eu"});
  for(const n of [-1,0.2,NaN,Infinity,2**53]){
    for(const f of [x.take,x.put,x.mint]) await expect(f(n)).rejects.toMatchObject({code:"bad_argument",ran:"no"});
  }
  await expect(x.take(0)).rejects.toMatchObject({code:"bad_argument"});
  await x.put(0);
  await expect(x.both(5)).rejects.toMatchObject({code:"threw",ran:"no"});
  const a=await w.exact("q");
  expect([a.q.value(),a.b.value()]).toEqual([20,5]);
});
it("K7 recovery must retain the most recent keys after reuse",async()=>{
  const w=world({config:{...pin,opTimeoutMs:100,keys:{max:2}}});
  await w.run(async()=>{
    await w.client.create({});
    const call=(key:string)=>w.client.call(home,"bump",{}, {key});
    for(const k of ["a","b","c","a"]) { expect(await call(k)).toMatchObject({ok:true}); await w.clock.sleep(250); }
    w.crash(leader(w).name,0);
    await w.clock.sleep(100);
    const replay=await call("a");
    expect(await w.client.call(home,"count",{}),JSON.stringify(replay)).toMatchObject({value:4});
  });
});
it("V1 a skipped version must not silently erase a renamed field",async()=>{
  const v1=defineElastic({name:"Versions",state:{one:counter()},create(s){s.one.add(1)},methods:()=>({})});
  const v2=defineElastic({name:"Versions",version:2,renamed:{two:"one"},state:{two:counter()},create(){},methods:()=>({})});
  const v3=defineElastic({name:"Versions",version:3,renamed:{three:"two"},state:{three:counter()},create(){},methods:({read})=>({get:read(s=>s.three.peek())})});
  const w=new SimWorld(v1.core,{seed:1,config:pin});
  await w.run(async()=>{
    await w.client.create({});
    const name=leader(w).name;
    w.upgrade(name,v2.core);
    await w.clock.sleep(100);
    expect(settled(v2,(await w.client.audit())!.state).two.value()).toBe(1);
    // No v2 writes. The disk still contains v1.
    w.upgrade(name,v3.core);
    await w.clock.sleep(100);
    const out=await w.router({def:v3.core}).call(home,"get",{});
    if(!out.ok) expect(out.code).toBe("version");
    else expect(out.value).toBe(1);
  });
});
it("V2 a removed quantity cannot resurrect after a later addition",async()=>{
  const v2=defineElastic({name:def.name,version:2,state:{n:counter()},create(){},methods:({exclusive})=>({write:exclusive(s=>s.n.add(1))})});
  const v3=defineElastic({name:def.name,version:3,state:{q:quantity(),n:counter()},create(){},methods:({merge})=>({take:merge(s=>s.q.take(1)?.first??null)})});
  const w=world();
  await w.run(async()=>{
    await w.client.create({q:10});
    const name=leader(w).name;
    w.upgrade(name,v2.core);
    await w.clock.sleep(100);
    expect(await w.router({def:v2.core}).call(home,"write",{})).toMatchObject({ok:true});
    w.upgrade(name,v3.core);
    await w.clock.sleep(100);
    const a=(await w.client.audit())!;
    expect(settled(v3,a.state).q.value()).toBe(0);
    expect(await w.router({def:v3.core}).call(home,"take",{})).toMatchObject({value:null});
  });
});
it("V3 a no-op heartbeat from an older leader cannot disable local writes",async()=>{
  const upgraded=defineElastic({name:def.name,version:2,state:def.state,create(){},methods:({merge})=>({add:merge(s=>s.n.add(1))})});
  const w=world({config:{...pin,idleGossipMs:500,gossipMs:50}});
  await w.run(async()=>{
    const copy=await start(w);
    w.upgrade(copy,upgraded.core);
    await w.clock.sleep(300);
    // Finish the recovery round, then send a separate idle heartbeat.
    await w.net.call("eu",copy,"flush",{});
    w.crash(leader(w).name);
    expect(await w.router({def:upgraded.core}).call("eu","add",{})).toMatchObject({ok:true,served:copy});
  });
});
it("L1 signed zero cannot split a maximum",()=>{
  const d=defineElastic({name:"Zero",state:{m:max(-1)},create(){},methods:({merge})=>({offer:merge((s,x:number)=>s.m.raise(x))})});
  const c=d.core;
  const delta=(x:number,replica:string)=>c.write("offer",c.state(),x,{replica,origin:"eu",region:"eu",now:0},null!).delta;
  const a=delta(-0,"A"), b=delta(0,"B");
  const val=(x:any,y:any)=>settled(d,c.join(c.join(c.state(),x),y)).m.value();
  expect(val(a,b)).toBe(val(b,a));
});
it("L2 logs are not in a canonical order even within a writer",async()=>{
  const w=world({config:{...pin,gossipMs:500,idleGossipMs:500}});
  await w.run(async()=>{
    await start(w);
    for(const x of ["a","b"]) expect(await w.client.call(home,"append",x)).toMatchObject({ok:true});
    await w.clock.sleep(1000);
    const a=await w.client.call(home,"list",{}), b=await w.client.call("eu","list",{});
    expect(b).toMatchObject({value:(a as any).value});
  });
});
it("L3 explore should accept log records with bigint",async()=>{
  const obj=defineElastic({name:"Big",state:{l:log<bigint>()},create(){},methods:({merge})=>({push:merge(s=>s.l.append(1n))})});
  await expect(explore(obj,{params:{},calls:{push:()=>undefined},pairs:1,runs:0})).resolves.toMatchObject({ok:true});
});
it("P1 random reachable states, cumulative deltas, nested maps and tombstones",()=>{
  const obj=defineElastic({
    name:"Props",state:{n:counter(),q:quantity(),h:max(-4),s:set<string|number>(),l:log<number>(),r:register(0),t:table<number>(),e:each(each(counter())),a:each(log<number>()),b:each(max()),c:each(set<number>())},create(){},
    methods:({merge,exclusive})=>({
      update:merge((s,{v,k}:{v:number,k:string})=>{
        s.n.add(v);s.n.add(-1);s.q.put(Math.abs(v));s.h.raise(v);s.s.add(k);s.s.add(v);s.l.append(v);
        s.e.at(k).at(k).add(v);s.a.at(k).append(v);s.b.at(k).raise(v);s.c.at(k).add(v);
      }),
      replace:exclusive((s,{v,k}:{v:number,k:string})=>{s.r.set(v);if(v%2)s.t.delete(k);else s.t.set(k,v)}),
    })
  });
  const d=obj.core, schema=new Schema(d);
  const j=(a:any,b:any)=>schema.join(structuredClone(a),b);
  for(let seed=1;seed<=100;seed++){
    const rand=seeded(seed), pick=(a:any[])=>a[Math.floor(rand()*a.length)];
    let state=d.state(), n=0,q=0;
    const history=[state], deltas:any[]=[], t=new Map();
    for(let i=0;i<32;i++){
      const v=Math.floor(rand()*17)-8,k=pick(["__proto__","\u0000t","constructor","", "x"]);
      const op=rand()<.4?"replace":"update";
      const replica=op==="replace"?"L":pick(["A","B","C"]);
      const till=new Till({count:()=>0,peek:()=>[],room:()=>1e6,leased:()=>true});
      const {delta}=d.write(op,state,{v,k},{now:i,region:"eu",origin:"eu",replica},till);
      if(op==="update"){n+=v-1;q+=Math.abs(v)}else if(v%2)t.delete(k);else t.set(k,v);
      deltas.push(delta);state=j(state,delta);history.push(state);
    }
    let shuffled=d.state();
    while(deltas.length){
      const x=deltas.splice(Math.floor(rand()*deltas.length),1)[0];
      shuffled=j(j(shuffled,x),x);
      history.push(shuffled);
    }
    deepStrictEqual(shuffled,state,"seed "+seed);
    const s=settled(obj,shuffled);
    expect([s.n.value(),s.q.value(),new Map(s.t.entries())]).toEqual([n,q,t]);
    for(let i=0;i<5;i++){
      const [a,b,c]=[pick(history),pick(history),pick(history)];
      deepStrictEqual(j(a,a),a);
      deepStrictEqual(j(a,b),j(b,a));
      deepStrictEqual(j(j(a,b),c),j(a,j(b,c)));
      const from=structuredClone(b);
      schema.join(schema.join(structuredClone(a),from),c);
      deepStrictEqual(from,b);
    }
  }
});
it("P2 expiry inside the retry window can run a write twice",async()=>{
  let lost=false;
  const w=world({config:{...pin,keys:{ttlMs:20}},fault:(m:any)=>m.method==="op"&&!lost?(lost=true,"reply"):null});
  await w.run(async()=>{
    await w.client.create({});
    const out=await w.client.call(home,"bump",{}, {key:"x"});
    expect(await w.client.call(home,"count",{}),JSON.stringify(out)).toMatchObject({value:1});
  });
});
it("P3 a two-pool copy stops spending after its lease and returns once",async()=>{
  const w=world({config:{...pin,escrow:{leaseMs:2000}}});
  await w.run(async()=>{
    const c=await start(w,8);
    const l=leader(w).name;
    w.crash(l);
    const take=()=>w.net.call("eu",c,"op",{op:"take",args:1,origin:"eu"});
    expect(await take()).toMatchObject({ok:true});
    await w.clock.sleep(3000);
    expect(await take()).toMatchObject({ran:"no"});
    w.restart(l);
    await w.clock.sleep(3000);
    expect(await w.client.audit()).toMatchObject({consistent:true,pools:{q:{spent:1},b:{spent:0}}});
  });
});
it("K8 a dropped reply followed by count eviction re-executes within one dispatch",async()=>{
  let lost=false;
  const w=world({config:{...pin,keys:{max:1}},fault:(m:any)=>m.method==="op"&&!lost?(lost=true,"reply"):null});
  await w.run(async()=>{
    await w.client.create({});
    const first=w.client.call(home,"bump",{},{key:"a"});
    await w.clock.sleep(15);
    expect(await w.client.call(home,"bump",{},{key:"b"})).toMatchObject({ok:true});
    const result=await first;
    expect(await w.client.call(home,"count",{}),JSON.stringify(result)).toMatchObject({value:2});
  });
});
it("K9 a class change cannot convert a lost reply into ran no",async()=>{
  const old=defineElastic({name:def.name,state:def.state,create(){},methods:({read})=>({add:read(s=>s.n.peek())})});
  const next=defineElastic({name:def.name,state:def.state,version:2,create(){},methods:({exclusive})=>({
    add:exclusive(s=>{ if(s.n.peek())throw Error("already done"); s.n.add(1) })
  })});
  let lost=false;
  const w=new SimWorld(old.core,{seed:1,config:pin,fault:m=>m.method==="op"&&!lost?(lost=true,"reply"):null});
  await w.run(async()=>{
    await w.client.create({});
    w.upgrade(leader(w).name,next.core);
    await w.clock.sleep(100);
    const out=await w.client.call(home,"add",{},{key:"a"});
    const state=settled(next,(await w.client.audit())!.state);
    if(!out.ok&&out.ran==="no") expect(state.n.value(),JSON.stringify(out)).toBe(0);
  });
});
it("K10 an unsent keyed merge also counts after it becomes exclusive",async()=>{
  const next=defineElastic({name:def.name,state:def.state,version:2,create(){},methods:({exclusive})=>({
    add:exclusive(s=>(s.n.add(1),false))
  })});
  const w=world({config:{...pin,gossipMs:3000}});
  await w.run(async()=>{
    await start(w);
    expect(await w.client.call("eu","add",{},{key:"k",first:true})).toMatchObject({ok:true});
    w.upgrade(leader(w).name,next.core);
    await w.clock.sleep(100);
    const out=await w.router({def:next.core}).call(home,"add",{},{key:"k"});
    expect(settled(next,(await w.client.audit())!.state).n.value(),JSON.stringify(out)).toBe(1);
  });
});
it("D1 a delayed first lookup for destroy cannot remove a later life",async()=>{
  const w=world();
  await w.run(async()=>{
    await w.client.create({});
    const slow=w.router({net:{call:async(f,t,m,a)=>{
      if(m==="topology")await w.clock.sleep(500);
      return w.net.call(f,t,m,a);
    }}});
    const first=slow.destroy();
    await w.clock.sleep(10);
    await w.client.destroy();
    await w.client.create({q:42});
    await first;
    expect(await w.client.audit()).toMatchObject({pools:{q:{minted:42}}});
  });
});
it("D2 destroy removes split log parts after checkpoint and restart",async()=>{
  const w=world();
  await w.run(async()=>{
    await w.client.create({});
    const l=leader(w).name;
    expect(await w.client.call(home,"append","z".repeat(510000)+"tail-marker")).toMatchObject({ok:true});
    expect(await w.client.call(home,"bump",{})).toMatchObject({ok:true});
    w.crash(l,0);
    await w.clock.sleep(100);
    await w.client.destroy();
    await w.clock.sleep(300);
    const disk=(w as any).disks.get(l) as Map<string,any>;
    expect([...disk].filter(([,v])=>v.data.includes("tail-marker")).map(([k])=>k)).toEqual([]);
  });
});
it("F1 an exact operation can see a later acknowledged write",async()=>{
  const w=world({config:{...pin,gossipMs:2000}});
  await w.run(async()=>{
    await start(w);
    const count=w.client.call(home,"exact",{});
    await w.clock.sleep(10);
    expect(await w.client.call("eu","add",{})).toMatchObject({ok:true});
    expect(await count).toMatchObject({value:0});
  });
});
it("F2 a version-held write is older than the reported bound",async()=>{
  const next=defineElastic({name:def.name,state:def.state,version:2,create(){},methods:({merge})=>({add:merge(s=>s.n.add(1))})});
  const w=world({config:{...pin,gossipMs:100,idleGossipMs:300}});
  await w.run(async()=>{
    const c=await start(w);
    w.upgrade(c,next.core);
    await w.clock.sleep(400);
    expect(await w.router({def:next.core}).call("eu","add",{})).toMatchObject({ok:true,served:c});
    const ack=w.clock.now();
    await w.clock.sleep(2000);
    const read=await w.client.call(home,"count",{});
    expect(read).toMatchObject({ok:true});
    if(read.ok&&read.value===0) expect(read.stalenessMs!).toBeGreaterThanOrEqual(2000);
    expect(w.clock.now()).toBeGreaterThan(ack);
  });
});
it("Q5 an exact pull observes credit but cannot sell it",async()=>{
  const w=world({config:{...pin,gossipMs:2000}});
  await w.run(async()=>{
    await start(w);
    expect(await w.client.call("eu","put",1)).toMatchObject({ok:true});
    expect(await w.client.call(home,"freshBuy",{})).toMatchObject({value:[1,0]});
  });
});
it("Q6 fragmented ranges are counted exactly near the serial ceiling",()=>{
  const hi=Number.MAX_SAFE_INTEGER;
  expect(size([[0,2],[hi-1,hi]])).toBe(3);
});
it("T1 Taken is a valid typed return but rejected at runtime",async()=>{
  const w=simulate(def,{copies:"autoscale"});
  await w.create("x",{q:1});
  await expect(w.get("x",{region:home}).give()).resolves.toMatchObject({count:1,first:0});
});
it("P4 exact accesses and writes through casts and async results are rejected",async()=>{
  const w=simulate(def);
  await w.create("x",{});
  const x=w.get("x",{region:home});
  for(const op of [x.bad,x.cast,x.asyncOp]) await expect(op()).rejects.toMatchObject({code:"threw",ran:"no"});
  expect((await w.exact("x")).n.value()).toBe(0);
});
it("P5 a different replica may sell out until gossip, then the whole order succeeds",async()=>{
  const w=world({config:{...pin,gossipMs:2000}});
  await w.run(async()=>{
    const copy=await start(w);
    expect(await w.client.call("eu","put",10)).toMatchObject({ok:true,served:copy});
    expect(await w.client.call(home,"take",10)).toMatchObject({value:null});
    expect(await w.client.call("eu","peek",{})).toMatchObject({value:10});
    await w.clock.sleep(2500);
    expect(await w.client.call(home,"amount",10)).toMatchObject({value:10});
    expect((await w.client.audit())!.pools.q).toMatchObject({spent:10,minted:10});
  });
});
it("L4 synthetic conflicting register revisions have no canonical winner",()=>{
  const d=defineElastic({name:"Tie",state:{r:register("")},create(){},methods:()=>({})});
  const read=(x:string,y:string)=>settled(d,d.core.join({r:[1,x]},{r:[1,y]})).r.value();
  expect(read("a","b")).toBe(read("b","a"));
});
it("K11 a retry sent very late can arrive after two operation deadlines",async()=>{
  const w=world({config:{...pin,opTimeoutMs:200,keys:{ttlMs:400}}});
  await w.run(async()=>{
    await w.client.create({});
    let sent=0;
    const c=w.router({net:{call:async(f,t,m,a)=>{
      if(m!=="op")return w.net.call(f,t,m,a);
      if(++sent===1){
        await w.net.call(f,t,m,a);
        throw Error("reply lost");
      }
      await w.clock.sleep(500);
      return w.net.call(f,t,m,a);
    }}});
    const out=await c.call(home,"bump",{},{key:"a"});
    await w.clock.sleep(800);
    expect(await w.client.call(home,"count",{}),JSON.stringify({out,sent})).toMatchObject({value:1});
  });
});
it("K12 a full table cannot claim an unreported copy write did not run",async()=>{
  const w=world({config:{...pin,gossipMs:3000,keys:{max:1}}});
  await w.run(async()=>{
    await start(w);
    expect(await w.client.call("eu","add",{},{key:"a",first:true})).toMatchObject({ok:true});
    expect(await w.client.call(home,"bump",{},{key:"b"})).toMatchObject({ok:true});
    const out=await w.client.call(home,"add",{},{key:"a"});
    if(!out.ok)expect(out.ran,JSON.stringify(out)).toBe("unknown");
    else expect(out.replayed).toBe(true);
  });
});
