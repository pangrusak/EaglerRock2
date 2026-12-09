import test from "node:test";
import assert from "node:assert/strict";
import { AndroidInputRuntime, registerAndroidInputImports } from "../src/android/android-input.mjs";

function hostFixture() {
  const memory=new Uint8Array(1<<20);let cursor=0x1000n;
  const x=Array.from({length:32},()=>0n),v=Array.from({length:32},()=>0);
  const host={
    memory,
    imports:new Map(),importNames:new Map(),maxDispatches:1000,
    allocateRuntime(size,alignment=8){const mask=BigInt(alignment-1);cursor=(cursor+mask)&~mask;const p=cursor;cursor+=BigInt(size);return p;},
    readGuest(address,length){const start=Number(address);return memory.slice(start,start+length);},
    writeGuest(address,bytes){memory.set(bytes,Number(address));},
    registerImport(address,handler,name){this.imports.set(BigInt(address),handler);this.importNames.set(BigInt(address),name);},
    getX(i){return x[i];},setX(i,n){x[i]=BigInt.asUintN(64,BigInt(n));},
    setV(i,low){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,Number(low),true);v[i]=new DataView(b.buffer).getFloat32(0,true);},getV(i){return {low:BigInt(0),high:0n};},
    callGuestFunctionAsync(address,args){this.lastCallback={address,args};return Promise.resolve({value:1n,dispatches:1});}
  };
  return {host,memory,x,v};
}

