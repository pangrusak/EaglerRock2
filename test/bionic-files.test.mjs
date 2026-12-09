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
