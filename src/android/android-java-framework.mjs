/**
 * Java-side Android platform bridges for native libraries that call back through JNI.
 *
 * This is intentionally a browser-host compatibility layer, not an Android
 * framework implementation. Methods only expose behavior the browser can
 * represent without fabricating Activity, Window, or service objects.
 */

const DEFAULT_PROPERTIES = new Map([
  ["ro.build.version.sdk", "35"],
  ["ro.build.version.release", "15"],
  ["ro.product.cpu.abi", "arm64-v8a"],
  ["ro.product.cpu.abilist", "arm64-v8a"],
  ["ro.hardware", "eaglerrock"],
  ["ro.opengles.version", "196608"],
  ["ro.debuggable", "0"],
  ["ro.secure", "1"],
  ["ro.build.type", "user"]
]);

function propertyMap(host, overrides) {
  const values = new Map(DEFAULT_PROPERTIES);
  const source = host.androidSystemPropertyRuntime?.properties;
  if (source instanceof Map) {
    for (const [key, value] of source) values.set(key, String(value));
  }
  const entries = overrides instanceof Map ? overrides.entries()
    : Object.entries(overrides ?? {});
  for (const [key, value] of entries) {
    if (typeof key === "string" && typeof value === "string") values.set(key, value);
  }
  return values;
}

