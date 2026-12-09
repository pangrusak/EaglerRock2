/**
 * Browser-side bootstrap for Android's GameActivity-based applications.
 *
 * Minecraft Bedrock's MainActivity extends com.google.androidgamesdk.GameActivity.
 * This invokes the actual GameActivity JNI initializer; it is intentionally
 * separate from the NativeActivity lifecycle scaffold.
 */
import { registerAndroidJavaFramework } from "./android-java-framework.mjs";

const GAME_ACTIVITY_INITIALIZER =
  "Java_com_google_androidgamesdk_GameActivity_initializeNativeCode";
const MAIN_ACTIVITY_CLASS = "com/mojang/minecraftpe/MainActivity";

function nonEmptyString(value, name) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new TypeError(name + " must be a non-empty string without NUL bytes");
  }
  return value;
}

function validHandle(value, name) {
  const handle = BigInt(value);
  if (handle <= 0n || (handle & 7n) !== 0n) {
    throw new RangeError(name + " must be a nonzero aligned Java object handle");
  }
  return handle;
}

export class AndroidGameActivityRuntime {
  constructor(host, {
    nativeCodeAddress = null,
    internalDataPath = host?.androidAppPaths?.internalDataPath ?? "/data/user/0/com.mojang.minecraftpe/files",
    externalDataPath = host?.androidAppPaths?.externalDataPath ?? "/storage/emulated/0/Android/data/com.mojang.minecraftpe/files",
    obbPath = host?.androidAppPaths?.obbPath ?? "/storage/emulated/0/Android/obb/com.mojang.minecraftpe",
    activity = null,
    assetManager = null,
    savedState = [],
    configuration = null,
    configurationValues = {},
    maxDispatches = host?.maxDispatches,
    onActivityCommand = null
  } = {}) {
    if (host == null || typeof host.callGuestFunctionAsync !== "function"
        || typeof host.callRegisteredNativeAsync !== "function" || host.jniRuntime == null
        || typeof host.jniRuntime.createJavaObject !== "function"
        || typeof host.jniRuntime.createJavaString !== "function"
        || typeof host.jniRuntime.createJavaByteArray !== "function") {
      throw new TypeError("A loaded EaglerRockHost with the Bionic JNI runtime is required");
    }
    const exported = host.jniNativeExports?.get(GAME_ACTIVITY_INITIALIZER);
    const address = nativeCodeAddress ?? exported?.address;
    if (address == null) {
      throw new RangeError("GameActivity JNI initializer is not present in the loaded APK symbols");
    }
    this.host = host;
    this.jni = host.jniRuntime;
    this.nativeCodeAddress = BigInt(address);
    if (this.nativeCodeAddress <= 0n || (this.nativeCodeAddress & 3n) !== 0n) {
      throw new RangeError("GameActivity initializer address must be nonzero and AArch64-aligned");
    }
    this.paths = {
      internalDataPath: nonEmptyString(internalDataPath, "internalDataPath"),
      externalDataPath: nonEmptyString(externalDataPath, "externalDataPath"),
      obbPath: nonEmptyString(obbPath, "obbPath")
    };
    this.activity = activity == null
      ? this.jni.createJavaObject(MAIN_ACTIVITY_CLASS) : validHandle(activity, "activity");
    this.assetManager = assetManager == null
      ? this.jni.createJavaObject("android/content/res/AssetManager")
      : validHandle(assetManager, "assetManager");
    this.savedState = this.jni.createJavaByteArray(savedState);
    this.configuration = configuration == null
      ? this.jni.createJavaObject("android/content/res/Configuration")
      : validHandle(configuration, "configuration");
    this.configurationValues = { ...configurationValues };
    if (Object.keys(this.configurationValues).length > 0) {
      if (typeof this.jni.setJavaField !== "function") {
        throw new TypeError("JNI runtime does not support seeding Android Configuration fields");
      }
      const fields = {
        colorMode: "I", densityDpi: "I", fontScale: "F",
        fontWeightAdjustment: "I", hardKeyboardHidden: "I", keyboard: "I",
        keyboardHidden: "I", mcc: "I", mnc: "I", navigation: "I",
        navigationHidden: "I", orientation: "I", screenHeightDp: "I",
        screenLayout: "I", screenWidthDp: "I", smallestScreenWidthDp: "I",
        touchscreen: "I", uiMode: "I"
      };
      for (const [name, value] of Object.entries(this.configurationValues)) {
        const descriptor = fields[name];
        if (!descriptor) throw new RangeError("Unsupported Android Configuration field: " + name);
        this.jni.setJavaField(this.configuration,
          "android/content/res/Configuration", name, descriptor, value);
      }
    }
    // GameActivity's JNI initializer signature is (internal, obb, external,
    // AssetManager, savedState). Keep this order identical to the Android SDK.
    this.pathStrings = [
      this.jni.createJavaString(this.paths.internalDataPath),
      this.jni.createJavaString(this.paths.obbPath),
      this.jni.createJavaString(this.paths.externalDataPath)
    ];
    this.maxDispatches = maxDispatches;
    this.onActivityCommand = onActivityCommand;
    this.activityCommands = [];
    this.windowFlags = 0;
    this.imeEditorInfo = { inputType: 0, actionId: 0, imeOptions: 0 };
    this.finished = false;
    this.javaFramework = registerAndroidJavaFramework(host, {
      packageName: "com.mojang.minecraftpe",
      activity: this.activity,
      assetManager: this.assetManager,
      internalDataPath: this.paths.internalDataPath,
      externalDataPath: this.paths.externalDataPath,
      obbPath: this.paths.obbPath
    });
    this.#registerFrameworkMethods();
    this.state = "ready";
    this.initialization = null;
    this.surface = null;
    this.surfaceHandles = new Map();
    if (host.androidNativeWindowRuntime) this.bindNativeWindow(host.androidNativeWindowRuntime);
  }

