// The launcher puts a one-time access token in the URL. Keep it for reloads.
const fromUrl = new URLSearchParams(location.hash.slice(1)).get("t");
if (fromUrl) sessionStorage.setItem("ordesk-token", fromUrl);
if (location.hash) history.replaceState(null, "", location.pathname);
const token = fromUrl || sessionStorage.getItem("ordesk-token") || "";

const $ = (id) => document.getElementById(id);
const els = {
  chat: $("chat"),
  empty: $("empty"),
  messages: $("messages"),
  input: $("input"),
  composer: $("composer"),
  send: $("send"),
  modelBtn: $("modelBtn"),
  credits: $("credits"),
  newChatBtn: $("newChatBtn"),
  settingsBtn: $("settingsBtn"),
  settings: $("settings"),
  closeSettings: $("closeSettings"),
  keyInput: $("keyInput"),
  saveKey: $("saveKey"),
  removeKey: $("removeKey"),
  settingsStatus: $("settingsStatus"),
  keyHint: $("keyHint"),
  creditsLine: $("creditsLine"),
  nameInput: $("nameInput"),
  saveName: $("saveName"),
  picker: $("picker"),
  closePicker: $("closePicker"),
  modelSearch: $("modelSearch"),
  modelList: $("modelList"),
  modelStatus: $("modelStatus"),
};

const state = {
  hasKey: false,
  name: "",
  model: "",
  messages: [],
  streaming: false,
  controller: null,
  models: null,
};

