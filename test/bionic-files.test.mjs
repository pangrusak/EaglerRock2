import test from "node:test";
import assert from "node:assert/strict";
import { createBionicFileSystem, normalizeGuestPath } from "../src/android/bionic-files.mjs";

test("normalizes guest paths and rejects traversal above the virtual root",()=>{
  assert.equal(normalizeGuestPath("/assets/./textures/../terrain.png"),"/assets/terrain.png");
  assert.equal(normalizeGuestPath("files/worlds/a.dat","/data/user/0/game"),"/data/user/0/game/files/worlds/a.dat");
  assert.throws(()=>normalizeGuestPath("../../etc/passwd","/"),/escapes/);
});

test("opens package assets, reads, seeks, writes overlays, and reopens changed files",async()=>{
  const packaged=new Map([["assets/config.txt",new TextEncoder().encode("bedrock") ]]);
  const fs=createBionicFileSystem({readPackageFile:async path=>packaged.get(path)});
  const fd=await fs.open("/assets/config.txt",0);
  const guest={readGuest:()=>new Uint8Array(),writeGuest:(address,bytes)=>{guest.output=bytes;}};
  assert.equal(await fs.read(fd,guest,0x1000n,3n),3);
  assert.equal(new TextDecoder().decode(guest.output),"bed");
  assert.equal(fs.seek(fd,0n,0),0n);
  await fs.close(fd);
  const writeFd=await fs.open("/assets/config.txt",2);
  guest.readGuest=(address,count)=>new TextEncoder().encode("ROCK");
  assert.equal(await fs.write(writeFd,guest,0x2000n,4n),4);
  await fs.close(writeFd);
  const readFd=await fs.open("/assets/config.txt",0);
  await fs.read(readFd,guest,0x3000n,7n);
  assert.equal(new TextDecoder().decode(guest.output),"ROCKock");
  await fs.close(readFd);
});

test("supports file creation, truncation, descriptor offsets, and bounded I/O",async()=>{
  const fs=createBionicFileSystem({readPackageFile:async()=>null});
  const fd=await fs.open("/data/test.bin",64|2|512,0o600);
  const guest={readGuest:(address,count)=>new Uint8Array(count).fill(0x5a),writeGuest:(address,bytes)=>{guest.output=bytes;}};
  assert.equal(await fs.write(fd,guest,0x1000n,4n),4);
  assert.equal(fs.seek(fd,0n,0),0n);
  assert.equal(await fs.read(fd,guest,0x2000n,4n),4);
  assert.deepEqual([...guest.output],[0x5a,0x5a,0x5a,0x5a]);
  await fs.close(fd);
  assert.equal(fs.stats().openFiles,0);
});

test("returns ENOENT for missing files and persists dirty files through the storage adapter",async()=>{
  const stored=new Map();
  const storage={
    async readFile(path){return stored.get(path)??null;},
    async writeFile(path,bytes){stored.set(path,bytes.slice());},
    async deleteFile(path){stored.delete(path);}
  };
  const fs=createBionicFileSystem({readPackageFile:async()=>null,storage});
  await assert.rejects(fs.open("/missing",0),error=>error.errno===2);
  const fd=await fs.open("/save.dat",65);
  const guest={readGuest:()=>new Uint8Array([1,2,3]),writeGuest(){}};
  await fs.write(fd,guest,0x1000n,3n);
  await fs.close(fd);
  assert.deepEqual([...stored.get("/save.dat")],[1,2,3]);
});

test("AT_FDCWD operations honor the virtual cwd and reject unsupported directory descriptors",async()=>{
  const fs=createBionicFileSystem({readPackageFile:async()=>null});
  await fs.mkdir("/data");
  assert.equal(fs.chdir("/data"),0);
  const fd=await fs.openAt(-100,"save.dat",64|2);
  assert.equal(fd,3);
  await fs.close(fd);
  await fs.mkdirAt(-100,"nested");
  await assert.rejects(fs.openAt(3,"bad",64|2),error=>error.errno===20);
  await assert.rejects(fs.mkdirAt(3,"bad"),error=>error.errno===20);
});

