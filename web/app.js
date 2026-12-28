const state = {
  books: [],
  isbnIndex: new Map(),
  overrides: new Map(),
  query: "",
  installPrompt: null,
  scannerStream: null,
  scannerFrame: null,
  scannerSession: 0,
};

if ("scrollRestoration" in history) history.scrollRestoration = "manual";

const $ = selector => document.querySelector(selector);
const normalize = value => (value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const normalizeIsbn = value => (value || "").toUpperCase().replace(/[^0-9X]/g, "");
const isOwned = book => state.overrides.has(book.k) ? state.overrides.get(book.k) : book.o;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("book-scout", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("ownership", { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function loadOverrides() {
  const db = await openDatabase();
  const rows = await new Promise((resolve, reject) => {
    const request = db.transaction("ownership").objectStore("ownership").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  state.overrides = new Map(rows.map(row => [row.key, row.owned]));
  db.close();
}

async function setOwned(book, owned) {
  state.overrides.set(book.k, owned);
  const db = await openDatabase();
  await new Promise((resolve, reject) => {
    const request = db.transaction("ownership", "readwrite").objectStore("ownership").put({ key: book.k, owned });
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
  db.close();
  renderResults();
}

function buildIsbnIndex(books) {
  const index = new Map();
  for (const book of books) {
    for (const isbn of new Set((book.isbns || [book.i]).filter(Boolean))) {
      if (!index.has(isbn)) index.set(isbn, []);
      index.get(isbn).push(book);
    }
  }
  return index;
}

function searchBooks(rawQuery) {
  const normalized = normalize(rawQuery);
  const isbn = normalizeIsbn(rawQuery);
  if ((isbn.length === 10 || isbn.length === 13) && /^\d{9}[\dX]$|^\d{13}$/.test(isbn)) {
    const matches = state.isbnIndex.get(isbn);
    if (matches || isbn.length === 13) return (matches || []).slice(0, 100);
    const sum = [...isbn].reduce((total, digit, index) =>
      total + (digit === "X" ? 10 : Number(digit)) * (10 - index), 0);
    if (sum % 11) return [];
    const stem = "978" + isbn.slice(0, 9);
    const weighted = [...stem].reduce((total, digit, index) =>
      total + Number(digit) * (index % 2 ? 3 : 1), 0);
    return (state.isbnIndex.get(stem + ((10 - weighted % 10) % 10)) || []).slice(0, 100);
  }
  const terms = [...new Set(normalized.split(" ").filter(Boolean))];
  if (!terms.length) return state.books.filter(book => book.l.length).slice(0, 30);
  return state.books
    .filter(book => terms.every(term => book.s.includes(term)))
    .map(book => {
      const title = normalize(book.t);
      const author = normalize(book.a);
      let score = title === normalized ? 1000 : title.startsWith(normalized) ? 500 : 0;
      for (const term of terms) score += title.includes(term) ? 20 : author.includes(term) ? 10 : 2;
      return [book, score];
    })
    .sort((a, b) => b[1] - a[1] || a[0].t.localeCompare(b[0].t))
    .slice(0, 100)
    .map(([book]) => book);
}

function bookCard(book) {
  const card = $("#book-template").content.firstElementChild.cloneNode(true);
  card.querySelector(".book-title").textContent = book.t;
  card.querySelector(".book-author").textContent = book.a || "Author unknown";
  const owned = isOwned(book);
  const badge = card.querySelector(".owned-badge");
  badge.textContent = owned ? "OWNED" : "ON LIST";
  badge.classList.toggle("is-owned", owned);
  const lists = card.querySelector(".book-lists");
  for (const name of book.l) {
    const item = document.createElement("li");
    item.textContent = `• ${name}`;
    lists.append(item);
  }
  const isbns = (book.isbns || [book.i]).filter(Boolean);
  card.querySelector(".book-isbn").textContent = isbns.length
    ? `ISBN ${book.i || isbns[0]}${isbns.length > 1 ? ` (+${isbns.length - 1} more searchable)` : ""}` : "";
  const toggle = card.querySelector(".owned-button");
  toggle.textContent = owned ? "Mark as not owned" : "We bought this";
  toggle.addEventListener("click", () => setOwned(book, !owned));
  return card;
}

function renderResults() {
  const results = searchBooks(state.query);
  const container = $("#results");
  container.replaceChildren();
  const searched = Boolean(normalize(state.query));
  $("#results-title").textContent = searched
    ? `${results.length}${results.length === 100 ? "+" : ""} ${results.length === 1 ? "match" : "matches"}`
    : "Books to look for";
  $("#catalog-count").textContent = `${state.books.length.toLocaleString()} books offline`;
  if (!results.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = `<h3>Not found</h3><p>“${escapeHtml(state.query)}” isn’t in the downloaded catalog. Check the spelling or try fewer words.</p>`;
    container.append(empty);
  } else {
    container.append(...results.map(bookCard));
  }
  $("#results-section").setAttribute("aria-busy", "false");
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

async function loadCatalog() {
  const response = await fetch("./catalog.json?v=recent12");
  if (!response.ok) throw new Error(`Catalog download failed (${response.status})`);
  const catalog = await response.json();
  state.books = catalog.books;
  state.isbnIndex = buildIsbnIndex(state.books);
  renderResults();
  requestAnimationFrame(() => window.scrollTo(0, 0));
  loadOverrides().then(renderResults).catch(error => console.warn("Ownership overrides unavailable", error));
}

function submitSearch(value) {
  state.query = value.trim();
  $("#search-input").value = state.query;
  $("#search-input").blur();
  renderResults();
  window.scrollTo({ top: $("#results-section").offsetTop - 12, behavior: "smooth" });
}

async function startScanner() {
  const dialog = $("#scanner-dialog");
  const session = ++state.scannerSession;
  const message = $("#scanner-message");
  const video = $("#scanner-video");
  message.textContent = "Starting camera…";
  dialog.showModal();
  if (!navigator.mediaDevices?.getUserMedia || !window.ZXing) {
    message.textContent = "Scanner unavailable. Enter the ISBN in search, or reload Book Scout while online.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
    if (session !== state.scannerSession) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    state.scannerStream = stream;
    video.srcObject = stream;
    await video.play();
    if (session !== state.scannerSession) return;
    const { EAN13Reader, HTMLCanvasElementLuminanceSource, HybridBinarizer, BinaryBitmap } = window.ZXing;
    const reader = new EAN13Reader();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Barcode image processing is unavailable");
    message.textContent = "Hold the ISBN barcode inside the box.";
    let lastScan = -Infinity;
    const detect = time => {
      if (session !== state.scannerSession) return;
      state.scannerFrame = requestAnimationFrame(detect);
      if (time - lastScan < 125 || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      lastScan = time;
      const scale = Math.min(1, 960 / video.videoWidth);
      const width = Math.round(video.videoWidth * scale);
      const height = Math.round(video.videoHeight * scale);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(video, 0, 0, width, height);
      let isbn;
      try {
        const image = new HTMLCanvasElementLuminanceSource(canvas);
        isbn = reader.decode(new BinaryBitmap(new HybridBinarizer(image))).getText();
      } catch (_) {
        return;
      }
      if (/^(978|979)\d{10}$/.test(isbn)) {
        stopScanner();
        submitSearch(isbn);
      }
    };
    state.scannerFrame = requestAnimationFrame(detect);
  } catch (error) {
    if (session !== state.scannerSession) return;
    releaseScanner();
    message.textContent = error.name === "NotAllowedError"
      ? "Camera access was denied. Allow camera access for Book Scout, or enter the ISBN in search."
      : "Camera unavailable. Check that your camera is free, or enter the ISBN in search.";
  }
}

function releaseScanner() {
  state.scannerSession++;
  if (state.scannerFrame !== null) cancelAnimationFrame(state.scannerFrame);
  state.scannerFrame = null;
  state.scannerStream?.getTracks().forEach(track => track.stop());
  state.scannerStream = null;
  $("#scanner-video").srcObject = null;
}

function stopScanner() {
  releaseScanner();
  $("#scanner-dialog").close();
}

function updateConnection() {
  $("#connection").textContent = navigator.onLine ? "OFFLINE READY" : "OFFLINE";
}

$("#search-form").addEventListener("submit", event => {
  event.preventDefault();
  submitSearch($("#search-input").value);
});
$("#scan-button").addEventListener("click", startScanner);
$("#close-scanner").addEventListener("click", stopScanner);
$("#scanner-dialog").addEventListener("cancel", event => { event.preventDefault(); stopScanner(); });
window.addEventListener("pagehide", stopScanner);
window.addEventListener("online", updateConnection);
window.addEventListener("offline", updateConnection);
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  state.installPrompt = event;
  $("#install-button").hidden = false;
});
$("#install-button").addEventListener("click", async () => {
  if (!state.installPrompt) return;
  await state.installPrompt.prompt();
  state.installPrompt = null;
  $("#install-button").hidden = true;
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./service-worker.js", { updateViaCache: "none" })
    .catch(error => console.warn("Offline setup unavailable", error));
}
updateConnection();
loadCatalog().catch(error => {
  $("#results-section").setAttribute("aria-busy", "false");
  $("#results-title").textContent = "Catalog unavailable";
  $("#results").innerHTML = `<div class="empty-state"><h3>Couldn’t load books</h3><p>${escapeHtml(error.message)}. Connect once and reload to finish offline setup.</p></div>`;
});