  #registerFrameworkMethods() {
    if (typeof this.host.registerJavaMethod !== "function") return;
    const register = (name, signature, handler, isStatic = false) =>
      this.host.registerJavaMethod(
        "com/google/androidgamesdk/GameActivity", name, signature, handler, { isStatic });
    const command = (type, values = {}) => {
      const event = { type, ...values };
      this.activityCommands.push(event);
      this.onActivityCommand?.(event);
    };

    register("finish", "()V", () => {
      this.finished = true;
      command("finish");
    });
    // JNI method IDs are keyed by the class supplied to GetMethodID. Native
    // callbacks may ask for these inherited methods through MainActivity's
    // concrete class rather than GameActivity.
    this.host.registerJavaMethod(MAIN_ACTIVITY_CLASS, "finish", "()V", () => {
      this.finished = true;
      command("finish");
    });
    this.host.registerJavaMethod("android/app/Activity", "finish", "()V", () => {
      this.finished = true;
      command("finish");
    });
    register("setWindowFlags", "(II)V", ({ args }) => {
      const values = Number(args[0]) >>> 0;
      const mask = Number(args[1]) >>> 0;
      this.windowFlags = ((this.windowFlags & ~mask) | (values & mask)) >>> 0;
      command("window-flags", { values, mask, flags: this.windowFlags });
    });
    register("setImeEditorInfoFields", "(III)V", ({ args }) => {
      this.imeEditorInfo = {
        inputType: Number(args[0]) | 0,
        actionId: Number(args[1]) | 0,
        imeOptions: Number(args[2]) | 0
      };
      command("ime-editor-info", { ...this.imeEditorInfo });
    });
    // No browser system bars or Android IME are exposed yet. Returning null is
    // the real Android-compatible "no insets" result; native GameActivity
    // explicitly zeroes its inset rectangles for null objects.
    register("getWindowInsets", "(I)Landroidx/core/graphics/Insets;", () => 0n);
    register("getWaterfallInsets", "()Landroidx/core/graphics/Insets;", () => 0n);

