export const PAIR_APP_URI = "ui://whatsapp/pair";
export const PAIR_APP_MIME_TYPE = "text/html;profile=mcp-app";

const STRINGS = {
  en: {
    title: "Link your WhatsApp",
    steps: [
      "On your phone, open WhatsApp.",
      "Tap Settings, then Linked devices.",
      "Tap Link a device and point the camera at this code.",
    ],
    waiting: "Getting the code...",
    scanning: "Waiting for you to scan the code. It changes by itself every 20 seconds.",
    connected: "WhatsApp is linked",
    phone: "Number",
    expired: "The code expired.",
    retry: "Get a new code",
    failed: "WhatsApp did not answer. Try again in a moment.",
    alt: "Code to link WhatsApp",
  },
  pt: {
    title: "Conecte o seu WhatsApp",
    steps: [
      "No celular, abra o WhatsApp.",
      "Toque em Configurações e depois em Aparelhos conectados.",
      "Toque em Conectar aparelho e aponte a câmera para este código.",
    ],
    waiting: "Gerando o código...",
    scanning: "Esperando você ler o código. Ele muda sozinho a cada 20 segundos.",
    connected: "WhatsApp conectado",
    phone: "Número",
    expired: "O código venceu.",
    retry: "Gerar outro código",
    failed: "O WhatsApp não respondeu. Tente de novo daqui a pouco.",
    alt: "Código para conectar o WhatsApp",
  },
};

function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const SCRIPT = `
const STRINGS = ${asciiJson(STRINGS)};
const POLL_MS = 2500;
const GIVE_UP_MS = 5 * 60 * 1000;
const pending = new Map();
let nextId = 1;
let text = STRINGS.en;
let timer = null;
let startedAt = Date.now();
let lastQr = "";

const $ = (id) => document.getElementById(id);

function post(message) {
  window.parent.postMessage(message, "*");
}

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    post({ jsonrpc: "2.0", id, method, params });
  });
}

function notify(method, params) {
  post({ jsonrpc: "2.0", method, params });
}

function payloadOf(result) {
  const content = Array.isArray(result && result.content) ? result.content : [];
  const first = content.find((item) => item && item.type === "text");
  if (!first) return null;
  try {
    return JSON.parse(first.text);
  } catch {
    return null;
  }
}

function applyContext(context) {
  if (!context) return;
  if (context.theme === "dark" || context.theme === "light") {
    document.documentElement.dataset.theme = context.theme;
  }
  const variables = context.styles && context.styles.variables;
  if (variables && typeof variables === "object") {
    for (const [name, value] of Object.entries(variables)) {
      if (name.startsWith("--") && typeof value === "string") {
        document.documentElement.style.setProperty(name, value);
      }
    }
  }
  if (typeof context.locale === "string") {
    text = context.locale.toLowerCase().startsWith("pt") ? STRINGS.pt : STRINGS.en;
    renderText();
  }
}

function renderText() {
  $("title").textContent = text.title;
  const steps = $("steps");
  steps.replaceChildren(...text.steps.map((step) => {
    const item = document.createElement("li");
    item.textContent = step;
    return item;
  }));
  $("qr").alt = text.alt;
  $("retry").textContent = text.retry;
}

function reportSize() {
  notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.scrollHeight) });
}

function show(view, message) {
  document.body.dataset.view = view;
  $("status").textContent = message || "";
  reportSize();
}

function showConnected(status) {
  stop();
  $("phone").textContent = status.phone ? text.phone + ": +" + String(status.phone).replace(/\\D/g, "") : "";
  $("title").textContent = text.connected;
  show("connected", "");
}

function stop() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function schedule() {
  stop();
  timer = setTimeout(tick, POLL_MS);
}

async function tick() {
  if (Date.now() - startedAt > GIVE_UP_MS) {
    stop();
    show("expired", text.expired);
    return;
  }
  try {
    const status = payloadOf(await request("tools/call", { name: "status", arguments: {} }));
    if (!status) throw new Error("no status");
    if (status.state === "open") {
      showConnected(status);
      return;
    }
    if (status.qrAvailable) {
      const qr = payloadOf(await request("tools/call", { name: "qr_code", arguments: { format: "data_url" } }));
      if (qr && qr.available && typeof qr.dataUrl === "string" && qr.dataUrl.startsWith("data:image/png;base64,")) {
        if (qr.dataUrl !== lastQr) {
          lastQr = qr.dataUrl;
          $("qr").src = qr.dataUrl;
        }
        show("qr", text.scanning);
      }
    } else if (status.state === "close" && !status.paired && lastQr) {
      stop();
      show("expired", text.expired);
      return;
    }
  } catch {
    show(lastQr ? "qr" : "waiting", text.failed);
  }
  schedule();
}

async function retry() {
  startedAt = Date.now();
  lastQr = "";
  $("qr").removeAttribute("src");
  show("waiting", text.waiting);
  try {
    await request("tools/call", { name: "connect", arguments: {} });
  } catch {
    show("expired", text.failed);
    return;
  }
  schedule();
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent) return;
  const message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  if (message.id !== undefined && pending.has(message.id)) {
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message || "error"));
    else waiting.resolve(message.result);
    return;
  }
  if (message.method === "ui/notifications/host-context-changed") applyContext(message.params);
  if (message.method === "ui/notifications/tool-result") {
    const status = payloadOf(message.params);
    if (status && status.state === "open") showConnected(status);
  }
});

$("retry").addEventListener("click", retry);
new ResizeObserver(reportSize).observe(document.body);
renderText();
show("waiting", text.waiting);

request("ui/initialize", {
  protocolVersion: "2025-11-21",
  appInfo: { name: "whatsapp-pairing", version: "1.0.0" },
  appCapabilities: { availableDisplayModes: ["inline"] },
})
  .then((result) => {
    applyContext(result && result.hostContext);
    notify("ui/notifications/initialized", {});
    show("waiting", text.waiting);
    tick();
  })
  .catch(() => show("waiting", text.failed));
`;

