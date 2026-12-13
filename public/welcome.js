// The launcher puts a one-time access token in the URL. Keep it for reloads.
const fromUrl = new URLSearchParams(location.hash.slice(1)).get("t");
if (fromUrl) sessionStorage.setItem("ordesk-token", fromUrl);
if (location.hash) history.replaceState(null, "", location.pathname);
const token = fromUrl || sessionStorage.getItem("ordesk-token") || "";

const $ = (id) => document.getElementById(id);
const els = {
  nameInput: $("nameInput"),
  nameNext: $("nameNext"),
  nameError: $("nameError"),
  keyInput: $("keyInput"),
  keyNext: $("keyNext"),
  keySaved: $("keySaved"),
  keyError: $("keyError"),
  backToName: $("backToName"),
  doneTitle: $("doneTitle"),
  openApp: $("openApp"),
  doneStatus: $("doneStatus"),
};

const state = { name: "", hasKey: false, keyHint: "", step: 0 };

async function api(path, options = {}) {
  const headers = { "x-ordesk-token": token, ...(options.headers || {}) };
  if (options.body) headers["content-type"] = "application/json";
  return fetch(path, { ...options, headers });
}

async function apiJson(path, options) {
  const res = await api(path, options);
  const data = await res.json().catch(() => ({}));
  if (res.status === 403) throw new Error("This window is not allowed to use ORDesk. Close it and start ORDesk again.");
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

function show(step) {
  state.step = step;
  for (const node of document.querySelectorAll(".step")) {
    node.classList.toggle("hidden", Number(node.dataset.step) !== step);
  }
  const dots = document.querySelectorAll(".dot");
  dots.forEach((dot, index) => dot.classList.toggle("on", index === step));
  if (step === 0) els.nameInput.focus();
  if (step === 1) els.keyInput.focus();
  if (step === 2) els.openApp.focus();
}

function setError(node, text) {
  node.textContent = text || "";
  node.classList.toggle("bad", Boolean(text));
}

els.nameNext.addEventListener("click", async () => {
  const name = els.nameInput.value.trim();
  if (!name) {
    setError(els.nameError, "Please type a name.");
    return;
  }
  els.nameNext.disabled = true;
  setError(els.nameError, "");
  try {
    await apiJson("/api/name", { method: "POST", body: JSON.stringify({ name }) });
    state.name = name;
    els.doneTitle.textContent = `You are ready, ${state.name}.`;
    show(1);
  } catch (error) {
    setError(els.nameError, error.message);
  } finally {
    els.nameNext.disabled = false;
  }
});

els.nameInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") els.nameNext.click();
});

els.keyNext.addEventListener("click", async () => {
  if (state.hasKey) {
    show(2);
    return;
  }
  const key = els.keyInput.value.trim();
  if (!key) {
    setError(els.keyError, "Paste your key first.");
    return;
  }
  els.keyNext.disabled = true;
  setError(els.keyError, "");
  els.keyNext.textContent = "Checking key\u2026";
  try {
    await apiJson("/api/key", { method: "POST", body: JSON.stringify({ key }) });
    state.hasKey = true;
    els.keyInput.value = "";
    show(2);
  } catch (error) {
    setError(els.keyError, error.message);
  } finally {
    els.keyNext.disabled = false;
    els.keyNext.textContent = state.hasKey ? "Continue" : "Save and continue";
  }
});

els.keyInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") els.keyNext.click();
});

els.backToName.addEventListener("click", () => {
  setError(els.keyError, "");
  show(0);
});

els.openApp.addEventListener("click", async () => {
  els.openApp.disabled = true;
  els.doneStatus.textContent = "Opening ORDesk\u2026";
  try {
    await apiJson("/api/onboard", { method: "POST" });
  } catch (error) {
    els.doneStatus.textContent = error.message;
    els.doneStatus.classList.add("bad");
    els.openApp.disabled = false;
  }
});

// Keep the local server alive while this window is open.
setInterval(() => {
  api("/api/ping").catch(() => {});
}, 5000);

(async () => {
  try {
    const data = await apiJson("/api/state");
    state.hasKey = data.hasKey;
    state.keyHint = data.keyHint || "";
    if (data.name) {
      state.name = data.name;
      els.nameInput.value = data.name;
      els.doneTitle.textContent = `You are ready, ${state.name}.`;
    }
    if (state.hasKey) {
      els.keyInput.placeholder = "A key is already saved";
      els.keyInput.classList.add("hidden");
      els.keySaved.classList.remove("hidden");
      els.keySaved.textContent = `Key saved on this computer: ${state.keyHint}`;
      els.keyNext.textContent = "Continue";
    }
  } catch (error) {
    setError(els.nameError, error.message);
  }
  show(0);
  api("/api/ping").catch(() => {});
})();
