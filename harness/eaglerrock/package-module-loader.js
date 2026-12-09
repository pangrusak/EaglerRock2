(function (root) {
function normalizeModulePath(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") || value.includes("\\")
      || value.includes("\0") || value.includes("?") || value.includes("#")) {
    throw new TypeError("Invalid package module path: " + value);
  }
  const parts = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) throw new RangeError("Package module import escapes the code group: " + value);
      parts.pop();
    } else parts.push(part);
  }
  if (parts.length === 0 || !parts.at(-1).endsWith(".mjs")) {
    throw new TypeError("Package module must resolve to an .mjs file: " + value);
  }
  return parts.join("/");
}

function resolvePackageModulePath(fromPath, specifier) {
  if (typeof specifier !== "string" || !specifier.startsWith("./") && !specifier.startsWith("../")) {
    throw new TypeError("Only relative package module imports are supported: " + specifier);
  }
  const parent = normalizeModulePath(fromPath).split("/");
  parent.pop();
  return normalizeModulePath(parent.concat(specifier.split("/")).join("/"));
}

const STATIC_IMPORT = /\b(?:import\s+(?:[^'";]*?\s+from\s+)?|export\s+[^'";]*?\s+from\s*)(['"])([^'"]+)\1/g;

function packageModuleSpecifiers(source) {
  if (typeof source !== "string") throw new TypeError("Module source must be text");
  return [...source.matchAll(STATIC_IMPORT)].map(match => match[2]);
}

function rewritePackageModuleImports(source, fromPath, prefix = "@eaglerrock/") {
  return source.replace(STATIC_IMPORT, (full, quote, specifier) => {
    const target = resolvePackageModulePath(fromPath, specifier);
    return full.replace(quote + specifier + quote, quote + prefix + target + quote);
  });
}

async function collectPackageModuleGraph(readFile, rootPath) {
  if (typeof readFile !== "function") throw new TypeError("A package readFile(path) callback is required");
  const root = normalizeModulePath(rootPath);
  const modules = new Map();
  const visiting = new Set();
  async function visit(path) {
    if (modules.has(path) || visiting.has(path)) return;
    visiting.add(path);
    const bytes = await readFile(path);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new TypeError("Package reader returned invalid module bytes for " + path);
    }
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const dependencies = packageModuleSpecifiers(source).map(specifier => resolvePackageModulePath(path, specifier));
    modules.set(path, source);
    for (const dependency of dependencies) await visit(dependency);
    visiting.delete(path);
  }
  await visit(root);
  return Object.freeze({
    root,
    modules,
    paths: Object.freeze([...modules.keys()])
  });
}

/**
 * Import a complete static ES-module graph from the PAK code group. The host
 * page installs an import map before the first module is evaluated, allowing
 * Blob URLs to retain normal module linking without rewriting module logic.
 */
async function loadPackageModuleGraph({
  readFile,
  rootPath = "runtime/package-runtime.mjs",
  prefix = "@eaglerrock/",
  documentObject = globalThis.document,
  importModule = specifier => import(specifier),
  createObjectURL = blob => URL.createObjectURL(blob),
  revokeObjectURL = url => URL.revokeObjectURL(url)
} = {}) {
  if (!documentObject?.head || typeof documentObject.createElement !== "function") {
    throw new TypeError("A document head is required to install the package module import map");
  }
  if (documentObject.querySelector?.('script[type="importmap"]')) {
    throw new Error("A page import map already exists; refusing to replace its package specifiers");
  }
  const graph = await collectPackageModuleGraph(readFile, rootPath);
  const urls = new Map();
  for (const [path, source] of graph.modules) {
    const rewritten = rewritePackageModuleImports(source, path, prefix);
    urls.set(prefix + path, createObjectURL(new Blob([rewritten], { type: "text/javascript" })));
  }
  const script = documentObject.createElement("script");
  script.type = "importmap";
  script.textContent = JSON.stringify({ imports: Object.fromEntries(urls) });
  documentObject.head.appendChild(script);
  try {
    const module = await importModule(prefix + graph.root);
    return Object.freeze({
      module,
      paths: graph.paths,
      dispose() {
        for (const url of urls.values()) revokeObjectURL(url);
        script.remove();
      }
    });
  } catch (error) {
    for (const url of urls.values()) revokeObjectURL(url);
    script.remove();
    throw error;
  }
}

root.EaglerRockPackageModuleLoader = Object.freeze({
  resolvePackageModulePath,
  packageModuleSpecifiers,
  rewritePackageModuleImports,
  collectPackageModuleGraph,
  loadPackageModuleGraph
});
})(globalThis);
