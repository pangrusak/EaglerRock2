import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  sha256, base64Decode, registerAndroidJavaCryptoBridge
} from "../src/android/android-java-crypto-bridge.mjs";

const hex = bytes => Buffer.from(bytes).toString("hex");

test("sha256 matches known NIST vectors", () => {
  assert.equal(hex(sha256(new TextEncoder().encode("abc"))),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(hex(sha256(new Uint8Array(0))),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(hex(sha256(new TextEncoder().encode(
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
});

test("base64Decode handles padding, whitespace and flags, rejects malformed input", () => {
  assert.deepEqual(Array.from(base64Decode("aGVsbG8=", 0)), Array.from(Buffer.from("hello")));
  assert.deepEqual(Array.from(base64Decode("aGVs\nbG8=", 2)), Array.from(Buffer.from("hello")));
  assert.deepEqual(Array.from(base64Decode("-_8", 8)), [0xfb, 0xff]);
  assert.throws(() => base64Decode("abcde", 0));
  assert.throws(() => base64Decode("a*b=", 0));
});

function createBridge() {
  const methods = new Map();
  let nextHandle = 0x1000;
  const arrays = new Map();
  const allocate = () => nextHandle++;
  const jniRuntime = {
    staticFields: new Map(),
    createJavaObject() { return allocate(); },
    createJavaByteArray(values) {
      const handle = allocate();
      arrays.set(handle, Uint8Array.from(values));
      return handle;
    },
    readJavaByteArray(handle) {
      const array = arrays.get(handle);
      if (!array) throw new TypeError("not a byte array");
      return array;
    },
    getJavaString: handle => handle,
    setJavaStaticField(className, name, signature, value) {
      this.staticFields.set(className + "." + name, value);
    }
  };
  const host = {
    jniRuntime,
    registerJavaMethod(className, name, signature, handler, options = {}) {
      methods.set(`${className}#${name}${signature}`, { handler, isStatic: !!options.isStatic });
    }
  };
  registerAndroidJavaCryptoBridge(host);
  const call = (className, name, signature, { receiver = 0, args = [], isStatic = false } = {}) => {
    const method = methods.get(`${className}#${name}${signature}`);
    assert.ok(method, `missing ${className}#${name}${signature}`);
    assert.equal(method.isStatic, isStatic);
    return method.handler({ receiver, args });
  };
  return { call, jniRuntime };
}

function makeLicense(overrides = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" });
  const message = Buffer.from(overrides.message ?? '{"CoHTML":"trial-license"}');
  let signature = Buffer.from(sign("sha256", message, privateKey));
  if (overrides.tamperSignature) signature[10] ^= 0x80;
  const blob = Buffer.alloc(4 + signature.length + message.length);
  blob.writeUInt32LE(signature.length, 0);
  signature.copy(blob, 4);
  message.copy(blob, 4 + signature.length);
  return { der, message, signature, encodedKey: blob.toString("base64") };
}

function verifyLicense(license, keyText = license.encodedKey) {
  const { call, jniRuntime } = createBridge();
  const decoded = call("android/util/Base64", "decode", "(Ljava/lang/String;I)[B",
    { args: [keyText, 0], isStatic: true });
  const lengthBytes = call("java/util/Arrays", "copyOfRange", "([BII)[B",
    { args: [decoded, 0, 4], isStatic: true });
  const signatureLength = new DataView(jniRuntime.readJavaByteArray(lengthBytes).buffer).getUint32(0, true);
  const signatureRange = call("java/util/Arrays", "copyOfRange", "([BII)[B",
    { args: [decoded, 4, 4 + signatureLength], isStatic: true });
  const messageRange = call("java/util/Arrays", "copyOfRange", "([BII)[B",
    { args: [decoded, 4 + signatureLength, jniRuntime.readJavaByteArray(decoded).length], isStatic: true });
  const spec = jniRuntime.createJavaObject("java/security/spec/X509EncodedKeySpec");
  const der = call("android/util/Base64", "decode", "(Ljava/lang/String;I)[B",
    { args: [license.der.toString("base64"), 0], isStatic: true });
  call("java/security/spec/X509EncodedKeySpec", "<init>", "([B)V", { receiver: spec, args: [der] });
  const factory = call("java/security/KeyFactory", "getInstance",
    "(Ljava/lang/String;)Ljava/security/KeyFactory;", { args: ["RSA"], isStatic: true });
  const publicKeyObj = call("java/security/KeyFactory", "generatePublic",
    "(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;", { receiver: factory, args: [spec] });
  const signatureObj = call("java/security/Signature", "getInstance",
    "(Ljava/lang/String;)Ljava/security/Signature;", { args: ["SHA256withRSA"], isStatic: true });
  call("java/security/Signature", "initVerify", "(Ljava/security/PublicKey;)V",
    { receiver: signatureObj, args: [publicKeyObj] });
  call("java/security/Signature", "update", "([B)V",
    { receiver: signatureObj, args: [messageRange] });
  return { call, signatureObj, signatureRange };
}

test("Signature SHA256withRSA verifies a well-formed license blob", () => {
  const license = makeLicense();
  const { call, signatureObj, signatureRange } = verifyLicense(license);
  assert.equal(call("java/security/Signature", "verify", "([B)Z",
    { receiver: signatureObj, args: [signatureRange] }), true);
});

test("tampered signature, tampered message and unknown algorithms are rejected", () => {
  const tamperedSignature = makeLicense({ tamperSignature: true });
  const first = verifyLicense(tamperedSignature);
  assert.equal(first.call("java/security/Signature", "verify", "([B)Z",
    { receiver: first.signatureObj, args: [first.signatureRange] }), false);

  const tamperedMessage = makeLicense();
  tamperedMessage.message[0] ^= 1;
  const blob = Buffer.alloc(4 + tamperedMessage.signature.length + tamperedMessage.message.length);
  blob.writeUInt32LE(tamperedMessage.signature.length, 0);
  tamperedMessage.signature.copy(blob, 4);
  tamperedMessage.message.copy(blob, 4 + tamperedMessage.signature.length);
  const second = verifyLicense(tamperedMessage, blob.toString("base64"));
  assert.equal(second.call("java/security/Signature", "verify", "([B)Z",
    { receiver: second.signatureObj, args: [second.signatureRange] }), false);

  const { call, jniRuntime } = createBridge();
  assert.throws(() => call("java/security/KeyFactory", "getInstance",
    "(Ljava/lang/String;)Ljava/security/KeyFactory;", { args: ["EC"], isStatic: true }));
  assert.throws(() => call("java/security/Signature", "getInstance",
    "(Ljava/lang/String;)Ljava/security/Signature;", { args: ["SHA1withRSA"], isStatic: true }));
  const badSpec = jniRuntime.createJavaObject("java/security/spec/X509EncodedKeySpec");
  call("java/security/spec/X509EncodedKeySpec", "<init>", "([B)V",
    { receiver: badSpec, args: [jniRuntime.createJavaByteArray([0x30, 0x00])] });
  const factory = call("java/security/KeyFactory", "getInstance",
    "(Ljava/lang/String;)Ljava/security/KeyFactory;", { args: ["RSA"], isStatic: true });
  assert.throws(() => call("java/security/KeyFactory", "generatePublic",
    "(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;", { receiver: factory, args: [badSpec] }));
});

test("verifies the real embedded CoHTML license blob and public key", () => {
  const licenseKey = "AAEAAE0JxgzM0ggPI8RKlp/vf/LJgpQnhb4vwqqGuw7v4O4XAYdcWZCGHuRIKzoTtG2So4MeRpQUmvb44IY/y8VeJWSWL1FHoEOVZJtKb41aWEuxQwj4S7QPXfE66wFyAASxxlN0jyUA4cpRst28l4wh9Mry3V5zu8+5fUUu9TUXcAHutcPPwdg9U3mNwcBFScf8iB45iuHJTYZepNS9vyRvSph4Aqo4cSUVHITs0OeOqAbMhUllOPx/PDVgfXZBFI8yCKhN0E1ZstYNP9fOVH0DPczY0S4hjGAjjZjU97lNbrWr4+IaU/xyyt0Hkh54ulHZkujov+ojemuKWmZpiqYueAJYN2hKFugqg2a4mTYHneL8GBr6JQmlQlbNmZ68Vo5eqIde6QIceo5NT3hvcGKv7Fi0ZusMMfnltawdK6bwoU1zT8KeHuH8rlKVrFc0a2ZrlO/aFE2hewspst2UE9z9JzKgLzQppfuCc4xSBBNizvctoaFjuoqiFe+xxBssN26fJ6KyvkQ2KZ0DdZtgEPuiZV1N91HYIhmCtXdZFkneTHIB5m1Fs5F/0eqkGUjXxX1GnjyAi0wf201aMmmBLIVqfxfhHBS9si3s+6mt62w087LUnXQm/illyBHTEhXK4uMaWJgYJvDUrOcYyw==";
  const publicKey = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp7Rnhap7/t84yTaDEJN/OmruYEJpZXZ1gOV3lcWzd4YMJswNCmXjXYbcrFClwOnzmdArct2OHN+LzE6CCoGSOD4OW8rIRDaZvI4ZrsqdjiHAUyWzWH6fOHAcB/CC4uIb838MmtL4YbBhEyl/8GCZeiseBJPDwP+cYlKHTUNy3iALp73Q/aG8H+rfWHwq90gfr3AK79FWA5V8jFWgiNO+dGc/ZcMLL33iMulMd+POtYo2i7Vs2gSCY1/2pdZ9amANuhLzPCbPMz7TZ1mIuhGS8+HC9kv7cPQkkHxEan4oDDZxHi6XRo1HlxxcfNU7ELMCDJy8A4JQuvJ+enAicm6wuQIDAQAB";
  const { call, jniRuntime } = createBridge();
  const blob = call("android/util/Base64", "decode", "(Ljava/lang/String;I)[B",
    { args: [licenseKey, 0], isStatic: true });
  const lenBytes = call("java/util/Arrays", "copyOfRange", "([BII)[B",
    { args: [blob, 0, 4], isStatic: true });
  const sigLength = new DataView(jniRuntime.readJavaByteArray(lenBytes).buffer).getUint32(0, true);
  assert.equal(sigLength, 256);
  const signatureRange = call("java/util/Arrays", "copyOfRange", "([BII)[B",
    { args: [blob, 4, 4 + sigLength], isStatic: true });
  const messageRange = call("java/util/Arrays", "copyOfRange", "([BII)[B",
    { args: [blob, 4 + sigLength, jniRuntime.readJavaByteArray(blob).length], isStatic: true });
  const spec = jniRuntime.createJavaObject("java/security/spec/X509EncodedKeySpec");
  const der = call("android/util/Base64", "decode", "(Ljava/lang/String;I)[B",
    { args: [publicKey, 0], isStatic: true });
  call("java/security/spec/X509EncodedKeySpec", "<init>", "([B)V", { receiver: spec, args: [der] });
  const factory = call("java/security/KeyFactory", "getInstance",
    "(Ljava/lang/String;)Ljava/security/KeyFactory;", { args: ["RSA"], isStatic: true });
  const publicKeyObj = call("java/security/KeyFactory", "generatePublic",
    "(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;", { receiver: factory, args: [spec] });
  const signatureObj = call("java/security/Signature", "getInstance",
    "(Ljava/lang/String;)Ljava/security/Signature;", { args: ["SHA256withRSA"], isStatic: true });
  call("java/security/Signature", "initVerify", "(Ljava/security/PublicKey;)V",
    { receiver: signatureObj, args: [publicKeyObj] });
  call("java/security/Signature", "update", "([B)V", { receiver: signatureObj, args: [messageRange] });
  assert.equal(call("java/security/Signature", "verify", "([B)Z",
    { receiver: signatureObj, args: [signatureRange] }), true);
});