const STYLE = `
:root {
  --card-ground: #ffffff;
  --card-ink: #1d1d1b;
  --card-soft: #5c5f58;
  --card-rule: #e2e4de;
  --card-accent: #1f8f4e;
  color-scheme: light;
}
:root[data-theme="dark"] {
  --card-ground: #1b1d19;
  --card-ink: #ecede8;
  --card-soft: #a7aaa1;
  --card-rule: #33362f;
  --card-accent: #5cc98a;
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--card-ground); color: var(--card-ink); }
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 20px; }
main { display: flex; gap: 24px; align-items: center; flex-wrap: wrap; }
.info { flex: 1 1 240px; min-width: 0; }
h1 { font-size: 17px; margin: 0 0 8px; }
ol { margin: 0 0 12px; padding-left: 20px; color: var(--card-soft); }
li + li { margin-top: 4px; }
.frame { width: 232px; height: 232px; border-radius: 12px; background: #ffffff; border: 1px solid var(--card-rule); display: flex; align-items: center; justify-content: center; flex: none; }
.frame img { width: 216px; height: 216px; image-rendering: pixelated; }
.spinner { width: 28px; height: 28px; border-radius: 50%; border: 3px solid #d7dad2; border-top-color: #1f8f4e; animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
#status { margin: 0; font-weight: 600; }
#phone { margin: 4px 0 0; color: var(--card-soft); }
button { margin-top: 12px; font: inherit; font-weight: 600; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--card-accent); background: var(--card-accent); color: #ffffff; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--card-accent); outline-offset: 2px; }
.check { width: 56px; height: 56px; border-radius: 50%; background: var(--card-accent); color: #ffffff; display: flex; align-items: center; justify-content: center; font-size: 30px; }
[data-view] .frame img, [data-view] .spinner, [data-view] .check, [data-view] #retry, [data-view] #steps, [data-view] #phone { display: none; }
[data-view="waiting"] .spinner, [data-view="waiting"] #steps { display: block; }
[data-view="qr"] .frame img, [data-view="qr"] #steps { display: block; }
[data-view="expired"] #retry, [data-view="expired"] #steps { display: block; }
[data-view="expired"] .frame img { display: block; opacity: 0.2; }
[data-view="connected"] .frame { background: transparent; border: 0; width: 72px; height: 72px; }
[data-view="connected"] .check, [data-view="connected"] #phone { display: flex; }
[data-view="connected"] #phone { display: block; }
`;

export function pairAppHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${STYLE}</style>
</head>
<body data-view="waiting">
<main>
  <div class="frame">
    <img id="qr" alt="">
    <div class="spinner" aria-hidden="true"></div>
    <div class="check" aria-hidden="true">&#10003;</div>
  </div>
  <div class="info">
    <h1 id="title"></h1>
    <ol id="steps"></ol>
    <p id="status" role="status" aria-live="polite"></p>
    <p id="phone"></p>
    <button id="retry" type="button"></button>
  </div>
</main>
<script>${SCRIPT}</script>
</body>
</html>`;
}
