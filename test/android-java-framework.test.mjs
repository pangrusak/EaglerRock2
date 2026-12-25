import test from "node:test";
import assert from "node:assert/strict";
import { registerAndroidJavaFramework } from "../src/android/android-java-framework.mjs";

test("Java File methods use asynchronous package VFS metadata and lazy file sizes", async () => {
  const methods = new Map();
  let nextObject = 1n;
  const files = new Map([
    ["/assets/terrain.bin", { kind: "file", size: null, modifiedAt: 0, writable: false }]
  ]);
  const host = {
    registerJavaMethod(className, name, signature, handler, options = {}) {
      methods.set([className, name, signature, options.isStatic === true].join("|"), handler);
    },
    jniRuntime: {
      createJavaObject: () => nextObject++,
      createJavaString: value => String(value),
      getJavaString: handle => handle === 1n ? "/assets/terrain.bin"
        : handle === 2n ? "/data/new.db" : null
    },
    androidSystemPropertyRuntime: { deviceApiLevel: 35, properties: new Map() }
  };
  const statCalls = [];
  const filesystem = {
    async stat(path, options = {}) {
      statCalls.push({ path, options });
      const value = files.get(path);
      if (!value) return null;
      if (options.includeSize && value.size == null) value.size = 4096;
      return { ...value };
    },
    async createFile(path) {
      if (files.has(path)) return false;
      files.set(path, { kind: "file", size: 0, modifiedAt: Date.now(), writable: true });
      return true;
    },
    async mkdir(path, options) { files.set(path, { kind: "directory", size: 0, modifiedAt: Date.now(), writable: true }); return true; },
    async unlink(path) { return files.delete(path); },
    async rename(source, destination) { const value = files.get(source); if (!value) throw new Error("missing"); files.delete(source); files.set(destination, value); return true; },
    async writeFile(path, bytes) { files.set(path, { kind: "file", size: bytes.byteLength, modifiedAt: Date.now(), writable: true }); }
  };
  registerAndroidJavaFramework(host, { filesystem });

  const get = (name, signature) => methods.get(["java/io/File", name, signature, false].join("|"));
  const file = 0x100n;
  get("<init>", "(Ljava/lang/String;)V")({ receiver: file, args: [1n] });
  assert.equal(await get("exists", "()Z")({ receiver: file }), true);
  assert.equal(await get("isFile", "()Z")({ receiver: file }), true);
  assert.equal(await get("isDirectory", "()Z")({ receiver: file }), false);
  assert.equal(await get("length", "()J")({ receiver: file }), 4096n);
  assert.equal(statCalls.some(call => call.options.includeSize === true), true);

  const missing = 0x104n;
  get("<init>", "(Ljava/lang/String;)V")({ receiver: missing, args: [2n] });
  assert.equal(await get("exists", "()Z")({ receiver: missing }), false);
  assert.equal(await get("createNewFile", "()Z")({ receiver: missing }), true);
  assert.equal(await get("exists", "()Z")({ receiver: missing }), true);
});


test("Context exposes explicit package metadata and a bounded PackageManager profile",()=>{
  const methods=new Map(), classes=new Map(), fields=new Map();
  let nextObject=1n;
  const host={
    registerJavaMethod(className,name,signature,handler,options={}) {
      methods.set([className,name,signature,options.isStatic===true].join("|"),handler);
    },
    jniRuntime:{
      createJavaObject(className){const id=nextObject++;classes.set(id,className);return id;},
      createJavaString(value){return String(value);},
      setJavaField(object,owner,name,signature,value){
        assert.equal(classes.get(BigInt(object)),owner);
        fields.set([BigInt(object).toString(),name,signature].join("|"),value);
      },
      getJavaString(value){return String(value);}
    },
    androidSystemPropertyRuntime:{deviceApiLevel:34,properties:new Map()}
  };
  registerAndroidJavaFramework(host,{apiLevel:34,packageName:"com.test.game",
    internalDataPath:"/data/user/0/com.test.game/files"});
  const get=(owner,name,signature)=>methods.get([owner,name,signature,false].join("|"));
  const context=nextObject++;
  const loader = get("android/content/Context","getClassLoader","()Ljava/lang/ClassLoader;")();
  assert.equal(classes.get(loader), "java/lang/ClassLoader");
  assert.equal(get("com/mojang/minecraftpe/MainActivity","getClassLoader","()Ljava/lang/ClassLoader;")(), loader);
  const manager=get("android/content/Context","getPackageManager","()Landroid/content/pm/PackageManager;")({receiver:context});
  const app=get("android/content/Context","getApplicationInfo","()Landroid/content/pm/ApplicationInfo;")({receiver:context});
  assert.equal(classes.get(manager),"android/content/pm/PackageManager");
  assert.equal(classes.get(app),"android/content/pm/ApplicationInfo");
  assert.equal(fields.get([app.toString(),"targetSdkVersion","I"].join("|")),34);
  assert.equal(fields.get([app.toString(),"packageName","Ljava/lang/String;"].join("|")),"com.test.game");
  assert.equal(fields.get([app.toString(),"dataDir","Ljava/lang/String;"].join("|")),"/data/user/0/com.test.game");
  const resolved=get("android/content/pm/PackageManager","getApplicationInfo",
    "(Ljava/lang/String;I)Landroid/content/pm/ApplicationInfo;")({receiver:manager,args:["com.test.game",0]});
  assert.equal(resolved,app);
  const info=get("android/content/pm/PackageManager","getPackageInfo",
    "(Ljava/lang/String;I)Landroid/content/pm/PackageInfo;")({receiver:manager,args:["com.test.game",0]});
  assert.equal(classes.get(info),"android/content/pm/PackageInfo");
  assert.equal(fields.get([info.toString(),"applicationInfo","Landroid/content/pm/ApplicationInfo;"].join("|")),app);
  assert.equal(get("android/content/Context","checkSelfPermission","(Ljava/lang/String;)I")({
    receiver:context,args:["android.permission.INTERNET"]}),0);
  assert.equal(get("android/content/Context","checkSelfPermission","(Ljava/lang/String;)I")({
    receiver:context,args:["android.permission.CAMERA"]}),-1);
});

test("NotificationListenerService token query returns an empty string without throwing", () => {
  const methods = new Map();
  const host = {
    registerJavaMethod(className, name, signature, handler, options = {}) {
      methods.set([className, name, signature, options.isStatic === true].join("|"), handler);
    },
    jniRuntime: {
      createJavaString: value => String(value),
      getJavaString: value => String(value)
    },
    androidSystemPropertyRuntime: { deviceApiLevel: 35, properties: new Map() }
  };
  registerAndroidJavaFramework(host);
  const key = isStatic => ["com/mojang/minecraftpe/NotificationListenerService",
    "getDeviceRegistrationToken", "()Ljava/lang/String;", isStatic].join("|");
  assert.equal(methods.get(key(true))({ args: [] }), "");
  assert.equal(methods.get(key(false))({ receiver: 1n, args: [] }), "");
});