test("indexes package assets for Java File metadata without eagerly loading asset bytes",async()=>{
  const files=new Map([["assets/models/bedrock/terrain.bin",new Uint8Array([1,2,3,4,5])]]);
  let reads=0;
  const fs=createBionicFileSystem({readPackageFile:async path=>{
    reads++;
    return files.get(path)??null;
  }});
  assert.equal(await fs.primePackageAssets(["assets/models/bedrock/terrain.bin"]),1);
  assert.equal(fs.statInfo("/assets").kind,"directory");
  assert.equal(fs.statInfo("/assets/models").kind,"directory");
  assert.equal(fs.statInfo("/assets/models/bedrock").kind,"directory");
  assert.equal(fs.statInfo("/assets/models/bedrock/terrain.bin").kind,"file");
  assert.equal(fs.statInfo("/assets/models/bedrock/terrain.bin").size,null);
  assert.equal(reads,0,"indexing must not eagerly read large packaged assets");
  const stat=await fs.statInfoAsync("/assets/models/bedrock/terrain.bin",{includeSize:true});
  assert.equal(stat.size,5);
  assert.equal(reads,1);
});

// stdio used to fall through to the fallback import stub, so fopen() returned 0
// and no guest could ever read or write a file through stdio.
import { registerBionicStdioImports } from "../src/android/bionic-stdio.mjs";

function stdioHarness() {
  const memory = new Uint8Array(1 << 20);
  let nextFree = 0x100;
  const allocate = () => { const address = 0x10000n + BigInt(nextFree); nextFree += 0x1000; return address; };
  const guest = {
    x: new Array(8).fill(0n),
    getX(i) { return this.x[i] ?? 0n; },
    setX(i, value) { this.x[i] = BigInt.asUintN(64, BigInt(value)); },
    readGuest(address, count) { const start = Number(address) - 0x10000; return memory.slice(start, start + count); },
    writeGuest(address, bytes) { memory.set(bytes, Number(address) - 0x10000); },
    getTpidrEl0() { return 0n; }
  };
  const files = new Map();
  const descriptors = new Map();
  const output = [];
  let nextFd = 3;
  const fileSystem = {
    async open(path, flags) {
      const stored = files.get(path);
      if (stored === undefined && (BigInt(flags) & 64n) === 0n) { const error = new Error("ENOENT"); error.errno = 2; throw error; }
      const fd = nextFd++;
      descriptors.set(fd, { path, offset: 0, readable: (BigInt(flags) & 3n) !== 1n, writable: (BigInt(flags) & 3n) !== 0n });
      if (!files.has(path)) files.set(path, new Uint8Array(4096));
      return fd;
    },
    async read(fd, target, buffer, count) {
      const entry = descriptors.get(Number(fd));
      const data = files.get(entry.path);
      const slice = data.subarray(entry.offset, entry.offset + Number(count));
      target.writeGuest(buffer, slice);
      entry.offset += slice.length;
      return slice.length;
    },
    async write(fd, source, buffer, count) {
      const bytes = source.readGuest(buffer, Number(count));
      // stdout/stderr have no backing file: real bionic logs them.
      if (Number(fd) === 1 || Number(fd) === 2) { output.push(bytes); return bytes.length; }
      const entry = descriptors.get(Number(fd));
      const data = files.get(entry.path);
      data.set(bytes, entry.offset);
      entry.offset += bytes.length;
      return bytes.length;
    },
    async close(fd) { descriptors.delete(Number(fd)); },
    async fsync() {},
    seek(fd, offset, whence) {
      const entry = descriptors.get(Number(fd));
      if (whence === 0n) entry.offset = Number(offset);
      else if (whence === 1n) entry.offset += Number(offset);
      return BigInt(entry.offset);
    }
  };
  const registered = new Map();
  const runtime = { registerImport(address, handler, name) { registered.set(name, { address, handler }); } };
  const stubs = [{ name: "fopen", address: 0x2000n, symbol: "fopen" }, { name: "fread", address: 0x2010n }, { name: "fwrite", address: 0x2020n }, { name: "fclose", address: 0x2030n }, { name: "__sF", address: 0x30000n }, { name: "stdout", address: 0x40000n }, { name: "stderr", address: 0x40008n }];
  const stdio = registerBionicStdioImports(runtime, fileSystem, stubs, { allocateRuntime: allocate });
  return { guest, memory, files, output, registered, stubs, stdio, call: name => { const entry = registered.get(name); return entry.handler(guest); } };
}

