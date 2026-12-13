// The ORDesk window host lets the page move, minimize and close its own window.
// In a normal browser these buttons stay hidden and nothing happens.
const host = window.chrome && window.chrome.webview ? window.chrome.webview : null;
if (host) document.body.classList.add("hosted");

function ask(action) {
  if (host) host.postMessage(action);
}

for (const button of document.querySelectorAll("[data-win]")) {
  button.addEventListener("click", () => ask(button.dataset.win));
}

const bar = document.querySelector(".titlebar");
if (bar) {
  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (event.target.closest("[data-win]")) return;
    ask("drag");
  });
}
