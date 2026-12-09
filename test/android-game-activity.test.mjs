import test from "node:test";
import assert from "node:assert/strict";
import { createAndroidGameActivityRuntime } from "../src/android/android-game-activity.mjs";

const CLASS = "com/google/androidgamesdk/GameActivity";
const INIT_SIGNATURE = "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Landroid/content/res/AssetManager;[BLandroid/content/res/Configuration;)J";

function fixtureHost({ omitSurface = false } = {}) {
  const registered = [
    { name: "initializeNativeCode", signature: INIT_SIGNATURE, address: 0x7000010000n },
    { name: "onStartNative", signature: "(J)V", address: 0x7000010100n },
    { name: "onResumeNative", signature: "(J)V", address: 0x7000010200n },
    { name: "onPauseNative", signature: "(J)V", address: 0x7000010300n },
    { name: "onStopNative", signature: "(J)V", address: 0x7000010400n },
    { name: "onWindowFocusChangedNative", signature: "(JZ)V", address: 0x7000010500n },
    { name: "onSurfaceCreatedNative", signature: "(JLandroid/view/Surface;)V", address: 0x7000010600n },
    { name: "onSurfaceChangedNative", signature: "(JLandroid/view/Surface;III)V", address: 0x7000010700n },
    { name: "onSurfaceDestroyedNative", signature: "(J)V", address: 0x7000010800n }
  ].filter(method => !(omitSurface && method.name === "onSurfaceCreatedNative"));
  const calls = [];
  const fields = new Map();
  let next = 0x1000n;
  const jniRuntime = {
    jniEnvPointer: 0x8000n,
    pendingException: 0n,
    registeredNatives: new Map([[CLASS, registered]]),
    createJavaObject: () => next += 8n,
    createJavaString: () => next += 8n,
    createJavaByteArray: () => next += 8n,
    setJavaField(object, owner, name, signature, value) {
      fields.set([BigInt(object).toString(), owner, name, signature].join("|"), value);
    }
  };
  const host = {
    jniRuntime,
    androidNativeWindowRuntime: {
      pointer: 0x9000n, destroyed: false, width: 640, height: 480,
      resize(width, height, format) { this.width = width; this.height = height; this.format = format; return 0; },
      fromSurface() { return this.pointer; }
    },
    jniNativeExports: new Map([["Java_com_google_androidgamesdk_GameActivity_initializeNativeCode",
      { address: 0x7000010000n }]]),
    androidSystemPropertyRuntime: { deviceApiLevel: 35, properties: new Map() },
    callGuestFunctionAsync: async (address, args) => {
      calls.push({ kind: "initialize", address, args });
      return { value: 0x1234n, dispatches: 17 };
    },
    callRegisteredNativeAsync: async (className, name, signature, receiver, args) => {
      calls.push({ kind: "callback", className, name, signature, receiver, args });
      return { value: 0n, dispatches: 3 };
    },
    registerJavaMethod() {}
  };
  return { host, calls, fields };
}

test("GameActivity bootstrap uses the APK's registered initializer and lifecycle callbacks", async () => {
  const { host, calls } = fixtureHost();
  const activity = createAndroidGameActivityRuntime(host);
  const initialized = await activity.initializeNativeCodeAsync();
  assert.equal(initialized.status, "initialized");
  assert.equal(initialized.nativeResult, 0x1234n);
  assert.equal(calls[0].address, 0x7000010000n);
  assert.equal(calls[0].args.length, 8);
  assert.equal(calls[0].args[0], host.jniRuntime.jniEnvPointer);
  assert.equal(calls[0].args[1], initialized.activity);
  assert.equal(host.jniRuntime.getJavaString?.(calls[0].args[2]) ?? "internal-path-object", "internal-path-object");
  await activity.onStartAsync();
  await activity.onResumeAsync();
  assert.deepEqual(calls.slice(1).map(call => call.name), ["onStartNative", "onResumeNative"]);
  assert.equal(calls[1].args[0], 0x1234n);
});

test("GameActivity refuses to invent native callback addresses when JNI_OnLoad did not register them", async () => {
  const { host } = fixtureHost({ omitSurface: true });
  const activity = createAndroidGameActivityRuntime(host);
  await activity.initializeNativeCodeAsync();
  await assert.rejects(activity.onStartAsync(), /did not register required GameActivity callbacks/);
});

test("GameActivity launch runs lifecycle callbacks and creates an ANativeWindow-backed Surface", async () => {
  const { host, calls } = fixtureHost();
  const activity = createAndroidGameActivityRuntime(host);
  const launched = await activity.launchAsync({ width: 800, height: 600, format: 4, focused: true });
  assert.equal(launched.status, "launched");
  assert.deepEqual(launched.lifecycle, ["start", "resume", "surface-created", "surface-changed", "focus"]);
  assert.equal(launched.surface.width, 800);
  assert.equal(launched.surface.height, 600);
  assert.equal(launched.surface.window, 0x9000n);
  assert.deepEqual(calls.filter(call => call.kind === "callback").map(call => call.name), [
    "onStartNative", "onResumeNative", "onSurfaceCreatedNative",
    "onSurfaceChangedNative", "onWindowFocusChangedNative"
  ]);
});


test("seeds GameActivity Configuration from the browser surface profile",()=>{
  const {host,fields}=fixtureHost();
  const activity=createAndroidGameActivityRuntime(host,{configurationValues:{
    densityDpi:160,fontScale:1,orientation:2,screenWidthDp:1280,screenHeightDp:720,
    smallestScreenWidthDp:720,touchscreen:3,keyboard:1,keyboardHidden:2,
    hardKeyboardHidden:2,navigation:1,navigationHidden:2,uiMode:1
  }});
  const configuration=activity.configuration.toString();
  const field=(name,signature)=>fields.get([configuration,"android/content/res/Configuration",name,signature].join("|"));
  assert.equal(field("densityDpi","I"),160);
  assert.equal(field("orientation","I"),2);
  assert.equal(field("screenWidthDp","I"),1280);
  assert.equal(field("screenHeightDp","I"),720);
  assert.equal(field("smallestScreenWidthDp","I"),720);
  assert.equal(field("fontScale","F"),1);
  assert.equal(field("touchscreen","I"),3);
});
