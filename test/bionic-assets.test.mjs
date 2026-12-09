import test from "node:test";
import assert from "node:assert/strict";
import { createBionicAssetManager } from "../src/android/bionic-assets.mjs";

test("opens APK assets, reads, seeks and exposes a stable contiguous buffer",async()=>{
  const memory=new WebAssembly.Memory({initial:1,maximum:2,shared:true});
  let cursor=0x1000n;
  const allocations=new Map();
  const allocateRuntime=(size,alignment)=>{
    const mask=BigInt(alignment-1);cursor=(cursor+mask)&~mask;
    const pointer=cursor;cursor+=BigInt(Math.max(1,size));
    allocations.set(pointer.toString(),size);return pointer;
  };
  const manager=createBionicAssetManager({
    readAsset:async path=>path==="textures/terrain.png"?new Uint8Array([1,2,3,4]):null,
    listAssets:async prefix=>["assets/textures/terrain.png","assets/textures/gui/icons.png"],
    allocateRuntime
  });
  const registered=[];
  const fakeRuntime={registerImport:(address,handler,name)=>registered.push({address,handler,name})};
  const imports=manager.register(fakeRuntime,[
    {name:"AAssetManager_fromJava",address:"0x2000"},
    {name:"AAssetManager_open",address:"0x2004"},
    {name:"AAsset_read",address:"0x2008"},
    {name:"AAsset_seek64",address:"0x200c"},
    {name:"AAsset_getLength64",address:"0x2010"},
    {name:"AAsset_getBuffer",address:"0x2014"},
    {name:"AAsset_close",address:"0x2018"}
  ]);
  assert.equal(imports.registered.length,7);
  const view=new DataView(memory.buffer);
  const guest={
    getX:index=>BigInt(args[index]??0n),
    setX:(index,value)=>{returns[index]=BigInt(value);},
    readGuest:(address,length)=>new Uint8Array(memory.buffer,Number(address),length).slice(),
    writeGuest:(address,bytes)=>new Uint8Array(memory.buffer,Number(address),bytes.length).set(bytes)
  };
  let args=[],returns=[];
  const call=async(name,values)=>{
    const entry=registered.find(item=>item.name===name);args=values;returns=[];
    await entry.handler(guest);return returns[0];
  };
  const nativeManager=await call("AAssetManager_fromJava",[0n,1n]);
  assert.equal(nativeManager,manager.pointer);
  const pathPointer=0x100n;new Uint8Array(memory.buffer,Number(pathPointer),20).set(new TextEncoder().encode("textures/terrain.png\\0"));
  const asset=await call("AAssetManager_open",[nativeManager,pathPointer,2n]);
  assert.ok(asset>0n);
  assert.equal(await call("AAsset_getLength64",[asset]),4n);
  const buffer=0x200n;
  assert.equal(await call("AAsset_read",[asset,buffer,2n]),2n);
  assert.deepEqual([...new Uint8Array(memory.buffer,Number(buffer),2)],[1,2]);
  assert.equal(await call("AAsset_seek64",[asset,0n,0n]),0n);
  const contents=await call("AAsset_getBuffer",[asset]);
  assert.deepEqual([...new Uint8Array(memory.buffer,Number(contents),4)],[1,2,3,4]);
  assert.equal(await call("AAsset_close",[asset]),0n);
  assert.equal(manager.stats().openAssets,0);
});