test("NDK input queue delivers key events through the guest ABI",()=>{
  const {host,memory}=hostFixture();
  const names=["AInputQueue_hasEvents","AInputQueue_getEvent","AInputQueue_finishEvent",
    "AInputEvent_getType","AInputEvent_getDeviceId","AInputEvent_getSource",
    "AKeyEvent_getAction","AKeyEvent_getKeyCode","AKeyEvent_getScanCode",
    "AKeyEvent_getMetaState","AKeyEvent_getRepeatCount","AKeyEvent_getDownTime"];
  const addresses=new Map(names.map((name,i)=>[name,0x8000n+BigInt(i*8)]));
  const runtime=registerAndroidInputImports(host,addresses).runtime;
  runtime.enqueueKey({deviceId:5,keyCode:29,scanCode:30,action:0,metaState:2,repeatCount:1,downTimeNs:123456n});
  const invoke=(name,args)=>{args.forEach((a,i)=>host.setX(i,a));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  assert.equal(invoke("AInputQueue_hasEvents",[]),1n);
  assert.equal(invoke("AInputQueue_getEvent",[runtime.queuePointer,0x5000n]),0n);
  const event=new DataView(memory.buffer).getBigUint64(0x5000,true);
  assert.ok(event>0n);
  assert.equal(invoke("AInputEvent_getType",[event]),1n);
  assert.equal(invoke("AInputEvent_getDeviceId",[event]),5n);
  assert.equal(invoke("AInputEvent_getSource",[event]),0x101n);
  assert.equal(invoke("AKeyEvent_getAction",[event]),0n);
  assert.equal(invoke("AKeyEvent_getKeyCode",[event]),29n);
  assert.equal(invoke("AKeyEvent_getScanCode",[event]),30n);
  assert.equal(invoke("AKeyEvent_getMetaState",[event]),2n);
  assert.equal(invoke("AKeyEvent_getRepeatCount",[event]),1n);
  assert.equal(invoke("AKeyEvent_getDownTime",[event]),123456n);
  invoke("AInputQueue_finishEvent",[runtime.queuePointer,event,1]);
  assert.equal(invoke("AInputQueue_hasEvents",[]),0n);
});

test("NDK motion events expose multitouch pointer data and attach-looper notification",async()=>{
  const {host,v}=hostFixture();
  const addresses=new Map([
    ["AInputQueue_attachLooper",0x9000n],["AInputQueue_hasEvents",0x9008n],
    ["AInputQueue_getEvent",0x9010n],["AMotionEvent_getPointerCount",0x9018n],
    ["AMotionEvent_getPointerId",0x9020n],["AMotionEvent_getX",0x9028n],
    ["AMotionEvent_getY",0x9030n],["AMotionEvent_getPressure",0x9038n]
  ]);
  const runtime=new AndroidInputRuntime(host,{clock:()=>10});
  runtime.register(addresses);
  const invoke=(name,args)=>{args.forEach((a,i)=>host.setX(i,a));host.imports.get(addresses.get(name))(host);return host.getX(0);};
  invoke("AInputQueue_attachLooper",[runtime.queuePointer,0x55n,7,0x1234n,0x99n]);
  runtime.enqueueMotion({action:5,pointers:[
    {id:3,x:12.5,y:20.25,pressure:0.75},
    {id:4,x:50,y:60,pressure:1}
  ]});
  await Promise.resolve();
  assert.deepEqual(host.lastCallback,{address:0x1234n,args:[-1n,1n,0x99n]});
  assert.equal(invoke("AInputQueue_hasEvents",[]),1n);
  invoke("AInputQueue_getEvent",[runtime.queuePointer,0x5100n]);
  const event=new DataView(host.memory.buffer).getBigUint64(0x5100,true);
  assert.equal(invoke("AMotionEvent_getPointerCount",[event]),2n);
  assert.equal(invoke("AMotionEvent_getPointerId",[event,1]),4n);
  invoke("AMotionEvent_getX",[event,0]);
  assert.equal(v[0],12.5);
  invoke("AMotionEvent_getY",[event,1]);
  assert.equal(v[0],60);
  invoke("AMotionEvent_getPressure",[event,0]);
  assert.equal(v[0],0.75);
  runtime.detachLooper();
  runtime.destroy();
  assert.equal(runtime.enqueueKey({}),false);
});

test("input queue enforces a bounded event backlog without leaking stale event handles",()=>{
  const {host}=hostFixture();
  const runtime=new AndroidInputRuntime(host,{maxQueueDepth:2,clock:()=>0});
  const first=runtime.enqueueKey({keyCode:1});
  runtime.enqueueKey({keyCode:2});
  runtime.enqueueKey({keyCode:3});
  assert.equal(runtime.queue.length,2);
  assert.equal(runtime.event(first).keyCode,3,"the recycled handle should now resolve to the replacement event");
  assert.equal(runtime.queue[1].pointer,first,"overflow should recycle the dropped event handle");
  const second=runtime.getEvent().pointer;
  assert.equal(runtime.finishEvent(second),true);
  const fourth=runtime.enqueueKey({keyCode:4});
  assert.equal(fourth,second,"finished events should recycle their guest-memory handles");
});


test("browser keyboard and pointer events become Android key and multitouch events",()=>{
  const {host}=hostFixture();
  const runtime=new AndroidInputRuntime(host,{clock:()=>1});
  const listeners=new Map();
  const target={
    addEventListener(name,fn){listeners.set(name,fn);},
    removeEventListener(name){listeners.delete(name);}
  };
  const unbind=runtime.bindBrowserInput(target);
  const key={code:"KeyW",timeStamp:4,repeat:false,shiftKey:false,altKey:false,ctrlKey:false,metaKey:false,cancelable:false};
  listeners.get("keydown")(key);
  assert.equal(runtime.queue[0].type,1);
  assert.equal(runtime.queue[0].keyCode,51);
  const down={pointerId:7,offsetX:120,offsetY:80,clientX:120,clientY:80,
    pointerType:"touch",pressure:0.6,buttons:1,timeStamp:5,cancelable:false};
  listeners.get("pointerdown")(down);
  assert.equal(runtime.queue[1].type,2);
  assert.equal(runtime.queue[1].action,0);
  assert.equal(runtime.queue[1].pointers[0].id,7);
  assert.equal(runtime.queue[1].pointers[0].x,120);
  const move={...down,offsetX:140,timeStamp:6};
  listeners.get("pointermove")(move);
  assert.equal(runtime.queue[2].action,2);
  assert.equal(runtime.queue[2].pointers[0].x,140);
  unbind();
  assert.equal(listeners.size,0);
});


test("browser input preserves Android down-times and scales CSS coordinates to surface pixels", () => {
  const {host}=hostFixture();
  const runtime=new AndroidInputRuntime(host,{clock:()=>0});
  const listeners=new Map();
  const target={
    width:640,height:360,
    addEventListener(name,fn){listeners.set(name,fn);},
    removeEventListener(name){listeners.delete(name);},
    getBoundingClientRect(){return {left:100,top:50,width:320,height:180};}
  };
  const unbind=runtime.bindBrowserInput(target);
  const keyBase={code:"KeyW",repeat:false,shiftKey:false,altKey:false,ctrlKey:false,metaKey:false,cancelable:false};
  listeners.get("keydown")({...keyBase,timeStamp:10});
  listeners.get("keyup")({...keyBase,timeStamp:30});
  assert.equal(runtime.queue[0].downTime,10_000_000n);
  assert.equal(runtime.queue[1].downTime,10_000_000n);

  const pointerBase={pointerId:4,pointerType:"touch",pressure:0.7,buttons:1,cancelable:false};
  listeners.get("pointerdown")({...pointerBase,clientX:180,clientY:95,offsetX:80,offsetY:45,timeStamp:40});
  listeners.get("pointermove")({...pointerBase,clientX:200,clientY:105,offsetX:100,offsetY:55,timeStamp:50});
  listeners.get("pointerup")({...pointerBase,clientX:220,clientY:115,offsetX:120,offsetY:65,timeStamp:60,buttons:0});
  const [down,move,up]=runtime.queue.slice(2);
  assert.equal(down.downTime,40_000_000n);
  assert.equal(move.downTime,40_000_000n);
  assert.equal(up.downTime,40_000_000n);
  assert.equal(down.pointers[0].x,160);
  assert.equal(down.pointers[0].y,90);
  assert.equal(move.pointers[0].x,200);
  assert.equal(move.pointers[0].y,110);
  unbind();
});


test("browser mouse input reports hover, wheel axes, and releases held controls on window blur",()=>{
  const {host}=hostFixture();
  const listeners=new Map(),windowListeners=new Map();
  const target={
    width:800,height:600,
    ownerDocument:{defaultView:{
      addEventListener(name,fn){windowListeners.set(name,fn);},
      removeEventListener(name){windowListeners.delete(name);}
    }},
    addEventListener(name,fn){listeners.set(name,fn);},
    removeEventListener(name){listeners.delete(name);},
    getBoundingClientRect(){return {left:0,top:0,width:400,height:300};},
    focus(){this.focused=true;},
    setPointerCapture(id){this.captured=id;},
    hasPointerCapture(id){return this.captured===id;},
    releasePointerCapture(id){if(this.captured===id)this.captured=null;}
  };
  const runtime=new AndroidInputRuntime(host,{clock:()=>5});
  const unbind=runtime.bindBrowserInput(target);
  const key={code:"KeyW",repeat:false,shiftKey:false,altKey:false,ctrlKey:false,metaKey:false,timeStamp:1,cancelable:false};
  listeners.get("keydown")(key);
  const mouse={pointerId:1,pointerType:"mouse",clientX:100,clientY:80,offsetX:100,offsetY:80,
    buttons:1,pressure:0,timeStamp:2,cancelable:false};
  listeners.get("pointerdown")(mouse);
  assert.equal(target.focused,true);
  assert.equal(target.captured,1);
  assert.equal(runtime.queue[1].source,0x2002);
  assert.equal(runtime.queue[1].action,0);
  listeners.get("pointerup")({...mouse,buttons:0,timeStamp:3});
  assert.equal(target.captured,null);
  listeners.get("pointermove")({...mouse,buttons:0,timeStamp:4});
  assert.equal(runtime.queue[3].action,7);
  assert.equal(runtime.queue[3].source,0x2002);
  listeners.get("wheel")({clientX:100,clientY:80,offsetX:100,offsetY:80,
    deltaX:2,deltaY:3,buttons:0,timeStamp:5,cancelable:false});
  assert.equal(runtime.queue[4].action,8);
  assert.equal(runtime.queue[4].pointers[0].axes[9],-3);
  assert.equal(runtime.queue[4].pointers[0].axes[10],2);
  listeners.get("keydown")({...key,code:"F5",timeStamp:6});
  const beforeBlur=runtime.queue.length;
  windowListeners.get("blur")();
  assert.equal(runtime.queue.length,beforeBlur+2);
  assert.equal(runtime.queue.at(-1).type,1);
  assert.equal(runtime.queue.at(-1).action,1);
  unbind();
  assert.equal(listeners.size,0);
  assert.equal(windowListeners.size,0);
});


test("mouse pointer lock converts relative movement into surface-pixel motion",()=>{
  const {host}=hostFixture();
  const listeners=new Map(),documentListeners=new Map();
  const document={
    pointerLockElement:null,
    addEventListener(name,fn){documentListeners.set(name,fn);},
    removeEventListener(name){documentListeners.delete(name);}
  };
  const target={
    width:800,height:600,ownerDocument:document,
    addEventListener(name,fn){listeners.set(name,fn);},
    removeEventListener(name){listeners.delete(name);},
    getBoundingClientRect(){return {left:0,top:0,width:400,height:300};},
    focus(){},
    requestPointerLock(){
      document.pointerLockElement=this;
      documentListeners.get("pointerlockchange")();
    }
  };
  const runtime=new AndroidInputRuntime(host);
  const unbind=runtime.bindBrowserInput(target);
  listeners.get("pointerdown")({type:"pointerdown",pointerId:1,pointerType:"mouse",
    clientX:200,clientY:150,offsetX:200,offsetY:150,buttons:1,timeStamp:1,cancelable:false});
  assert.equal(document.pointerLockElement,target);
  listeners.get("pointermove")({type:"pointermove",pointerId:1,pointerType:"mouse",
    movementX:12,movementY:-5,buttons:1,timeStamp:2,cancelable:false});
  const move=runtime.queue.at(-1);
  assert.equal(move.source,0x2002);
  assert.equal(move.action,2);
  assert.equal(move.pointers[0].x,424);
  assert.equal(move.pointers[0].y,290);
  unbind();
});
