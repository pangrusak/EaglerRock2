import { loadPak } from "./pak-loader.mjs";

const state = document.querySelector("#state");
const list = document.querySelector("#entries");
const reload = document.querySelector("#reload");
const artifactUrl = new URL("./artifacts/game.pak", location.href);

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
}

async function start() {
  reload.disabled = true;
  state.textContent = "Loading and verifying artifact…";
  list.replaceChildren();
  try {
    const pak = await loadPak(artifactUrl.href);
    for (const entry of pak.manifest.entries) {
      const row = document.createElement("li");
      const name = document.createElement("code");
      name.textContent = entry.path;
      const size = document.createElement("span");
      size.textContent = formatBytes(entry.size);
      row.append(name, size);
      list.append(row);
    }
    state.textContent = "Verified " + pak.manifest.entries.length + " files · "
      + formatBytes(pak.manifest.payloadBytes) + " · source: " + pak.source;
    if (pak.cacheWarning) state.textContent += " · cache unavailable: " + pak.cacheWarning;
    window.eaglerrockArtifact = pak;
  } catch (error) {
    state.textContent = "Artifact load failed: " + (error?.stack ?? error);
  } finally {
    reload.disabled = false;
  }
}

reload.addEventListener("click", start);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./service-worker.js", { scope: "./" })
    .catch(error => { state.textContent = "Offline shell registration failed: " + error.message; });
}
start();