function parseInteger(value, fallback, radix = 10) {
  const parsed = Number.parseInt(String(value), radix);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseLong(value, fallback) {
  try {
    const text = String(value);
    if (!/^[+-]?\d+$/.test(text)) return BigInt(fallback);
    return BigInt(text);
  } catch {
    return BigInt(fallback);
  }
}
function parseBoolean(value, fallback) {
  if (value == null || value === "") return fallback;
  switch (String(value).toLowerCase()) {
    case "1": case "true": case "y": case "yes": case "on": return true;
    case "0": case "false": case "n": case "no": case "off": return false;
    default: return fallback;
  }
}

function monotonicNanos() {
  const now = globalThis.performance?.now?.() ?? Date.now();
  return BigInt(Math.max(0, Math.floor(now * 1_000_000)));
}

function register(host, className, name, signature, handler, isStatic = true) {
  host.registerJavaMethod(className, name, signature, handler, { isStatic });
}

function joinPath(base, child = "") {
  const value = String(child ?? "").replaceAll("\\", "/");
  if (value.includes("\0")) throw new TypeError("Android app path contains a NUL byte");
  const segments = value.split("/").filter(segment => segment && segment !== ".");
  if (segments.some(segment => segment === "..")) {
    throw new RangeError("Android app path escapes its virtual directory");
  }
  return segments.length ? base.replace(/\/+$/, "") + "/" + segments.join("/") : base;
}/**
 * Registers Android SystemProperties, SystemClock, Process and Log methods.
 * Logs are retained in host.androidJavaLogMessages and optionally forwarded.
 */
export function registerAndroidJavaFramework(host, {
  apiLevel = host?.androidSystemPropertyRuntime?.deviceApiLevel ?? 35,
  properties = null,
  onLog = null,
  maxLogMessages = 2048,
  packageName = "com.mojang.minecraftpe",
  activity = 0n,
  assetManager = 0n,
  internalDataPath = "/data/user/0/com.mojang.minecraftpe/files",
  externalDataPath = "/storage/emulated/0/Android/data/com.mojang.minecraftpe/files",
  obbPath = "/storage/emulated/0/Android/obb/com.mojang.minecraftpe",
  filesystem = host?.androidAppFilesystem ?? null,
  buildInfo = {},
  screenWidth = 960,
  screenHeight = 540
} = {}) {
  if (!host || typeof host.registerJavaMethod !== "function") {
    throw new TypeError("An initialized JNI runtime with registerJavaMethod is required");
  }
  if (!Number.isInteger(apiLevel) || apiLevel < 1
      || !Number.isInteger(maxLogMessages) || maxLogMessages < 1) {
    throw new RangeError("Invalid Android Java framework configuration");
  }
  if (onLog != null && typeof onLog !== "function") {
    throw new TypeError("onLog must be a function");
  }

  if (typeof packageName !== "string" || !packageName || packageName.includes("\0")) {
    throw new TypeError("packageName must be a non-empty package identifier");
  }
  const paths = {
    files: String(internalDataPath),
    external: String(externalDataPath),
    obb: String(obbPath)
  };
  const filePaths = new Map();
  const fileKinds = new Map();
  const fileObject = (path, kind = "directory") => {
    const handle = host.jniRuntime.createJavaObject("java/io/File");
    filePaths.set(handle, path);
    fileKinds.set(handle, kind);
    return handle;
  };
  const filePath = handle => filePaths.get(BigInt(handle)) ?? null;
  const values = propertyMap(host, properties);
  let applicationInfoHandle = 0n;
  let packageManagerHandle = 0n;
  const seedObjectField = (object, owner, name, signature, value) =>
    host.jniRuntime.setJavaField?.(object, owner, name, signature, value);
  const applicationInfo = () => {
    if (applicationInfoHandle !== 0n) return applicationInfoHandle;
    const owner = "android/content/pm/ApplicationInfo";
    const object = host.jniRuntime.createJavaObject(owner);
    const dataDirectory = paths.files.endsWith("/files") ? paths.files.slice(0, -6) : paths.files;
    const fields = [
      ["packageName", "Ljava/lang/String;", host.jniRuntime.createJavaString(packageName)],
      ["dataDir", "Ljava/lang/String;", host.jniRuntime.createJavaString(dataDirectory)],
      ["credentialProtectedDataDir", "Ljava/lang/String;", host.jniRuntime.createJavaString(dataDirectory)],
      ["deviceProtectedDataDir", "Ljava/lang/String;", host.jniRuntime.createJavaString(dataDirectory)],
      ["nativeLibraryDir", "Ljava/lang/String;", host.jniRuntime.createJavaString("")],
      ["sourceDir", "Ljava/lang/String;", host.jniRuntime.createJavaString("")],
      ["publicSourceDir", "Ljava/lang/String;", host.jniRuntime.createJavaString("")],
      ["processName", "Ljava/lang/String;", host.jniRuntime.createJavaString(packageName)],
      ["targetSdkVersion", "I", apiLevel],
      ["minSdkVersion", "I", 23],
      ["uid", "I", 1000],
      ["flags", "I", 0],
      ["enabled", "Z", true]
    ];
    for (const [name, signature, value] of fields) seedObjectField(object, owner, name, signature, value);
    applicationInfoHandle = BigInt(object);
    return applicationInfoHandle;
  };
  const javaArgumentString = value => {
    const resolved = host.jniRuntime.getJavaString?.(value);
    return typeof resolved === "string" ? resolved : String(value ?? "");
  };
  const packageManager = () => {
    if (packageManagerHandle === 0n) {
      packageManagerHandle = BigInt(host.jniRuntime.createJavaObject("android/content/pm/PackageManager"));
    }
    return packageManagerHandle;
  };
  const packageInfo = () => {
    const owner = "android/content/pm/PackageInfo";
    const object = host.jniRuntime.createJavaObject(owner);
    seedObjectField(object, owner, "packageName", "Ljava/lang/String;", host.jniRuntime.createJavaString(packageName));
    seedObjectField(object, owner, "versionName", "Ljava/lang/String;", host.jniRuntime.createJavaString(""));
    seedObjectField(object, owner, "versionCode", "I", 0);
    seedObjectField(object, owner, "longVersionCode", "J", 0n);
    seedObjectField(object, owner, "applicationInfo", "Landroid/content/pm/ApplicationInfo;", applicationInfo());
    seedObjectField(object, owner, "firstInstallTime", "J", 0n);
    seedObjectField(object, owner, "lastUpdateTime", "J", 0n);
    return object;
  };
  const explicitProperties = properties instanceof Map
    ? properties : new Map(Object.entries(properties ?? {}));
  if (!explicitProperties.has("ro.build.version.sdk")) {
    values.set("ro.build.version.sdk", String(apiLevel));
  }
  if (buildInfo == null || typeof buildInfo !== "object" || Array.isArray(buildInfo)) {
    throw new TypeError("buildInfo must be an object");
  }
  const seedStaticField = (className, name, signature, value) => {
    if (typeof host.jniRuntime?.setJavaStaticField !== "function") return;
    host.jniRuntime.setJavaStaticField(className, name, signature, value);
  };
  const seedStringField = (className, name, value) =>
    seedStaticField(className, name, "Ljava/lang/String;", host.jniRuntime.createJavaString(value));
  const versionClass = "android/os/Build$VERSION";
  seedStaticField(versionClass, "SDK_INT", "I", apiLevel);
  seedStaticField(versionClass, "PREVIEW_SDK_INT", "I", 0);
  seedStringField(versionClass, "SDK", String(apiLevel));
  seedStringField(versionClass, "RELEASE", buildInfo.release ?? values.get("ro.build.version.release") ?? "15");
  seedStringField(versionClass, "CODENAME", buildInfo.codename ?? "REL");
  seedStringField(versionClass, "INCREMENTAL", buildInfo.incremental ?? "EaglerRock");
  seedStringField(versionClass, "BASE_OS", buildInfo.baseOs ?? "");
  const device = {
    BRAND: "EaglerRock", DEVICE: "eaglerrock", MODEL: "EaglerRock Browser",
    MANUFACTURER: "EaglerRock", PRODUCT: "eaglerrock", HARDWARE: "eaglerrock",
    FINGERPRINT: "eaglerrock/eaglerrock/browser:15/ER1/1:user/release-keys",
    TYPE: "user", TAGS: "release-keys", ID: "ER1", HOST: "eaglerrock",
    USER: "eaglerrock", BOARD: "eaglerrock", BOOTLOADER: "unknown",
    DISPLAY: "EaglerRock"
  };
  for (const [name, fallback] of Object.entries(device)) {
    seedStringField("android/os/Build", name, buildInfo[name] ?? fallback);
  }
  const logs = host.androidJavaLogMessages ??= [];
  const readProperty = (key, fallback = "") => values.get(String(key)) ?? fallback;
  const log = (priority, tag, message, throwable = 0n) => {
    const entry = {
      priority: Number(priority) | 0,
      tag: String(tag ?? "EaglerRock"),
      message: String(message ?? ""),
      throwable: BigInt(throwable ?? 0n),
      timestampNanos: monotonicNanos()
    };
    logs.push(entry);
    if (logs.length > maxLogMessages) logs.splice(0, logs.length - maxLogMessages);
    try { onLog?.(entry); } catch (error) {
      host.androidJavaLogCallbackError = error;
    }
    return entry.message.length;
  };

  const systemProperties = "android/os/SystemProperties";
  register(host, systemProperties, "get", "(Ljava/lang/String;)Ljava/lang/String;",
    ({ args }) => host.jniRuntime.createJavaString(readProperty(args[0])));
  register(host, systemProperties, "get",
    "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
    ({ args }) => host.jniRuntime.createJavaString(readProperty(args[0], args[1])));
  register(host, systemProperties, "getInt", "(Ljava/lang/String;I)I",
    ({ args }) => parseInteger(readProperty(args[0]), Number(args[1]) | 0));
  register(host, systemProperties, "getLong", "(Ljava/lang/String;J)J",
    ({ args }) => parseLong(readProperty(args[0]), args[1]));
  register(host, systemProperties, "getBoolean", "(Ljava/lang/String;Z)Z",
    ({ args }) => parseBoolean(readProperty(args[0]), Boolean(args[1])));
  register(host, systemProperties, "set", "(Ljava/lang/String;Ljava/lang/String;)V",
    ({ args }) => {
      const key = String(args[0]);
      if (!key || key.startsWith("ro.")) return;
      const value = String(args[1]);
      values.set(key, value);
      host.androidSystemPropertyRuntime?.setProperty?.(key, value);
    });

  const clock = "android/os/SystemClock";
  register(host, clock, "elapsedRealtime", "()J", () => monotonicNanos() / 1_000_000n);
  register(host, clock, "uptimeMillis", "()J", () => monotonicNanos() / 1_000_000n);
  register(host, clock, "elapsedRealtimeNanos", "()J", monotonicNanos);
  register(host, clock, "uptimeNanos", "()J", monotonicNanos);
  register(host, clock, "currentThreadTimeMillis", "()J", () => 0n);
  register(host, clock, "currentThreadTimeMicro", "()J", () => 0n);

  const process = "android/os/Process";
  register(host, process, "myPid", "()I", () => 1);
  register(host, process, "myTid", "()I",
    () => Number(host._activeThreadContext?.threadId ?? 1) | 0);
  register(host, process, "myUid", "()I", () => 1000);
  register(host, process, "myGid", "()I", () => 1000);
  register(host, process, "getThreadPriority", "(I)I", () => 0);
  register(host, process, "setThreadPriority", "(I)V", () => {});
  register(host, process, "setThreadPriority", "(II)V", () => {});
  register(host, process, "isApplicationUid", "(I)Z", ({ args }) => Number(args[0]) >= 10000);

  const androidLog = "android/util/Log";
  register(host, androidLog, "println", "(ILjava/lang/String;Ljava/lang/String;)I",
    ({ args }) => log(args[0], args[1], args[2]));
  register(host, androidLog, "isLoggable", "(Ljava/lang/String;I)Z", () => true);
  register(host, androidLog, "getStackTraceString", "(Ljava/lang/Throwable;)Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(""));
  for (const [name, priority] of [
    ["v", 2], ["d", 3], ["i", 4], ["w", 5], ["e", 6], ["wtf", 7]
  ]) {
    register(host, androidLog, name, "(Ljava/lang/String;Ljava/lang/String;)I",
      ({ args }) => log(priority, args[0], args[1]));
    register(host, androidLog, name,
      "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/Throwable;)I",
      ({ args }) => log(priority, args[0], args[1], args[2]));
  }


  // JNI GetMethodID records the class passed by native code; this runtime does
  // not synthesize Java inheritance. Register the same inherited Context
  // surface against the concrete classes the GameActivity bootstrap exposes.
  const contextClasses = [
    "android/content/Context",
    "android/app/Activity",
    "com/google/androidgamesdk/GameActivity",
    "com/mojang/minecraftpe/MainActivity"
  ];
  let applicationClassLoader;
  for (const context of contextClasses) {
    register(host, context, "getClassLoader", "()Ljava/lang/ClassLoader;",
      () => applicationClassLoader ??= host.jniRuntime.createJavaObject("java/lang/ClassLoader"), false);
    register(host, context, "getPackageName", "()Ljava/lang/String;",
      () => host.jniRuntime.createJavaString(packageName), false);
    register(host, context, "getPackageManager", "()Landroid/content/pm/PackageManager;",
      () => packageManager(), false);
    register(host, context, "getApplicationInfo", "()Landroid/content/pm/ApplicationInfo;",
      () => applicationInfo(), false);
    register(host, context, "checkSelfPermission", "(Ljava/lang/String;)I",
      ({ args }) => javaArgumentString(args[0]) === "android.permission.INTERNET" ? 0 : -1, false);
    register(host, context, "checkPermission", "(Ljava/lang/String;II)I",
      ({ args }) => String(args[0]) === "android.permission.INTERNET" ? 0 : -1, false);
    register(host, context, "getApplicationContext", "()Landroid/content/Context;",
      () => BigInt(activity), false);
    register(host, context, "getAssets", "()Landroid/content/res/AssetManager;",
      () => BigInt(assetManager), false);
    register(host, context, "getFilesDir", "()Ljava/io/File;",
      () => fileObject(paths.files), false);
    register(host, context, "getDataDir", "()Ljava/io/File;",
      () => fileObject(paths.files.replace(/\/files$/, "")), false);
    register(host, context, "getExternalCacheDir", "()Ljava/io/File;",
      () => fileObject(joinPath(paths.external, "cache")), false);
    register(host, context, "getDir", "(Ljava/lang/String;I)Ljava/io/File;",
      ({ args }) => fileObject(joinPath(paths.files, "app_" + String(args[0]))), false);
    register(host, context, "getExternalFilesDir", "(Ljava/lang/String;)Ljava/io/File;",
      ({ args }) => fileObject(joinPath(paths.external, args[0] == null ? "" : args[0])), false);
    register(host, context, "getObbDir", "()Ljava/io/File;",
      () => fileObject(paths.obb), false);
    register(host, context, "getCacheDir", "()Ljava/io/File;",
      () => fileObject(joinPath(paths.files, "cache")), false);
    register(host, context, "getCodeCacheDir", "()Ljava/io/File;",
      () => fileObject(joinPath(paths.files, "code_cache")), false);
    register(host, context, "getNoBackupFilesDir", "()Ljava/io/File;",
      () => fileObject(joinPath(paths.files, "no_backup")), false);
  }

  const deviceId = buildInfo.deviceId ?? "0000000000000000-0000000000000000";
  const cores = Number(host.hardwareConcurrency) > 0
    ? Math.min(Number(host.hardwareConcurrency), 16) : 4;
  const javaEnvironmentDirectory = handle => {
    const value = host.jniRuntime.getJavaString?.(handle);
    if (value == null || value.includes("\0")) return "";
    return value.replaceAll("\\", "/").replace(/^\/+/, "");
  };
  const packageManagerClass = "android/content/pm/PackageManager";
  register(host, packageManagerClass, "getApplicationInfo", "(Ljava/lang/String;I)Landroid/content/pm/ApplicationInfo;",
    ({ args }) => javaArgumentString(args[0]) === packageName ? applicationInfo() : 0n, false);
  register(host, packageManagerClass, "getPackageInfo", "(Ljava/lang/String;I)Landroid/content/pm/PackageInfo;",
    ({ args }) => javaArgumentString(args[0]) === packageName ? packageInfo() : 0n, false);
  register(host, packageManagerClass, "getApplicationLabel", "(Landroid/content/pm/ApplicationInfo;)Ljava/lang/CharSequence;",
    () => host.jniRuntime.createJavaString(packageName), false);
  register(host, packageManagerClass, "hasSystemFeature", "(Ljava/lang/String;)Z", () => false, false);
  register(host, packageManagerClass, "checkPermission", "(Ljava/lang/String;Ljava/lang/String;)I",
    ({ args }) => javaArgumentString(args[0]) === "android.permission.INTERNET" && javaArgumentString(args[1]) === packageName ? 0 : -1, false);

  const environment = "android/os/Environment";
  seedStringField(environment, "MEDIA_UNKNOWN", "unknown");
  seedStringField(environment, "MEDIA_REMOVED", "removed");
  seedStringField(environment, "MEDIA_UNMOUNTED", "unmounted");
  seedStringField(environment, "MEDIA_CHECKING", "checking");
  seedStringField(environment, "MEDIA_NOFS", "nofs");
  seedStringField(environment, "MEDIA_MOUNTED", "mounted");
  seedStringField(environment, "MEDIA_MOUNTED_READ_ONLY", "mounted_ro");
  seedStringField(environment, "MEDIA_SHARED", "shared");
  seedStringField(environment, "MEDIA_BAD_REMOVAL", "bad_removal");
  seedStringField(environment, "MEDIA_UNMOUNTABLE", "unmountable");
  register(host, environment, "getExternalStorageDirectory", "()Ljava/io/File;",
    () => fileObject("/storage/emulated/0"));
  register(host, environment, "getExternalStorageState", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("mounted"));
  register(host, environment, "getExternalStorageState", "(Ljava/io/File;)Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("mounted"));
  register(host, environment, "getExternalStoragePublicDirectory", "(Ljava/lang/String;)Ljava/io/File;",
    ({ args }) => fileObject(joinPath("/storage/emulated/0", javaEnvironmentDirectory(args[0]))));
  register(host, environment, "getDataDirectory", "()Ljava/io/File;", () => fileObject("/data"));
  register(host, environment, "getRootDirectory", "()Ljava/io/File;", () => fileObject("/system"));
  register(host, environment, "getDownloadCacheDirectory", "()Ljava/io/File;", () => fileObject("/cache"));
  register(host, environment, "getStorageDirectory", "()Ljava/io/File;", () => fileObject("/storage"));
  register(host, environment, "isExternalStorageEmulated", "()Z", () => true);
  register(host, environment, "isExternalStorageEmulated", "(Ljava/io/File;)Z", () => true);
  register(host, environment, "isExternalStorageRemovable", "()Z", () => false);
  register(host, environment, "isExternalStorageRemovable", "(Ljava/io/File;)Z", () => false);
  register(host, environment, "isExternalStorageLegacy", "()Z", () => true);
  const file = "java/io/File";
  const javaString = handle => {
    const value = host.jniRuntime.getJavaString?.(handle);
    if (value == null) throw new TypeError("java.io.File path must not be null");
    if (typeof value !== "string" || value.includes("\0")) {
      throw new TypeError("java.io.File path must be a valid Java string");
    }
    return value.replaceAll("\\", "/");
  };
  const normalizeFilePath = value => {
    const parts = [];
    for (const part of value.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") parts.pop();
      else parts.push(part);
    }
    return "/" + parts.join("/");
  };
  const setFilePath = (receiver, value) => {
    const path = normalizeFilePath(value);
    filePaths.set(BigInt(receiver), path);
    fileKinds.delete(BigInt(receiver));
    return path;
  };
  register(host, file, "<init>", "(Ljava/lang/String;)V", ({ receiver, args }) => {
    setFilePath(receiver, javaString(args[0]));
  }, false);
  register(host, file, "<init>", "(Ljava/lang/String;Ljava/lang/String;)V", ({ receiver, args }) => {
    const parent = args[0] == null || BigInt(args[0]) === 0n ? null : javaString(args[0]);
    const child = javaString(args[1]);
    setFilePath(receiver, child.startsWith("/") || parent == null
      ? child : parent.replace(/\/+$/, "") + "/" + child);
  }, false);
  register(host, file, "<init>", "(Ljava/io/File;Ljava/lang/String;)V", ({ receiver, args }) => {
    const parent = args[0] == null || BigInt(args[0]) === 0n ? null : filePath(args[0]);
    const child = javaString(args[1]);
    setFilePath(receiver, child.startsWith("/") || parent == null
      ? child : parent.replace(/\/+$/, "") + "/" + child);
  }, false);
  register(host, file, "getPath", "()Ljava/lang/String;",
    ({ receiver }) => host.jniRuntime.createJavaString(filePath(receiver) ?? ""), false);
  register(host, file, "getAbsolutePath", "()Ljava/lang/String;",
    ({ receiver }) => host.jniRuntime.createJavaString(filePath(receiver) ?? ""), false);
  register(host, file, "getCanonicalPath", "()Ljava/lang/String;",
    ({ receiver }) => host.jniRuntime.createJavaString(filePath(receiver) ?? ""), false);
  const parentOf = path => {
    if (!path || path === "/") return null;
    const index = path.lastIndexOf("/");
    return index <= 0 ? "/" : path.slice(0, index);
  };
  register(host, file, "getParent", "()Ljava/lang/String;", ({ receiver }) => {
    const parent = parentOf(filePath(receiver));
    return parent == null ? 0n : host.jniRuntime.createJavaString(parent);
  }, false);
  register(host, file, "getParentFile", "()Ljava/io/File;", ({ receiver }) => {
    const parent = parentOf(filePath(receiver));
    return parent == null ? 0n : fileObject(parent);
  }, false);
  register(host, file, "getAbsoluteFile", "()Ljava/io/File;", ({ receiver }) =>
    fileObject(filePath(receiver) ?? "/"), false);
  register(host, file, "getCanonicalFile", "()Ljava/io/File;", ({ receiver }) =>
    fileObject(filePath(receiver) ?? "/"), false);
  register(host, file, "toString", "()Ljava/lang/String;", ({ receiver }) =>
    host.jniRuntime.createJavaString(filePath(receiver) ?? ""), false);
  register(host, file, "isHidden", "()Z", ({ receiver }) => {
    const name = (filePath(receiver) ?? "").split("/").filter(Boolean).at(-1) ?? "";
    return name.startsWith(".");
  }, false);
  register(host, file, "getName", "()Ljava/lang/String;", ({ receiver }) => {
    const path = filePath(receiver) ?? "";
    return host.jniRuntime.createJavaString(path.split("/").filter(Boolean).at(-1) ?? "");
  }, false);
  const fileStat = async (receiver, options = {}) => {
    const path = filePath(receiver);
    return path == null ? null : filesystem?.stat ? await filesystem.stat(path, options) : null;
  };
  const fileExists = async receiver => filePath(receiver) != null
    && (filesystem ? await fileStat(receiver) != null
      : fileKinds.has(BigInt(receiver)));
  register(host, file, "exists", "()Z", async ({ receiver }) => fileExists(receiver), false);
  register(host, file, "isDirectory", "()Z", async ({ receiver }) => {
    const stat = await fileStat(receiver);
    return filesystem ? stat?.kind === "directory"
      : fileKinds.get(BigInt(receiver)) === "directory";
  }, false);
  register(host, file, "isFile", "()Z", async ({ receiver }) => {
    const stat = await fileStat(receiver);
    return filesystem ? stat?.kind === "file"
      : fileKinds.get(BigInt(receiver)) === "file";
  }, false);
  register(host, file, "canRead", "()Z", async ({ receiver }) => fileExists(receiver), false);
  register(host, file, "canWrite", "()Z", async ({ receiver }) =>
    filesystem != null && (await fileStat(receiver))?.writable === true, false);
  register(host, file, "isAbsolute", "()Z", ({ receiver }) =>
    (filePath(receiver) ?? "").startsWith("/"), false);
  register(host, file, "lastModified", "()J", async ({ receiver }) =>
    BigInt(Math.max(0, Math.trunc((await fileStat(receiver))?.modifiedAt ?? 0))), false);
  register(host, file, "length", "()J", async ({ receiver }) =>
    BigInt((await fileStat(receiver, { includeSize: true }))?.size ?? 0), false);
  register(host, file, "createNewFile", "()Z", async ({ receiver }) => {
    const path = filePath(receiver);
    if (!path || !filesystem) return false;
    try {
      if (typeof filesystem.createFile === "function") return await filesystem.createFile(path);
      if (await filesystem.stat?.(path)) return false;
      await filesystem.writeFile(path, new Uint8Array());
      return true;
    } catch { return false; }
  }, false);
  register(host, file, "mkdir", "()Z", async ({ receiver }) => {
    const path = filePath(receiver);
    if (!path || !filesystem?.mkdir) return false;
    try { return await filesystem.mkdir(path); } catch { return false; }
  }, false);
  register(host, file, "mkdirs", "()Z", async ({ receiver }) => {
    const path = filePath(receiver);
    if (!path || !filesystem?.mkdir) return false;
    try { return await filesystem.mkdir(path, { recursive: true }); } catch { return false; }
  }, false);
  register(host, file, "delete", "()Z", async ({ receiver }) => {
    const path = filePath(receiver);
    if (!path || !filesystem?.unlink) return false;
    try {
      const deleted = await filesystem.unlink(path);
      if (deleted) fileKinds.delete(BigInt(receiver));
      return deleted;
    } catch { return false; }
  }, false);
  register(host, file, "renameTo", "(Ljava/io/File;)Z", async ({ receiver, args }) => {
    const source = filePath(receiver);
    const destination = args[0] == null || BigInt(args[0]) === 0n ? null : filePath(args[0]);
    if (!source || !destination || !filesystem?.rename) return false;
    try {
      await filesystem.rename(source, destination);
      fileKinds.delete(BigInt(receiver));
      const stat = await filesystem.stat?.(destination);
      if (stat) fileKinds.set(BigInt(args[0]), stat.kind);
      return true;
    } catch { return false; }
  }, false);


  // androidx LocaleList / Locale. Minecraft PE reads the device language
  // through Configuration.getLocales(), so the list must be a real object
  // with a working size()/get() rather than a thrown exception.
  const localesList = "android/os/LocaleList";
  const locale = "java/util/Locale";
  const languageTag = buildInfo.locale ?? "en-US";
  let localeHandle = 0n;
  const localeObject = () => {
    if (localeHandle === 0n) {
      localeHandle = BigInt(host.jniRuntime.createJavaObject(locale));
    }
    return localeHandle;
  };
  register(host, locale, "getDefault", "()Ljava/util/Locale;", () => localeObject());
  register(host, locale, "forLanguageTag", "(Ljava/lang/String;)Ljava/util/Locale;",
    () => localeObject());
  register(host, locale, "getLanguage", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag.split("-")[0]), false);
  register(host, locale, "getCountry", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag.split("-")[1] ?? ""), false);
  register(host, locale, "toString", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag.replace("-", "_")), false);
  register(host, locale, "toLanguageTag", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag), false);
  register(host, locale, "getScript", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag.split("-")[1] ?? ""), false);
  register(host, locale, "getVariant", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(""), false);
  register(host, locale, "getISO3Language", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("eng"), false);
  register(host, locale, "getISO3Country", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("USA"), false);
  register(host, locale, "getDisplayLanguage", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("English"), false);
  register(host, locale, "getDisplayCountry", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("United States"), false);

  let localeListHandle = 0n;
  const localeListObject = () => {
    if (localeListHandle === 0n) {
      localeListHandle = BigInt(host.jniRuntime.createJavaObject(localesList));
    }
    return localeListHandle;
  };
  register(host, localesList, "get", "(I)Ljava/util/Locale;",
    () => localeObject(), false);
  register(host, localesList, "size", "()I", () => 1, false);
  register(host, localesList, "isEmpty", "()Z", () => false, false);
  register(host, localesList, "getFirstMatch", "([Ljava/lang/String;)Ljava/util/Locale;",
    () => localeObject(), false);
  register(host, localesList, "toLanguageTags", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag), false);
  register(host, "android/content/res/Configuration", "getLocales",
    "()Landroid/os/LocaleList;", () => localeListObject(), false);

  // com.mojang.minecraftpe.MainActivity and HardwareInformation: the native
  // library caches these on startup (device identity, storage paths, screen
  // metrics, CPU topology). A missing bridge raises
  // UnsupportedOperationException, which aborts the whole game init.
  const mainActivity = "com/mojang/minecraftpe/MainActivity";
  const hardwareInformation = "com/mojang/minecraftpe/HardwareInformation";
  register(host, mainActivity, "getInternalStoragePath", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(paths.files), false);
  register(host, mainActivity, "getExternalStoragePath", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(paths.external), false);
  register(host, mainActivity, "getLegacyExternalStoragePath",
    "(Ljava/lang/String;)Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(paths.external), false);
  register(host, mainActivity, "hasWriteExternalStoragePermission", "()Z", () => true, false);
  register(host, mainActivity, "setCachedDeviceId", "(Ljava/lang/String;)V", () => {}, false);
  register(host, mainActivity, "getLegacyDeviceID", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(deviceId), false);
  register(host, mainActivity, "createUUID", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(deviceId), false);
  register(host, mainActivity, "isTablet", "()Z", () => false, false);
  register(host, mainActivity, "isChromebook", "()Z", () => false, false);
  register(host, mainActivity, "getLocale", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(languageTag.replace("-", "_")), false);
  register(host, mainActivity, "getScreenWidth", "()I", () => screenWidth, false);
  register(host, mainActivity, "getScreenHeight", "()I", () => screenHeight, false);
  register(host, mainActivity, "getDisplayWidth", "()I", () => screenWidth, false);
  register(host, mainActivity, "getDisplayHeight", "()I", () => screenHeight, false);
  register(host, mainActivity, "getDeviceModel", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(device.MODEL), false);
  register(host, mainActivity, "getAndroidVersion", "()I", () => apiLevel, false);
  register(host, mainActivity, "getTotalMemory", "()J", () => 4n * 1024n * 1024n * 1024n, false);
  register(host, mainActivity, "getMemoryLimit", "()J", () => 4n * 1024n * 1024n * 1024n, false);
  register(host, mainActivity, "getHardwareInfo",
    "()Lcom/mojang/minecraftpe/HardwareInformation;", () => 0n, false);
  register(host, mainActivity, "initializeCrashManager",
    "(Ljava/lang/String;Ljava/lang/String;)Lcom/mojang/minecraftpe/CrashManager;",
    () => 0n, false);

  register(host, hardwareInformation, "getCPUType", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("arm64-v8a"));
  register(host, hardwareInformation, "getCPUName", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(device.HARDWARE));
  register(host, hardwareInformation, "getCPUFeatures", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString("fp asimd evtstrm aes pmull sha1 sha2 crc32"));
  register(host, hardwareInformation, "getNumCores", "()I", () => cores);
  register(host, hardwareInformation, "getNumClusters", "()I", () => 1);
  register(host, hardwareInformation, "getPerformanceCoreCount", "()I", () => cores);
  register(host, hardwareInformation, "getDeviceModelName", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(device.MODEL));
  register(host, hardwareInformation, "getSerialNumber", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(""));
  register(host, hardwareInformation, "getBoard", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(device.BOARD));

  // FCM registration token queried during native init. Without Google Play
  // services Android holds an empty token, and leaving the bridge missing
  // leaves a pending UnsupportedOperationException that breaks later JNI
  // object construction (e.g. X509EncodedKeySpec during license verification).
  register(host, "com/mojang/minecraftpe/NotificationListenerService",
    "getDeviceRegistrationToken", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(""));
  register(host, "com/mojang/minecraftpe/NotificationListenerService",
    "getDeviceRegistrationToken", "()Ljava/lang/String;",
    () => host.jniRuntime.createJavaString(""), false);

  const result = {
    properties: values,
    filePaths,
    fileKinds,
    filesystem,
    logs,
    getProperty: readProperty,
    log
  };
  host.androidJavaFrameworkRuntime = result;
  return result;
}