    const insetTypes = {
      captionBar: 4, displayCutout: 128, ime: 8,
      mandatorySystemGestures: 32, navigationBars: 2,
      statusBars: 1, systemBars: 7, systemGestures: 16,
      tappableElement: 64
    };
    for (const [name, value] of Object.entries(insetTypes)) {
      this.host.registerJavaMethod(
        "androidx/core/view/WindowInsetsCompat$Type", name, "()I",
        () => value, { isStatic: true });
    }
  }

  /**
   * Connects a browser ANativeWindow to Java Surface objects passed through
   * ANativeWindow_fromSurface. The guest still owns the actual lifecycle calls;
   * this bridge does not pretend that a Java SurfaceView was created.
   */
  bindNativeWindow(window) {
    if (!window || typeof window.fromSurface !== "function"
        || typeof window.pointer !== "bigint" || window.destroyed) {
      throw new TypeError("A live AndroidNativeWindowRuntime is required");
    }
    this.windowRuntime = window;
    window.surfaceResolver = (_env, surface) =>
      this.surfaceHandles.has(BigInt(surface)) ? window.pointer : 0n;
    return window;
  }

  createNativeSurface() {
    if (this.state !== "initialized") {
      throw new Error("GameActivity must initialize before creating its native Surface");
    }
    const window = this.windowRuntime ?? this.host.androidNativeWindowRuntime;
    if (!window || window.destroyed) {
      throw new Error("A live browser ANativeWindow must be created before its Java Surface");
    }
    this.bindNativeWindow(window);
    const surface = this.jni.createJavaObject("android/view/Surface");
    this.surfaceHandles.set(surface, window.pointer);
    return surface;
  }

  destroyNativeSurface(surface) {
    const handle = BigInt(surface);
    return this.surfaceHandles.delete(handle);
  }

  initializeNativeCode() {
    if (this.state !== "ready") {
      throw new Error("GameActivity native initialization can only run once");
    }
    const args = [
      this.jni.jniEnvPointer,
      this.activity,
      ...this.pathStrings,
      this.assetManager,
      this.savedState,
      this.configuration
    ];
    if (args.some(value => value == null)) {
      throw new Error("GameActivity bootstrap is missing a JNI argument");
    }
    const result = this.host.callGuestFunction(this.nativeCodeAddress, args, {
      maxDispatches: this.maxDispatches
    });
    if (this.jni.pendingException !== 0n) {
      throw new Error("GameActivity initializer left a pending Java exception");
    }
    this.initialization = result;
    this.nativeCodeHandle = BigInt(result.value);
    if (this.nativeCodeHandle === 0n) {
      this.state = "failed";
      throw new Error("GameActivity initializer returned a null native-code handle");
    }
    this.state = "initialized";
    return {
      status: "initialized",
      nativeResult: this.nativeCodeHandle,
      dispatches: result.dispatches,
      activity: this.activity,
      assetManager: this.assetManager,
      savedState: this.savedState,
      configuration: this.configuration
    };
  }

  async initializeNativeCodeAsync() {
    if (this.state !== "ready") {
      throw new Error("GameActivity native initialization can only run once");
    }
    const args = [
      this.jni.jniEnvPointer, this.activity, ...this.pathStrings,
      this.assetManager, this.savedState, this.configuration
    ];
    if (args.some(value => value == null)) {
      throw new Error("GameActivity bootstrap is missing a JNI argument");
    }
    const result = await this.host.callGuestFunctionAsync(this.nativeCodeAddress, args, {
      maxDispatches: this.maxDispatches
    });
    if (this.jni.pendingException !== 0n) {
      throw new Error("GameActivity initializer left a pending Java exception");
    }
    this.initialization = result;
    this.nativeCodeHandle = BigInt(result.value);
    if (this.nativeCodeHandle === 0n) {
      this.state = "failed";
      throw new Error("GameActivity initializer returned a null native-code handle");
    }
    this.state = "initialized";
    return {
      status: "initialized", nativeResult: this.nativeCodeHandle,
      dispatches: result.dispatches, activity: this.activity,
      assetManager: this.assetManager, savedState: this.savedState,
      configuration: this.configuration
    };
  }

  ensureGameActivityNativesRegistered() {
    const jni = this.host?.jniRuntime;
    if (!jni?.registeredNatives) return;
    const cls = "com/google/androidgamesdk/GameActivity";
    const existing = jni.registeredNatives.get(cls);
    const required = ["onStartNative", "onResumeNative", "onPauseNative", "onStopNative",
      "onWindowFocusChangedNative", "onSurfaceCreatedNative", "onSurfaceChangedNative",
      "onSurfaceDestroyedNative"];
    if (!Array.isArray(existing)) {
      throw new Error("GameActivity native callbacks were not registered by the APK's JNI_OnLoad");
    }
    const names = new Set(existing.map(method => method.name));
    const missing = required.filter(name => !names.has(name));
    if (missing.length) {
      throw new Error("APK did not register required GameActivity callbacks: " + missing.join(", "));
    }
  }

  async callGameActivityNativeAsync(methodName, signature, args = [], options = {}) {
    if (this.state !== "initialized") {
      throw new Error("GameActivity must initialize before GameActivity native callbacks");
    }
    this.ensureGameActivityNativesRegistered();
    return this.host.callRegisteredNativeAsync(
      "com/google/androidgamesdk/GameActivity", methodName, signature,
      this.activity, args, options
    );
  }

  async callLifecycleAsync(methodName, args = [], options = {}) {
    const signatures = {
      onStartNative: "(J)V", onResumeNative: "(J)V",
      onPauseNative: "(J)V", onStopNative: "(J)V",
      onWindowFocusChangedNative: "(JZ)V",
      onSurfaceCreatedNative: "(JLandroid/view/Surface;)V",
      onSurfaceChangedNative: "(JLandroid/view/Surface;III)V",
      onSurfaceRedrawNeededNative: "(JLandroid/view/Surface;)V",
      onSurfaceDestroyedNative: "(J)V"
    };
    const signature = signatures[methodName];
    if (!signature) throw new RangeError("Unsupported GameActivity lifecycle callback: " + methodName);
    return this.callGameActivityNativeAsync(methodName, signature,
      [this.nativeCodeHandle, ...args], options);
  }

  async onSurfaceCreatedAsync({ format = 1, width, height, options = {} } = {}) {
    if (!Number.isSafeInteger(width) || width <= 0
        || !Number.isSafeInteger(height) || height <= 0) {
      throw new RangeError("Surface dimensions must be positive integers");
    }
    if (this.surface != null) {
      throw new Error("A GameActivity Surface must be destroyed before another is created");
    }
    const window = this.windowRuntime ?? this.host.androidNativeWindowRuntime;
    if (!window || window.destroyed) throw new Error("A live ANativeWindow is required");
    const status = window.resize(width, height, format);
    if (status !== 0) throw new Error("ANativeWindow rejected the new surface dimensions");
    const surface = this.createNativeSurface();
    this.surface = surface;
    this.surfaceFormat = format;
    this.surfaceWidth = width;
    this.surfaceHeight = height;
    let created = false;
    try {
      await this.callLifecycleAsync("onSurfaceCreatedNative", [surface], options);
      created = true;
      await this.callLifecycleAsync("onSurfaceChangedNative",
        [surface, BigInt(format), BigInt(width), BigInt(height)], options);
      return { surface, window: window.pointer, width, height, format };
    } catch (error) {
      if (created) {
        try { await this.callLifecycleAsync("onSurfaceDestroyedNative", [], options); } catch {}
      }
      this.destroyNativeSurface(surface);
      if (this.surface === surface) this.surface = null;
      throw error;
    }
  }

  async onSurfaceChangedAsync({ format = this.surfaceFormat ?? 1,
    width, height, options = {} } = {}) {
    if (this.surface == null) throw new Error("Surface must be created before it can change");
    if (!Number.isSafeInteger(width) || width <= 0
        || !Number.isSafeInteger(height) || height <= 0) {
      throw new RangeError("Surface dimensions must be positive integers");
    }
    const window = this.windowRuntime ?? this.host.androidNativeWindowRuntime;
    if (!window || window.destroyed) throw new Error("A live ANativeWindow is required");
    const status = window.resize(width, height, format);
    if (status !== 0) throw new Error("ANativeWindow rejected the new surface dimensions");
    this.surfaceFormat = format;
    this.surfaceWidth = width;
    this.surfaceHeight = height;
    return this.callLifecycleAsync("onSurfaceChangedNative",
      [this.surface, BigInt(format), BigInt(width), BigInt(height)], options);
  }

  onStartAsync(options) { return this.callLifecycleAsync("onStartNative", [], options); }
  onResumeAsync(options) { return this.callLifecycleAsync("onResumeNative", [], options); }
  onPauseAsync(options) { return this.callLifecycleAsync("onPauseNative", [], options); }
  onStopAsync(options) { return this.callLifecycleAsync("onStopNative", [], options); }
  onWindowFocusChangedAsync(focused, options) {
    return this.callLifecycleAsync("onWindowFocusChangedNative", [focused ? 1n : 0n], options);
  }
  onSurfaceRedrawNeededAsync(options) {
    if (this.surface == null) throw new Error("Surface must be created before redraw");
    return this.callLifecycleAsync("onSurfaceRedrawNeededNative", [this.surface], options);
  }
  async onSurfaceDestroyedAsync(options) {
    if (this.surface == null) return false;
    const surface = this.surface;
    try {
      return await this.callLifecycleAsync("onSurfaceDestroyedNative", [], options);
    } finally {
      // Native teardown can fail after the browser Surface has already become
      // unusable. Never retain a stale Java Surface -> ANativeWindow mapping.
      this.destroyNativeSurface(surface);
      if (this.surface === surface) this.surface = null;
    }
  }

  async launchAsync({ width, height, format = 1, focused = true, options = {} } = {}) {
    if (this.state === "ready") await this.initializeNativeCodeAsync();
    if (this.state !== "initialized") {
      throw new Error("GameActivity must initialize before launch");
    }
    if (this.launched) throw new Error("GameActivity launch can only run once");
    this.launched = true;
    const lifecycle = [];
    try {
      console.error("[GA_LAUNCH_START]");
      await this.onStartAsync(options);
      lifecycle.push("start");
      console.error("[GA_LAUNCH_RESUME]");
      await this.onResumeAsync(options);
      lifecycle.push("resume");
      console.error("[GA_LAUNCH_SURFACE]");
      const surface = await this.onSurfaceCreatedAsync({ width, height, format, options });
      lifecycle.push("surface-created", "surface-changed");
      console.error("[GA_LAUNCH_FOCUS]");
      await this.onWindowFocusChangedAsync(focused, options);
      lifecycle.push("focus");
      console.error("[GA_LAUNCH_DONE]");
      return { status: "launched", nativeCodeHandle: this.nativeCodeHandle, surface, lifecycle };
    } catch (error) {
      // A failed focus/lifecycle callback must not leave the browser Surface
      // attached after launch has irreversibly failed.
      if (this.surface != null) {
        try { await this.onSurfaceDestroyedAsync(options); } catch {}
      }
      this.state = "failed";
      throw error;
    }
  }

  callGameActivityNative(methodName, signature, args = [], options = {}) {
    if (this.state !== "initialized") {
      throw new Error("GameActivity must initialize before GameActivity native callbacks");
    }
    return this.host.callRegisteredNative(
      "com/google/androidgamesdk/GameActivity", methodName, signature,
      this.activity, args, options
    );
  }

  callLifecycle(methodName, args = [], options = {}) {
    const signatures = {
      onStartNative: "(J)V",
      onResumeNative: "(J)V",
      onPauseNative: "(J)V",
      onStopNative: "(J)V",
      onWindowFocusChangedNative: "(JZ)V",
      onSurfaceCreatedNative: "(JLandroid/view/Surface;)V",
      onSurfaceChangedNative: "(JLandroid/view/Surface;III)V",
      onSurfaceRedrawNeededNative: "(JLandroid/view/Surface;)V",
      onSurfaceDestroyedNative: "(J)V"
    };
    const signature = signatures[methodName];
    if (!signature) throw new RangeError("Unsupported GameActivity lifecycle callback: " + methodName);
    return this.callGameActivityNative(methodName, signature,
      [this.nativeCodeHandle, ...args], options);
  }

  onStart(options) { return this.callLifecycle("onStartNative", [], options); }
  onResume(options) { return this.callLifecycle("onResumeNative", [], options); }
  onPause(options) { return this.callLifecycle("onPauseNative", [], options); }
  onStop(options) { return this.callLifecycle("onStopNative", [], options); }
  onWindowFocusChanged(focused, options) {
    return this.callLifecycle("onWindowFocusChangedNative", [focused ? 1n : 0n], options);
  }

  onSurfaceCreated({ format = 1, width, height, options = {} } = {}) {
    if (!Number.isSafeInteger(width) || width <= 0
        || !Number.isSafeInteger(height) || height <= 0) {
      throw new RangeError("Surface dimensions must be positive integers");
    }
    if (this.surface != null) {
      throw new Error("A GameActivity Surface must be destroyed before another is created");
    }
    const window = this.windowRuntime ?? this.host.androidNativeWindowRuntime;
    if (!window || window.destroyed) throw new Error("A live ANativeWindow is required");
    const status = window.resize(width, height, format);
    if (status !== 0) throw new Error("ANativeWindow rejected the new surface dimensions");
    const surface = this.createNativeSurface();
    this.surface = surface;
    this.surfaceFormat = format;
    this.surfaceWidth = width;
    this.surfaceHeight = height;
    let created = false;
    try {
      this.callLifecycle("onSurfaceCreatedNative", [surface], options);
      created = true;
      this.callLifecycle("onSurfaceChangedNative",
        [surface, BigInt(format), BigInt(width), BigInt(height)], options);
      return { surface, window: window.pointer, width, height, format };
    } catch (error) {
      if (created) {
        try { this.callLifecycle("onSurfaceDestroyedNative", [], options); } catch {}
      }
      this.destroyNativeSurface(surface);
      if (this.surface === surface) this.surface = null;
      throw error;
    }
  }

  onSurfaceChanged({ format = this.surfaceFormat ?? 1,
    width, height, options = {} } = {}) {
    if (this.surface == null) throw new Error("Surface must be created before it can change");
    if (!Number.isSafeInteger(width) || width <= 0
        || !Number.isSafeInteger(height) || height <= 0) {
      throw new RangeError("Surface dimensions must be positive integers");
    }
    const window = this.windowRuntime ?? this.host.androidNativeWindowRuntime;
    if (!window || window.destroyed) throw new Error("A live ANativeWindow is required");
    const status = window.resize(width, height, format);
    if (status !== 0) throw new Error("ANativeWindow rejected the new surface dimensions");
    this.surfaceFormat = format;
    this.surfaceWidth = width;
    this.surfaceHeight = height;
    return this.callLifecycle("onSurfaceChangedNative",
      [this.surface, BigInt(format), BigInt(width), BigInt(height)], options);
  }

  onSurfaceRedrawNeeded(options) {
    if (this.surface == null) throw new Error("Surface must be created before redraw");
    return this.callLifecycle("onSurfaceRedrawNeededNative", [this.surface], options);
  }

  onSurfaceDestroyed(options) {
    if (this.surface == null) return false;
    const surface = this.surface;
    try {
      return this.callLifecycle("onSurfaceDestroyedNative", [], options);
    } finally {
      // Keep synchronous and asynchronous lifecycle teardown consistent.
      this.destroyNativeSurface(surface);
      if (this.surface === surface) this.surface = null;
    }
  }

  /**
   * Run the Android startup lifecycle after the APK's native libraries and
   * JNI_OnLoad have been initialized. GameActivity_onCreate itself is invoked
   * by initializeNativeCode, as it is in the Android GameActivity SDK.
   */
  launch({ width, height, format = 1, focused = true, options = {} } = {}) {
    if (this.state === "ready") this.initializeNativeCode();
    if (this.state !== "initialized") {
      throw new Error("GameActivity must initialize before launch");
    }
    if (this.launched) throw new Error("GameActivity launch can only run once");
    this.launched = true;
    const lifecycle = [];
    try {
      this.onStart(options);
      lifecycle.push("start");
      this.onResume(options);
      lifecycle.push("resume");
      const surface = this.onSurfaceCreated({ width, height, format, options });
      lifecycle.push("surface-created", "surface-changed");
      this.onWindowFocusChanged(focused, options);
      lifecycle.push("focus");
      return { status: "launched", nativeCodeHandle: this.nativeCodeHandle,
        surface, lifecycle };
    } catch (error) {
      // Mirror launchAsync: release any surface created before a later
      // lifecycle callback failed, while preserving the original exception.
      if (this.surface != null) {
        try { this.onSurfaceDestroyed(options); } catch {}
      }
      this.state = "failed";
      throw error;
    }
  }

  callMainActivityNative(methodName, signature, args = [], options = {}) {
    if (this.state !== "initialized") {
      throw new Error("GameActivity must initialize before MainActivity native callbacks");
    }
    return this.host.callRegisteredNative(
      MAIN_ACTIVITY_CLASS, methodName, signature, this.activity, args, options
    );
  }
}

export function createAndroidGameActivityRuntime(host, options = {}) {
  return new AndroidGameActivityRuntime(host, options);
}
