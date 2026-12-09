const EAGAIN = -11;
const INPUT_TYPE_KEY = 1;
const INPUT_TYPE_MOTION = 2;
const MAX_QUEUE_DEPTH = 4096;

function asI32(value) { return Number(BigInt.asIntN(32, BigInt(value))); }
function asU32(value) { return Number(BigInt.asUintN(32, BigInt(value))); }
function writeI32(host, address, value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  host.writeGuest(address, bytes);
}
function writeU64(host, address, value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(value)), true);
  host.writeGuest(address, bytes);
}
function setReturn(guest, value) { guest.setX(0, BigInt.asUintN(64, BigInt(value))); }
function setFloatReturn(guest, value) { const bytes=new Uint8Array(4);new DataView(bytes.buffer).setFloat32(0,Number(value),true);guest.setV?.(0,BigInt(new DataView(bytes.buffer).getUint32(0,true)),0n); }
function normalize(entries) {
  return entries instanceof Map ? [...entries.entries()]
    : Array.isArray(entries) ? entries.map(x => [x.name, x.address])
      : Object.entries(entries ?? {});
}

/**
 * NDK input queue and event ABI adapter. Browser code feeds normalized key and
 * pointer events with enqueueKey()/enqueueMotion(); guest code consumes them
 * through AInputQueue and reads the opaque events through NDK accessors.
 */
export class AndroidInputRuntime {
  constructor(host, { maxQueueDepth = MAX_QUEUE_DEPTH, clock = () => performance.now() } = {}) {
    if (!host || typeof host.allocateRuntime !== "function"
        || typeof host.readGuest !== "function" || typeof host.writeGuest !== "function"
        || typeof host.registerImport !== "function") {
      throw new TypeError("An initialized EaglerRockHost is required");
    }
    if (!Number.isSafeInteger(maxQueueDepth) || maxQueueDepth < 1 || maxQueueDepth > 65536) {
      throw new RangeError("Invalid Android input queue capacity");
    }
    this.host = host;
    this.maxQueueDepth = maxQueueDepth;
    this.clock = clock;
    this.queuePointer = host.allocateRuntime(8, 8);
    this.queue = [];
    this.events = new Map();
    this.freeEventPointers = [];
    this.nextEventId = 1;
    this.attachedLooper = 0n;
    this.identifier = 0;
    this.callback = 0n;
    this.callbackData = 0n;
    this.destroyed = false;
    host.androidInputRuntime = this;
  }