function writeCString(guest, address, text) {
  const bytes = new TextEncoder().encode(text + "\0");
  guest.writeGuest(address, bytes);
}

test("fopen returns a usable FILE* so fread/fwrite/fclose operate on the guest filesystem", async () => {
  const harness = stdioHarness();
  harness.files.set("/data/test.txt", new TextEncoder().encode("bedrock"));
  writeCString(harness.guest, 0x11000n, "/data/test.txt");
  writeCString(harness.guest, 0x12000n, "r");
  harness.guest.setX(0, 0x11000n);
  harness.guest.setX(1, 0x12000n);
  await harness.call("fopen");
  const pointer = harness.guest.getX(0);
  assert.notEqual(pointer, 0n, "fopen must return a real FILE pointer");
  harness.guest.setX(0, 0x13000n);
  harness.guest.setX(1, 1n);
  harness.guest.setX(2, 3n);
  harness.guest.setX(3, pointer);
  await harness.call("fread");
  assert.equal(harness.guest.getX(0), 3n);
  assert.equal(new TextDecoder().decode(harness.guest.readGuest(0x13000n, 3)), "bed");
  harness.guest.setX(0, pointer);
  await harness.call("fclose");
  assert.equal(harness.guest.getX(0), 0n);

  writeCString(harness.guest, 0x11000n, "/data/out.txt");
  writeCString(harness.guest, 0x12000n, "w");
  harness.guest.setX(0, 0x11000n);
  harness.guest.setX(1, 0x12000n);
  await harness.call("fopen");
  const writable = harness.guest.getX(0);
  assert.notEqual(writable, 0n);
  writeCString(harness.guest, 0x13000n, "abc");
  harness.guest.setX(0, 0x13000n);
  harness.guest.setX(1, 1n);
  harness.guest.setX(2, 3n);
  harness.guest.setX(3, writable);
  await harness.call("fwrite");
  assert.equal(harness.guest.getX(0), 3n);
  assert.equal(new TextDecoder().decode(harness.files.get("/data/out.txt").slice(0, 3)), "abc");
});

test("missing files return a null FILE* instead of a bogus pointer", async () => {
  const harness = stdioHarness();
  writeCString(harness.guest, 0x11000n, "/data/absent.txt");
  writeCString(harness.guest, 0x12000n, "r");
  harness.guest.setX(0, 0x11000n);
  harness.guest.setX(1, 0x12000n);
  await harness.call("fopen");
  assert.equal(harness.guest.getX(0), 0n);
});

test("initStandardStreams points stdout and stderr at real FILE structs inside __sF", () => {
  const harness = stdioHarness();
  harness.stubs.forEach(stub => { if (stub.symbol) stub.symbol = stub.name; });
  const memoryGuest = { writeGuest: (address, bytes) => harness.guest.writeGuest(address, bytes) };
  const info = harness.stdio.initStandardStreams(memoryGuest, harness.stubs);
  assert.equal(info.initialized, true);
  assert.equal(info.stdin, 0x30000n);
  assert.equal(info.stdout, 0x30000n + 152n);
  assert.equal(info.stderr, 0x30000n + 304n);
  const slot = new DataView(harness.guest.readGuest(0x40000n, 8).buffer);
  assert.equal(slot.getBigUint64(0, true), info.stdout);
  const stderrSlot = new DataView(harness.guest.readGuest(0x40008n, 8).buffer);
  assert.equal(stderrSlot.getBigUint64(0, true), info.stderr);
});