function api(path, options = {}) {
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

function money(value) {
  return "$" + Number(value).toFixed(2);
}

function showCredits(credits) {
  if (!credits) {
    els.credits.textContent = "";
    els.creditsLine.textContent = "";
    return;
  }
  let short = "";
  if (typeof credits.limit_remaining === "number") short = `${money(credits.limit_remaining)} left`;
  else if (typeof credits.usage === "number") short = `${money(credits.usage)} used`;
  const parts = [];
  if (typeof credits.usage === "number") parts.push(`Used: ${money(credits.usage)}`);
  if (typeof credits.limit === "number") parts.push(`Limit: ${money(credits.limit)}`);
  if (typeof credits.limit_remaining === "number") parts.push(`Left: ${money(credits.limit_remaining)}`);
  if (credits.is_free_tier) parts.push("Free tier key");
  els.credits.textContent = short;
  els.creditsLine.textContent = parts.join("  ·  ");
}

function scrollDown() {
  els.chat.scrollTop = els.chat.scrollHeight;
}

function updateEmpty() {
  els.empty.classList.toggle("hidden", state.messages.length > 0);
}

/** Keep a copy of the conversation on this computer. */
async function saveChat() {
  try {
    await api("/api/chat", { method: "PUT", body: JSON.stringify({ messages: state.messages }) });
  } catch {
    /* the chat still works without a saved copy */
  }
}

function renderAll() {
  els.messages.textContent = "";
  for (const message of state.messages) addBubble(message.role, message.content);
  updateEmpty();
}

async function loadChat() {
  const data = await apiJson("/api/chat");
  state.messages = Array.isArray(data.messages) ? data.messages : [];
  renderAll();
}

async function startNewChat() {
  if (state.streaming && state.controller) state.controller.abort();
  if (state.messages.length && !confirm("Clear this conversation?")) return;
  state.messages = [];
  renderAll();
  els.input.value = "";
  autosize();
  try {
    await apiJson("/api/chat", { method: "DELETE" });
  } catch (error) {
    addError(error.message);
  }
  els.input.focus();
}

function addBubble(role, text) {
  const node = document.createElement("div");
  node.className = `msg ${role}`;
  node.textContent = text;
  els.messages.appendChild(node);
  scrollDown();
  return node;
}

function addError(text) {
  addBubble("error", text);
}

function updateModelButton() {
  els.modelBtn.textContent = state.model || "Choose model";
}

function autosize() {
  els.input.style.height = "auto";
  els.input.style.height = Math.min(els.input.scrollHeight, 120) + "px";
}

function openSettings(message) {
  els.settings.classList.remove("hidden");
  els.settingsStatus.textContent = message || "";
  els.settingsStatus.classList.remove("bad");
  els.keyInput.value = "";
  els.nameInput.value = state.name;
  els.keyInput.focus();
}

function closeSettings() {
  els.settings.classList.add("hidden");
}

function showGreeting() {
  els.empty.textContent = state.name ? `Hello, ${state.name}. Ask OpenRouter anything.` : "Ask OpenRouter anything.";
}

async function refreshState() {
  const data = await apiJson("/api/state");
  state.hasKey = data.hasKey;
  state.name = data.name || "";
  showGreeting();
  state.model = data.model;
  els.keyHint.textContent = data.keyHint ? `Saved key: ${data.keyHint}` : "No key saved.";
  updateModelButton();
  showCredits(data.credits);
}

async function sendMessage() {
  const content = els.input.value.trim();
  if (!content || state.streaming) return;
  if (!state.hasKey) {
    openSettings("Add your OpenRouter API key first.");
    return;
  }

  els.input.value = "";
  autosize();
  state.messages.push({ role: "user", content });
  addBubble("user", content);
  updateEmpty();

  const bubble = addBubble("assistant pending", "\u2026");
  state.streaming = true;
  state.controller = new AbortController();
  els.send.textContent = "Stop";
  let answer = "";
  let failed = null;

  try {
    const res = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ model: state.model, messages: state.messages }),
      signal: state.controller.signal,
    });

    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (${res.status}).`);
    }

    bubble.classList.remove("pending");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;

    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") {
          finished = true;
          break;
        }
        let event;
        try {
          event = JSON.parse(payload);
        } catch {
          continue;
        }
        if (event.error) throw new Error(event.error.message || "OpenRouter returned an error.");
        const delta = event.choices && event.choices[0] && event.choices[0].delta && event.choices[0].delta.content;
        if (delta) {
          answer += delta;
          bubble.textContent = answer;
          scrollDown();
        }
      }
    }
  } catch (error) {
    failed = error;
  } finally {
    state.streaming = false;
    state.controller = null;
    els.send.textContent = "Send";
  }

  if (failed && failed.name === "AbortError") {
    if (answer.trim()) {
      state.messages.push({ role: "assistant", content: answer });
      bubble.textContent = answer + " (stopped)";
    } else {
      bubble.remove();
      state.messages.pop();
      els.input.value = content;
      autosize();
    }
  } else if (failed) {
    bubble.remove();
    state.messages.pop();
    addError(failed.message);
    els.input.value = content;
    autosize();
  } else if (answer.trim()) {
    state.messages.push({ role: "assistant", content: answer });
  } else {
    bubble.remove();
    addError("The model returned no text.");
    state.messages.pop();
  }

  await saveChat();
  refreshState().catch(() => {});
  els.input.focus();
}

async function openPicker() {
  els.picker.classList.remove("hidden");
  els.modelSearch.value = "";
  els.modelSearch.focus();
  if (state.models) {
    renderModels("");
    return;
  }
  els.modelStatus.textContent = "Loading models\u2026";
  try {
    const data = await apiJson("/api/models");
    state.models = data.models;
    els.modelStatus.textContent = `${state.models.length} models`;
    renderModels("");
  } catch (error) {
    els.modelStatus.textContent = error.message;
  }
}

function renderModels(query) {
  const needle = query.trim().toLowerCase();
  const list = els.modelList;
  list.textContent = "";
  const matches = (state.models || [])
    .filter((model) => !needle || model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle))
    .slice(0, 150);

  for (const model of matches) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "model-item";
    item.textContent = model.id;

    if (model.name && model.name !== model.id) {
      const small = document.createElement("small");
      small.textContent = model.name + (model.context ? ` · ${model.context} ctx` : "");
      item.appendChild(small);
    } else if (model.context) {
      const small = document.createElement("small");
      small.textContent = `${model.context} ctx`;
      item.appendChild(small);
    }

    item.addEventListener("click", async () => {
      els.modelStatus.textContent = "Saving\u2026";
      try {
        await apiJson("/api/model", { method: "POST", body: JSON.stringify({ model: model.id }) });
        state.model = model.id;
        updateModelButton();
        els.picker.classList.add("hidden");
        els.input.focus();
      } catch (error) {
        els.modelStatus.textContent = error.message;
      }
    });
    list.appendChild(item);
  }

  if (!matches.length) els.modelStatus.textContent = "No model matches.";
}

els.composer.addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.streaming && state.controller) state.controller.abort();
  else sendMessage();
});

els.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});

els.input.addEventListener("input", autosize);
els.settingsBtn.addEventListener("click", async () => {
  openSettings("");
  try {
    await refreshState();
  } catch {
    /* key status stays as it was */
  }
});
els.closeSettings.addEventListener("click", closeSettings);
els.newChatBtn.addEventListener("click", startNewChat);
els.saveName.addEventListener("click", async () => {
  const name = els.nameInput.value.trim();
  if (!name) return;
  try {
    await apiJson("/api/name", { method: "POST", body: JSON.stringify({ name }) });
    state.name = name;
    showGreeting();
  } catch (error) {
    addError(error.message);
  }
});
els.modelBtn.addEventListener("click", openPicker);
els.closePicker.addEventListener("click", () => els.picker.classList.add("hidden"));
els.modelSearch.addEventListener("input", (event) => renderModels(event.target.value));

els.saveKey.addEventListener("click", async () => {
  const key = els.keyInput.value.trim();
  if (!key) {
    els.settingsStatus.textContent = "Paste your key first.";
    els.settingsStatus.classList.add("bad");
    return;
  }
  els.saveKey.disabled = true;
  els.settingsStatus.classList.remove("bad");
  els.settingsStatus.textContent = "Checking key\u2026";
  try {
    const data = await apiJson("/api/key", { method: "POST", body: JSON.stringify({ key }) });
    state.hasKey = true;
    els.keyInput.value = "";
    els.keyHint.textContent = `Saved key: ${data.keyHint}`;
    els.settingsStatus.textContent = "Key is saved on this computer.";
    showCredits(data.credits);
    closeSettings();
    els.input.focus();
  } catch (error) {
    els.settingsStatus.textContent = error.message;
    els.settingsStatus.classList.add("bad");
  } finally {
    els.saveKey.disabled = false;
  }
});

els.removeKey.addEventListener("click", async () => {
  try {
    await apiJson("/api/key", { method: "DELETE" });
    state.hasKey = false;
    els.keyHint.textContent = "No key saved.";
    els.settingsStatus.textContent = "Key removed.";
    els.creditsLine.textContent = "";
    els.credits.textContent = "";
  } catch (error) {
    els.settingsStatus.textContent = error.message;
    els.settingsStatus.classList.add("bad");
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!els.picker.classList.contains("hidden")) els.picker.classList.add("hidden");
  else if (!els.settings.classList.contains("hidden")) closeSettings();
});

// Keep the local server alive while this window is open.
setInterval(() => {
  api("/api/ping").catch(() => {});
}, 5000);

(async () => {
  try {
    await refreshState();
    await loadChat();
    if (!state.hasKey) openSettings("Add your OpenRouter API key to start.");
    else els.input.focus();
  } catch (error) {
    addError(error.message);
  }
  api("/api/ping").catch(() => {});
})();