  enqueueKey(event = {}) {
    return this.#enqueue({
      type: INPUT_TYPE_KEY, deviceId: event.deviceId ?? 0, source: event.source ?? 0x101,
      eventTime: event.eventTimeNs ?? BigInt(Math.max(0, Math.round(this.clock() * 1e6))),
      downTime: event.downTimeNs ?? BigInt(Math.max(0, Math.round(this.clock() * 1e6))),
      action: event.action ?? 0, flags: event.flags ?? 0, keyCode: event.keyCode ?? 0,
      scanCode: event.scanCode ?? 0, metaState: event.metaState ?? 0,
      repeatCount: event.repeatCount ?? 0
    });
  }

  enqueueMotion(event = {}) {
    const pointers = Array.isArray(event.pointers) ? event.pointers : [{
      id: event.pointerId ?? 0, x: event.x ?? 0, y: event.y ?? 0,
      pressure: event.pressure ?? 1, size: event.size ?? 1,
      toolType: event.toolType ?? 1, axes: event.axes ?? {}
    }];
    if (pointers.length < 1 || pointers.length > 32) throw new RangeError("Motion event pointer count must be 1..32");
    return this.#enqueue({
      type: INPUT_TYPE_MOTION, deviceId: event.deviceId ?? 0,
      source: event.source ?? 0x1002,
      eventTime: event.eventTimeNs ?? BigInt(Math.max(0, Math.round(this.clock() * 1e6))),
      downTime: event.downTimeNs ?? 0n, action: event.action ?? 2,
      flags: event.flags ?? 0, metaState: event.metaState ?? 0,
      buttonState: event.buttonState ?? 0, edgeFlags: event.edgeFlags ?? 0,
      xOffset: event.xOffset ?? 0, yOffset: event.yOffset ?? 0,
      xPrecision: event.xPrecision ?? 1, yPrecision: event.yPrecision ?? 1,
      pointers: pointers.map(p => ({
        id: p.id ?? 0, x: Number(p.x ?? 0), y: Number(p.y ?? 0),
        rawX: Number(p.rawX ?? p.x ?? 0), rawY: Number(p.rawY ?? p.y ?? 0),
        pressure: Number(p.pressure ?? 1), size: Number(p.size ?? 1),
        touchMajor: Number(p.touchMajor ?? p.size ?? 1),
        touchMinor: Number(p.touchMinor ?? p.size ?? 1),
        orientation: Number(p.orientation ?? 0), toolType: p.toolType ?? 1,
        axes: { ...(p.axes ?? {}) }
      }))
    });
  }

  bindBrowserInput(target, { preventDefault = true, keyMap = {}, focusOnPointerDown = true, pointerLock = true } = {}) {
    if (!target || typeof target.addEventListener !== "function"
        || typeof target.removeEventListener !== "function") {
      throw new TypeError("A DOM event target such as the game canvas is required");
    }
    const defaultKeys = {
      KeyA:29,KeyB:30,KeyC:31,KeyD:32,KeyE:33,KeyF:34,KeyG:35,KeyH:36,
      KeyI:37,KeyJ:38,KeyK:39,KeyL:40,KeyM:41,KeyN:42,KeyO:43,KeyP:44,
      KeyQ:45,KeyR:46,KeyS:47,KeyT:48,KeyU:49,KeyV:50,KeyW:51,KeyX:52,
      KeyY:53,KeyZ:54,Digit1:8,Digit2:9,Digit3:10,Digit4:11,Digit5:12,
      Digit6:13,Digit7:14,Digit8:15,Digit9:16,Digit0:7,Enter:66,Escape:111,
      Space:62,Backspace:67,Tab:61,ArrowUp:19,ArrowDown:20,ArrowLeft:21,
      ArrowRight:22,ShiftLeft:59,ShiftRight:60,ControlLeft:113,ControlRight:114,
      AltLeft:57,AltRight:58,CapsLock:115,Delete:112,Insert:124,Home:122,
      End:123,PageUp:92,PageDown:93, F1:131,F2:132,F3:133,F4:134,F5:135,
      F6:136,F7:137,F8:138,F9:139,F10:140,F11:141,F12:142,
      Minus:69,Equal:70,BracketLeft:71,BracketRight:72,Backslash:73,
      Semicolon:74,Quote:75,Backquote:68,Comma:55,Period:56,Slash:76,
      Numpad0:144,Numpad1:145,Numpad2:146,Numpad3:147,Numpad4:148,
      Numpad5:149,Numpad6:150,Numpad7:151,Numpad8:152,Numpad9:153,
      NumpadAdd:157,NumpadSubtract:156,NumpadMultiply:155,NumpadDivide:154,
      NumpadDecimal:158,NumpadEnter:160
    };
    const keys = { ...defaultKeys, ...keyMap };
    const activePointers = new Map();
    const keyDownTimes = new Map();
    let gestureDownTime = null;
    let lockedMousePosition = null;
    let pointerWasLocked = false;
    const listeners = [];
    const view = target.ownerDocument?.defaultView ?? null;
    const listen = (eventTarget, name, fn) => {
      if (!eventTarget?.addEventListener) return;
      eventTarget.addEventListener(name, fn, { passive: !preventDefault });
      listeners.push([eventTarget,name,fn]);
    };
    const consume = event => { if (preventDefault && event.cancelable) event.preventDefault(); };
    const timeNs = event => {
      const timestamp = Number(event?.timeStamp);
      const milliseconds = Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : this.clock();
      return BigInt(Math.max(0, Math.round(milliseconds * 1e6)));
    };
    const key = action => event => {
      const code = keys[event.code];
      if (code == null) return;
      consume(event);
      const eventTimeNs = timeNs(event);
      if (action === 0 && !keyDownTimes.has(event.code)) keyDownTimes.set(event.code, eventTimeNs);
      const downTimeNs = keyDownTimes.get(event.code) ?? eventTimeNs;
      const metaState = (event.shiftKey?1:0)|(event.altKey?2:0)
        |(event.ctrlKey?0x1000:0)|(event.metaKey?0x10000:0);
      this.enqueueKey({ action, keyCode:code, scanCode:0,
        repeatCount:event.repeat?1:0, metaState, eventTimeNs, downTimeNs });
      if (action === 1) keyDownTimes.delete(event.code);
    };
    const point = event => {
      const locked = event.pointerType === "mouse"
        && target.ownerDocument?.pointerLockElement === target;
      const rect = typeof target.getBoundingClientRect === "function"
        ? target.getBoundingClientRect() : null;
      const surfaceWidth = Number(target.width) > 0 ? Number(target.width) : rect?.width ?? 0;
      const surfaceHeight = Number(target.height) > 0 ? Number(target.height) : rect?.height ?? 0;
      let x = Number(event.offsetX ?? event.clientX ?? 0);
      let y = Number(event.offsetY ?? event.clientY ?? 0);
      if (locked && rect && rect.width > 0 && rect.height > 0) {
        if (!lockedMousePosition) {
          lockedMousePosition = {x:surfaceWidth/2,y:surfaceHeight/2};
        }
        if (event.type === "pointermove") {
          lockedMousePosition.x += Number(event.movementX ?? 0) * surfaceWidth / rect.width;
          lockedMousePosition.y += Number(event.movementY ?? 0) * surfaceHeight / rect.height;
          lockedMousePosition.x = Math.max(0,Math.min(surfaceWidth,lockedMousePosition.x));
          lockedMousePosition.y = Math.max(0,Math.min(surfaceHeight,lockedMousePosition.y));
        }
        x=lockedMousePosition.x;y=lockedMousePosition.y;
      } else if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
          && rect && rect.width > 0 && rect.height > 0) {
        x = (event.clientX - rect.left) * surfaceWidth / rect.width;
        y = (event.clientY - rect.top) * surfaceHeight / rect.height;
      }
      return {
        id:event.pointerId??0,x,y,rawX:locked?x:(event.clientX??x),
        rawY:locked?y:(event.clientY??y),pressure:event.pressure??1,size:1,
        toolType:event.pointerType==="touch"?1:event.pointerType==="pen"?2:3
      };
    };
    const motion = (action,event) => {
      consume(event);
      const eventTimeNs = timeNs(event);
      const isMouse = event.pointerType === "mouse";
      if (action === 0 && activePointers.size === 0) gestureDownTime = eventTimeNs;
      if (event.pointerId != null && (!isMouse || action === 0 || action === 5
          || (action === 2 && activePointers.has(event.pointerId)))) {
        activePointers.set(event.pointerId,point(event));
      }
      const pointers=[...activePointers.values()];
      const current=point(event);
      const pointerList=pointers.length?pointers:[current];
      const pointerIndex=pointerList.findIndex(p=>p.id===(event.pointerId??0));
      const encodedAction=(action===5||action===6)
        ? (action|((Math.max(0,pointerIndex)&0xff)<<8)) : action;
      const hoverMove=isMouse && action===2 && Number(event.buttons??0)===0;
      this.enqueueMotion({
        action:hoverMove?7:encodedAction,eventTimeNs,
        downTimeNs:gestureDownTime ?? eventTimeNs,
        source:isMouse?0x2002:event.pointerType==="pen"?0x4002:0x1002,
        buttonState:event.buttons??0,pointers:pointerList
      });
      if (action===1||action===3||action===6) activePointers.delete(event.pointerId);
      if (activePointers.size===0) gestureDownTime=null;
    };
    const pointerDown = event => {
      if (focusOnPointerDown && typeof target.focus === "function") {
        try { target.focus({ preventScroll:true }); } catch { target.focus(); }
      }
      if (pointerLock && event.pointerType === "mouse" && typeof target.requestPointerLock === "function") {
        try { Promise.resolve(target.requestPointerLock()).catch(() => {}); } catch {}
      }
      if (typeof target.setPointerCapture === "function" && event.pointerId != null) {
        try { target.setPointerCapture(event.pointerId); } catch {}
      }
      motion(activePointers.size?5:0,event);
    };
    const pointerUp = event => {
      motion(activePointers.size>1?6:1,event);
      if (typeof target.releasePointerCapture === "function" && event.pointerId != null) {
        try { if (!target.hasPointerCapture || target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId); } catch {}
      }
    };
    const releaseAll = () => {
      const now=BigInt(Math.max(0,Math.round(this.clock()*1e6)));
      for (const [code,downTimeNs] of keyDownTimes) {
        const keyCode=keys[code];
        if (keyCode!=null) this.enqueueKey({action:1,keyCode,eventTimeNs:now,downTimeNs});
      }
      keyDownTimes.clear();
      if (activePointers.size) {
        this.enqueueMotion({action:3,eventTimeNs:now,downTimeNs:gestureDownTime??now,
          pointers:[...activePointers.values()],source:[...activePointers.values()][0]?.toolType===3?0x2002:0x1002});
      }
      activePointers.clear();
      gestureDownTime=null;
    };
    listen(target,"keydown",key(0));listen(target,"keyup",key(1));
    listen(target,"pointerdown",pointerDown);
    listen(target,"pointermove",event=>motion(2,event));
    listen(target,"pointerup",pointerUp);
    listen(target,"pointercancel",event=>motion(3,event));
    listen(target,"wheel",event=>{
      consume(event);
      const p=point(event);
      this.enqueueMotion({action:8,source:0x2002,eventTimeNs:timeNs(event),
        buttonState:event.buttons??0,pointers:[{...p,axes:{9:-Number(event.deltaY??0),10:Number(event.deltaX??0)}}]});
    });
    listen(view,"blur",releaseAll);
    listen(target.ownerDocument,"pointerlockchange",()=>{
      const locked=target.ownerDocument?.pointerLockElement===target;
      if (locked) {
        const rect=target.getBoundingClientRect?.();
        lockedMousePosition=rect?{
          x:(Number(target.width)>0?Number(target.width):rect.width)/2,
          y:(Number(target.height)>0?Number(target.height):rect.height)/2
        }:null;
      } else if (pointerWasLocked) {
        lockedMousePosition=null;
        releaseAll();
      }
      pointerWasLocked=locked;
    });
    return () => {
      for(const [eventTarget,name,fn] of listeners) eventTarget.removeEventListener(name,fn);
      releaseAll();
      if (target.ownerDocument?.pointerLockElement === target) {
        try { target.ownerDocument.exitPointerLock?.(); } catch {}
      }
      activePointers.clear();
      keyDownTimes.clear();
      gestureDownTime=null;
    };
  }

  #enqueue(event) {
    if (this.destroyed) return false;
    if (this.queue.length >= this.maxQueueDepth) {
      const dropped=this.queue.shift();
      if(dropped && this.events.delete(dropped.pointer.toString())) this.freeEventPointers.push(dropped.pointer);
    }
    const pointer = this.freeEventPointers.pop() ?? this.host.allocateRuntime(64, 8);
    event.pointer = pointer;
    this.events.set(pointer.toString(), event);
    this.queue.push(event);
    this.#notifyLooper();
    return pointer;
  }

  #notifyLooper() {
    if (this.callback === 0n || this.attachedLooper === 0n || this.queue.length === 0
        || typeof this.host.callGuestFunctionAsync !== "function") return;
    const callback = this.callback;
    Promise.resolve(this.host.callGuestFunctionAsync(callback,
      [-1n, 1n, this.callbackData])).then(result => {
      if (this.callback === callback && result?.value === 0n) this.callback = 0n;
    }).catch(() => {
      // The guest may already be executing; the queued event remains available
      // to AInputQueue_getEvent and the next looper notification can retry.
    });
  }

  attachLooper(looper, identifier, callback, data) {
    if (this.destroyed) return -22;
    this.attachedLooper = BigInt(looper);
    this.identifier = asI32(identifier);
    this.callback = BigInt(callback);
    this.callbackData = BigInt(data);
    if (this.queue.length) this.#notifyLooper();
    return 0;
  }

  detachLooper() {
    this.attachedLooper = 0n;
    this.callback = 0n;
    this.callbackData = 0n;
    return 0;
  }

  getEvent() {
    return this.queue.shift() ?? null;
  }

  event(pointer) {
    return this.events.get(BigInt(pointer).toString()) ?? null;
  }

  finishEvent(pointer) {
    const address=BigInt(pointer);
    const key=address.toString();
    if (!this.events.delete(key)) return false;
    this.freeEventPointers.push(address);
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.detachLooper();
    this.queue.length = 0;
    this.events.clear();
    this.freeEventPointers.length = 0;
  }

  handlers() {
    const h = {};
    const add = (name, fn) => { h[name] = guest => {
      try { fn(guest); } catch { setReturn(guest, -22); }
    }; };
    const a = (g, n) => g.getX(n);
    const event = g => this.event(a(g, 0));
    const val = (g, key, fallback = 0) => {
      const e = event(g); return e && e[key] != null ? e[key] : fallback;
    };
    const motion = (g) => { const e=event(g); return e?.type===INPUT_TYPE_MOTION?e:null; };
    const pointer = (g) => { const e=motion(g); const i=asI32(a(g,1)); return e && i>=0 && i<e.pointers.length?e.pointers[i]:null; };
    add("AInputQueue_attachLooper",g=>setReturn(g,this.attachLooper(a(g,1),a(g,2),a(g,3),a(g,4))));
    add("AInputQueue_detachLooper",g=>setReturn(g,this.detachLooper()));
    add("AInputQueue_hasEvents",g=>setReturn(g,this.queue.length?1:0));
    add("AInputQueue_getEvent",g=>{if(a(g,1)===0n){setReturn(g,-22);return;}const e=this.getEvent();if(!e){setReturn(g,EAGAIN);return;}writeU64(this.host,a(g,1),e.pointer);setReturn(g,0);});
    add("AInputQueue_preDispatchEvent",g=>setReturn(g,0));
    add("AInputQueue_finishEvent",g=>this.finishEvent(a(g,1)));
    add("AInputEvent_getType",g=>setReturn(g,val(g,"type")));
    add("AInputEvent_getDeviceId",g=>setReturn(g,val(g,"deviceId")));
    add("AInputEvent_getSource",g=>setReturn(g,val(g,"source")));
    add("AInputEvent_getEventTime",g=>setReturn(g,val(g,"eventTime",0n)));
    add("AKeyEvent_getAction",g=>setReturn(g,val(g,"action")));
    add("AKeyEvent_getFlags",g=>setReturn(g,val(g,"flags")));
    add("AKeyEvent_getKeyCode",g=>setReturn(g,val(g,"keyCode")));
    add("AKeyEvent_getScanCode",g=>setReturn(g,val(g,"scanCode")));
    add("AKeyEvent_getMetaState",g=>setReturn(g,val(g,"metaState")));
    add("AKeyEvent_getRepeatCount",g=>setReturn(g,val(g,"repeatCount")));
    add("AKeyEvent_getDownTime",g=>setReturn(g,val(g,"downTime",0n)));
    add("AMotionEvent_getAction",g=>setReturn(g,val(g,"action")));
    add("AMotionEvent_getFlags",g=>setReturn(g,val(g,"flags")));
    add("AMotionEvent_getMetaState",g=>setReturn(g,val(g,"metaState")));
    add("AMotionEvent_getButtonState",g=>setReturn(g,val(g,"buttonState")));
    add("AMotionEvent_getEdgeFlags",g=>setReturn(g,val(g,"edgeFlags")));
    add("AMotionEvent_getPointerCount",g=>setReturn(g,motion(g)?.pointers.length??0));
    add("AMotionEvent_getPointerId",g=>setReturn(g,pointer(g)?.id??-1));
    add("AMotionEvent_getToolType",g=>setReturn(g,pointer(g)?.toolType??0));
    add("AMotionEvent_getX",g=>setFloatReturn(g,pointer(g)?.x??0));
    add("AMotionEvent_getY",g=>setFloatReturn(g,pointer(g)?.y??0));
    add("AMotionEvent_getRawX",g=>setFloatReturn(g,pointer(g)?.rawX??0));
    add("AMotionEvent_getRawY",g=>setFloatReturn(g,pointer(g)?.rawY??0));
    add("AMotionEvent_getPressure",g=>setFloatReturn(g,pointer(g)?.pressure??0));
    add("AMotionEvent_getSize",g=>setFloatReturn(g,pointer(g)?.size??0));
    add("AMotionEvent_getTouchMajor",g=>setFloatReturn(g,pointer(g)?.touchMajor??0));
    add("AMotionEvent_getTouchMinor",g=>setFloatReturn(g,pointer(g)?.touchMinor??0));
    add("AMotionEvent_getOrientation",g=>setFloatReturn(g,pointer(g)?.orientation??0));
    add("AMotionEvent_getXOffset",g=>setFloatReturn(g,val(g,"xOffset")));
    add("AMotionEvent_getYOffset",g=>setFloatReturn(g,val(g,"yOffset")));
    add("AMotionEvent_getXPrecision",g=>setFloatReturn(g,val(g,"xPrecision")));
    add("AMotionEvent_getYPrecision",g=>setFloatReturn(g,val(g,"yPrecision")));
    add("AMotionEvent_getDownTime",g=>setReturn(g,val(g,"downTime",0n)));
    add("AMotionEvent_getAxisValue",g=>{const e=motion(g),i=asI32(a(g,2)),p=e&&i>=0&&i<e.pointers.length?e.pointers[i]:null;setFloatReturn(g,p?.axes?.[asU32(a(g,1))]??0);});
    return h;
  }

  register(symbolAddresses) {
    const registered=[],unhandled=[],handlers=this.handlers();
    for(const [name,address] of normalize(symbolAddresses)){
      if(address==null)continue;
      const handler=handlers[name];if(!handler){unhandled.push(name);continue;}
      const ptr=BigInt(address),existing=this.host.imports.get(ptr);
      if(existing){if(this.host.importNames?.get(ptr)!==name)throw new RangeError("Android input import address conflict");}
      else this.host.registerImport(ptr,handler,name);
      registered.push(name);
    }
    return {runtime:this,registered,unhandled};
  }
}

export function registerAndroidInputImports(host, symbolAddresses, options={}) {
  const runtime=options.runtime??new AndroidInputRuntime(host,options);
  host.androidInputRuntime=runtime;
  return runtime.register(symbolAddresses);
}
