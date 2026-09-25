/* ============================================================
   MEMORYLINK — APP LAYER (UI + LIVE BACKEND)
   ============================================================ */


/* ============================================================
   CONFIG
   ============================================================ */

const API =
  window.MEMORYLINK_API ||
  "http://127.0.0.1:8000";


/* ============================================================
   HELPERS
   ============================================================ */

const $ = id => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    }[char]));
}

function toast(message) {
  const element = $("toast");
  if (!element) return;
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(window.__memoryLinkToast);
  window.__memoryLinkToast = setTimeout(() => {
    element.classList.remove("show");
  }, 2600);
}

function showMessage(id, message, type = "") {
  const element = $(id);
  if (!element) return;
  element.textContent = message;
  element.className = `msg ${type}`.trim();
}

function debounce(fn, delay = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function localDateTime(value = null) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const pad = number => String(number).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join("-") + "T" + [
    pad(date.getHours()),
    pad(date.getMinutes())
  ].join(":");
}

function splitList(value) {
  return String(value || "")
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
}

function friendlyError(error, fallback) {
  if (error && error.detail) return String(error.detail);
  if (error && error.message) return String(error.message);
  return fallback;
}


/* ============================================================
   API LAYER
   ============================================================ */

async function apiFetch(path, { method = "GET", body, auth = true, isForm = false } = {}) {

  const headers = {};

  if (!isForm) {
    headers["Content-Type"] = "application/json";
  }

  if (auth && token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let response;

  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers,
      body: isForm ? body : (body !== undefined ? JSON.stringify(body) : undefined)
    });
  } catch (networkError) {
    const err = new Error("Could not reach the MemoryLink backend. Is it running?");
    err.network = true;
    throw err;
  }

  let data = null;

  try {
    data = await response.json();
  } catch (parseError) {
    data = null;
  }

  if (!response.ok) {
    const err = new Error((data && data.detail) || `Request failed (${response.status})`);
    err.status = response.status;
    err.detail = data && data.detail;
    throw err;
  }

  return data;
}


/* ============================================================
   STATE
   ============================================================ */

let token = null;
let currentUser = null;

let currentView = "captureView";

let currentMood = "";
let selectedEmoji = "";
let selectedSticker = "";

let currentPhotos = [];
let currentPhotoIndex = 0;

let cameraStream = null;
let mediaRecorder = null;
let recordedChunks = [];
let recordedVoiceFile = null;

let currentResults = [];
let currentResultIndex = 0;
let currentSummary = null;

let editorEntry = null;
let linkSourceEntryId = null;


/* ============================================================
   THEMES  (unchanged — purely visual)
   ============================================================ */

const THEMES = [
  { id: "01", name: "Rose Morning", colors: ["#930500","#95BBEA","#D96A61","#D8E9F8","#FFF8E7"] },
  { id: "02", name: "Lavender Lemon", colors: ["#5D3B78","#E6D6F7","#D5BCEB","#FFF4B3","#FFFBE4"] },
  { id: "03", name: "Soft Ocean", colors: ["#075E5F","#018081","#72C7C2","#E1F9F4","#F4FFFC"] },
  { id: "04", name: "Cherry Sky", colors: ["#8F1520","#C21121","#82C9EA","#B3E6FB","#F7FBFD"] },
  { id: "05", name: "Forest Gold", colors: ["#064A34","#0B6746","#9BCF86","#FFD23F","#FFF8D9"] },
  { id: "06", name: "Blue Butter", colors: ["#426C9D","#78A2D2","#AFCBE8","#FEFFAF","#FFFDE0"] },
  { id: "07", name: "Olive Cream", colors: ["#3F6002","#568203","#A6BD65","#FFF8B9","#FFFDE5"] },
  { id: "08", name: "Citrus", colors: ["#8E3505","#C14A09","#E28A4B","#FFF8D7","#FFFFC5"] },
  { id: "09", name: "Moss", colors: ["#355E3B","#527D58","#9AB99B","#FFFDD0","#FFFEEC"] },
  { id: "10", name: "Indigo Cream", colors: ["#2837A0","#3C4FD1","#8994E6","#FFFDDE","#FFFFF2"] },
  { id: "11", name: "Cobalt Lemon", colors: ["#194B94","#0F52BA","#6895D1","#FFFF99","#FFFFDC"] },
  { id: "12", name: "Deep Teal", colors: ["#004144","#00555A","#4B9290","#FFCA4B","#FFF4C7"] },
  { id: "13", name: "Blue Paper", colors: ["#0F3C65","#244F76","#7192B0","#FFF2BA","#FFFBE1"] },
  { id: "14", name: "Stone Gold", colors: ["#39393F","#55555B","#8C8C80","#F8DE7E","#FFF6C7"] },
  { id: "15", name: "Berry Cream", colors: ["#73152F","#B31C45","#D66D8A","#FFF3D9","#FFFFE8"] },
  { id: "16", name: "Teal Rose", colors: ["#005456","#176E70","#8AB4B4","#E7B6C8","#FFF1F5"] },
  { id: "17", name: "Pink Cloud", colors: ["#9E163E","#C81D4F","#DF6F91","#FFE6EE","#FFF8FA"] },
  { id: "18", name: "Night Sky", colors: ["#5B0015","#80AEE8","#A9C7ED","#F7F2E0","#FFFDF5"] },
  { id: "19", name: "Dusty Rose", colors: ["#9C5968","#E19AA6","#82B0CE","#FAF0EA","#FFF9F6"] },
  { id: "20", name: "Peach Blue", colors: ["#A86F4A","#FFDDA5","#BBDFFF","#DCEEFF","#FFF8EE"] },
  { id: "21", name: "Vintage Rose", colors: ["#64313E","#87505D","#A5BFD0","#C1DBE8","#F4F8FA"] },
  { id: "22", name: "Midnight", colors: ["#212842","#3B4667","#8B9AB8","#F0E7D5","#FFF9ED"] },
  { id: "23", name: "Sage", colors: ["#4E403B","#6B5B54","#9AB9AC","#BAE5D6","#F5FCF8"] },
  { id: "24", name: "Blush Lemon", colors: ["#A86469","#FAFFC7","#FFD1D5","#EAA9B0","#FFF9F2"] },
  { id: "25", name: "Powder Blue", colors: ["#466E9C","#BED9F4","#A8C7E6","#FEFFAF","#FFFFE5"] }
];

function applyTheme(themeId, save = true) {
  const id = String(themeId).padStart(2, "0");
  const theme = THEMES.find(item => item.id === id);
  if (!theme) return;

  document.documentElement.dataset.theme = `theme-${id}`;

  if (save) localStorage.setItem("memorylink:theme", id);

  document.querySelectorAll(".theme-card").forEach(card => {
    card.setAttribute("aria-selected", String(card.dataset.theme === id));
  });
}

function renderThemeGrid() {
  const grid = $("themeGrid");
  if (!grid) return;

  grid.innerHTML = THEMES.map(theme => {
    const swatches = theme.colors.map(color => `<i style="background:${color}"></i>`).join("");
    return `
      <button class="theme-card" type="button" data-theme="${theme.id}" aria-selected="false">
        <span class="theme-name">${escapeHtml(theme.name)}</span>
        <span class="theme-swatches" aria-hidden="true">${swatches}</span>
      </button>
    `;
  }).join("");

  grid.addEventListener("click", event => {
    const card = event.target.closest("[data-theme]");
    if (!card) return;
    applyTheme(card.dataset.theme);
    toast(`${card.querySelector(".theme-name")?.textContent || "Theme"} selected.`);
  });

  applyTheme(localStorage.getItem("memorylink:theme") || "01", false);
}


/* ============================================================
   VIEW NAVIGATION
   ============================================================ */

function setView(viewId) {
  const target = $(viewId);
  if (!target) return;

  document.querySelectorAll(".view").forEach(view => view.classList.remove("active"));
  target.classList.add("active");

  document.querySelectorAll(".tab-btn").forEach(button => {
    button.classList.toggle("active", button.dataset.view === viewId);
  });

  currentView = viewId;

  const titles = {
    captureView: "Capture a memory",
    recallView: "Recall a memory",
    adminView: "System telemetry"
  };

  if ($("pageTitle")) $("pageTitle").textContent = titles[viewId] || "MemoryLink";

  if (viewId === "captureView") window.scrollTo({ top: 0, behavior: "smooth" });
  if (viewId === "recallView") setTimeout(() => $("query")?.focus(), 120);
}

document.querySelectorAll(".tab-btn").forEach(button => {
  button.addEventListener("click", () => setView(button.dataset.view));
});


/* ============================================================
   AUTH
   ============================================================ */

function showApp() {
  $("landingSection")?.classList.add("hidden");
  $("appSection")?.classList.remove("hidden");
  $("logoutBtn")?.classList.remove("hidden");
  $("authStatus").textContent = "Signed in";

  if ($("userEmail")) $("userEmail").textContent = currentUser?.email || "Signed in";

  setView("captureView");
  refreshStorageUsage();
}

function showLogin() {
  $("landingSection")?.classList.remove("hidden");
  $("appSection")?.classList.add("hidden");
  $("logoutBtn")?.classList.add("hidden");
  $("authStatus").textContent = "Not signed in";
}

async function login() {
  const email = $("email")?.value.trim();
  const password = $("password")?.value;

  if (!email || !password) {
    showMessage("authMsg", "Enter your email and password.", "error");
    return;
  }

  $("loginBtn").disabled = true;
  showMessage("authMsg", "Signing in…");

  try {
    const data = await apiFetch("/login", {
      method: "POST",
      auth: false,
      body: { email, password }
    });

    token = data.access_token;
    currentUser = data.user;

    window.MemoryLinkSession?.setToken(token);

    showMessage("authMsg", "Welcome back.", "success");
    showApp();
    toast("Welcome to your memory space.");

  } catch (error) {
    showMessage("authMsg", friendlyError(error, "Invalid email or password."), "error");
  } finally {
    $("loginBtn").disabled = false;
  }
}

async function signup() {
  const email = $("email")?.value.trim();
  const password = $("password")?.value;

  if (!email || !password) {
    showMessage("authMsg", "Enter an email and password first.", "error");
    return;
  }

  $("signupBtn").disabled = true;
  showMessage("authMsg", "Creating your account…");

  try {
    await apiFetch("/signup", {
      method: "POST",
      auth: false,
      body: { email, password }
    });

    showMessage(
      "authMsg",
      "Account created. Sign in above (or confirm your email first, if your Supabase project requires it).",
      "success"
    );

  } catch (error) {
    showMessage("authMsg", friendlyError(error, "Could not create account."), "error");
  } finally {
    $("signupBtn").disabled = false;
  }
}

function logout() {
  token = null;
  currentUser = null;
  currentResults = [];
  currentResultIndex = 0;

  window.MemoryLinkSession?.clear();

  showLogin();
  toast("Signed out.");
}

async function restoreSession() {
  const savedToken = window.MemoryLinkSession?.getToken();
  if (!savedToken) {
    showLogin();
    return;
  }

  token = savedToken;

  try {
    const data = await apiFetch("/me");
    currentUser = { id: data.user_id, email: data.email };
    showApp();
  } catch (error) {
    token = null;
    window.MemoryLinkSession?.clear();
    showLogin();
  }
}

$("authForm")?.addEventListener("submit", event => {
  event.preventDefault();
  login();
});

$("signupBtn")?.addEventListener("click", signup);
$("logoutBtn")?.addEventListener("click", logout);


/* ============================================================
   CAPTURE HELP
   ============================================================ */

$("captureHelpBtn")?.addEventListener("click", () => {
  const help = $("captureHelp");
  if (!help) return;
  const opening = help.classList.contains("hidden");
  help.classList.toggle("hidden", !opening);
  $("captureHelpBtn").setAttribute("aria-expanded", String(opening));
});


/* ============================================================
   DATE / TIMESTAMP
   ============================================================ */

function setCurrentDateTime() {
  if ($("date")) $("date").value = new Date().toISOString().slice(0, 10);
  if ($("timestamp")) $("timestamp").value = localDateTime();
}


/* ============================================================
   MOOD
   ============================================================ */

function selectMood(value) {
  currentMood = value || "";
  if ($("mood")) $("mood").value = currentMood;

  document.querySelectorAll(".mood-option").forEach(button => {
    const selected = button.dataset.value === currentMood;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-checked", String(selected));
  });
}

document.querySelectorAll(".mood-option").forEach(button => {
  button.addEventListener("click", () => selectMood(button.dataset.value));
});


/* ============================================================
   EMOJI / STICKER PICKERS
   ============================================================ */

function turnPickerItemsIntoButtons(container) {
  if (!container) return;
  const existing = container.querySelectorAll("button");
  if (existing.length) return;

  const text = container.textContent.trim();
  container.innerHTML = "";

  text.split(/\s+/).filter(Boolean).forEach(item => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item;
    button.dataset.value = item;
    button.setAttribute("aria-label", `Select ${item}`);
    container.appendChild(button);
  });
}

function bindPicker(containerId, type) {
  const container = $(containerId);
  if (!container) return;

  turnPickerItemsIntoButtons(container);

  container.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;

    const value = button.dataset.value || button.textContent;

    container.querySelectorAll("button").forEach(item => {
      item.classList.toggle("selected", item === button);
    });

    if (type === "emoji") {
      selectedEmoji = value;
      if ($("selectedEmoji")) $("selectedEmoji").value = value;
    }

    if (type === "sticker") {
      selectedSticker = value;
      if ($("selectedSticker")) $("selectedSticker").value = value;
    }

    toast(`${type === "emoji" ? "Emoji" : "Sticker"} selected.`);
  });
}

bindPicker("emojiPicker", "emoji");
bindPicker("stickerPicker", "sticker");

$("emojiTab")?.addEventListener("click", () => {
  $("emojiTab")?.classList.add("active");
  $("stickerTab")?.classList.remove("active");
  $("emojiPicker")?.classList.remove("hidden");
  $("stickerPicker")?.classList.add("hidden");
  $("emojiTab")?.setAttribute("aria-selected", "true");
  $("stickerTab")?.setAttribute("aria-selected", "false");
});

$("stickerTab")?.addEventListener("click", () => {
  $("stickerTab")?.classList.add("active");
  $("emojiTab")?.classList.remove("active");
  $("stickerPicker")?.classList.remove("hidden");
  $("emojiPicker")?.classList.add("hidden");
  $("stickerTab")?.setAttribute("aria-selected", "true");
  $("emojiTab")?.setAttribute("aria-selected", "false");
});


/* ============================================================
   PHOTOS
   ------------------------------------------------------------
   NOTE: the backend schema stores a single photo_url per
   entry. The gallery UI still supports multiple local
   previews, but only the FIRST photo is uploaded when the
   memory is saved. Extend the backend to a photos[] table if
   you want more than one photo per memory persisted.
   ============================================================ */

function renderPhotos() {
  const gallery = $("photoGallery");
  if (!gallery) return;

  if (!currentPhotos.length) {
    gallery.innerHTML = `<div class="media-empty">No photo attached yet.</div>`;
    $("photoPosition").textContent = "0 photos";
    $("deletePhotoBtn").disabled = true;
    $("openPhotoViewerBtn").disabled = true;
    $("prevPhotoBtn").disabled = true;
    $("nextPhotoBtn").disabled = true;
    return;
  }

  gallery.innerHTML = currentPhotos.map((photo, index) => `
    <div class="photo-item ${index === currentPhotoIndex ? "active" : ""}">
      <img src="${escapeHtml(photo.url)}" alt="Memory photo ${index + 1}">
      <button class="photo-select-overlay" type="button" data-photo-index="${index}" aria-label="Select photo ${index + 1}"></button>
    </div>
  `).join("");

  $("photoPosition").textContent = `${currentPhotoIndex + 1} of ${currentPhotos.length}`;
  $("deletePhotoBtn").disabled = false;
  $("openPhotoViewerBtn").disabled = false;
  $("prevPhotoBtn").disabled = currentPhotoIndex === 0;
  $("nextPhotoBtn").disabled = currentPhotoIndex === currentPhotos.length - 1;
}

function addPhoto(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    toast("Please choose an image.");
    return;
  }

  const url = URL.createObjectURL(file);
  currentPhotos.push({ file, url });
  currentPhotoIndex = currentPhotos.length - 1;
  renderPhotos();
  toast("Photo added.");
}

$("photo")?.addEventListener("change", event => {
  if (event.target.dataset.replace === "true") return;
  Array.from(event.target.files || []).forEach(addPhoto);
  event.target.value = "";
});

$("replacePhotoBtn")?.addEventListener("click", () => {
  if (!$("photo")) return;
  $("photo").dataset.replace = "true";
  $("photo").click();
});

$("photo")?.addEventListener("change", event => {
  if (event.target.dataset.replace !== "true") return;

  const file = event.target.files?.[0];
  event.target.dataset.replace = "false";
  if (!file) return;

  if (currentPhotos.length) {
    const old = currentPhotos[currentPhotoIndex];
    if (old?.url?.startsWith("blob:")) URL.revokeObjectURL(old.url);
    currentPhotos[currentPhotoIndex] = { file, url: URL.createObjectURL(file) };
  } else {
    addPhoto(file);
  }

  renderPhotos();
});

$("deletePhotoBtn")?.addEventListener("click", () => {
  if (!currentPhotos.length) return;

  const photo = currentPhotos[currentPhotoIndex];
  if (photo?.url?.startsWith("blob:")) URL.revokeObjectURL(photo.url);

  currentPhotos.splice(currentPhotoIndex, 1);
  currentPhotoIndex = Math.max(0, Math.min(currentPhotoIndex, currentPhotos.length - 1));

  renderPhotos();
  toast("Photo removed.");
});

$("prevPhotoBtn")?.addEventListener("click", () => {
  if (currentPhotoIndex > 0) {
    currentPhotoIndex--;
    renderPhotos();
  }
});

$("nextPhotoBtn")?.addEventListener("click", () => {
  if (currentPhotoIndex < currentPhotos.length - 1) {
    currentPhotoIndex++;
    renderPhotos();
  }
});

$("photoGallery")?.addEventListener("click", event => {
  const button = event.target.closest("[data-photo-index]");
  if (!button) return;
  currentPhotoIndex = Number(button.dataset.photoIndex);
  renderPhotos();
});


/* ============================================================
   PHOTO VIEWER
   ============================================================ */

function openPhotoViewer() {
  if (!currentPhotos.length) return;
  const photo = currentPhotos[currentPhotoIndex];
  if (!photo) return;
  $("photoViewerImage").src = photo.url;
  $("photoViewerModal")?.classList.remove("hidden");
}

function closePhotoViewer() {
  $("photoViewerModal")?.classList.add("hidden");
}

$("openPhotoViewerBtn")?.addEventListener("click", openPhotoViewer);
$("closePhotoViewerBtn")?.addEventListener("click", closePhotoViewer);


/* ============================================================
   CAMERA
   ============================================================ */

async function openCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast("Camera is not supported here.");
    return;
  }

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false
    });

    $("cameraVideo").srcObject = cameraStream;
    $("cameraModal")?.classList.remove("hidden");
  } catch (error) {
    toast("Camera access was unavailable.");
  }
}

function closeCamera() {
  if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
  cameraStream = null;
  if ($("cameraVideo")) $("cameraVideo").srcObject = null;
  $("cameraModal")?.classList.add("hidden");
}

function takePhoto() {
  const video = $("cameraVideo");
  if (!video || !video.videoWidth) {
    toast("Camera is not ready yet.");
    return;
  }

  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;

  const context = canvas.getContext("2d");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);

  canvas.toBlob(blob => {
    if (!blob) return;
    const file = new File([blob], "memory-camera.jpg", { type: "image/jpeg" });
    addPhoto(file);
    closeCamera();
  }, "image/jpeg", .9);
}

$("cameraBtn")?.addEventListener("click", openCamera);
$("closeCameraBtn")?.addEventListener("click", closeCamera);
$("cancelCameraBtn")?.addEventListener("click", closeCamera);
$("takePhotoBtn")?.addEventListener("click", takePhoto);


/* ============================================================
   VOICE
   ============================================================ */

function updateVoiceUI() {
  const audio = $("voicePreview");
  const file = recordedVoiceFile || $("voice")?.files?.[0];
  if (!audio) return;

  if (!file) {
    audio.classList.add("hidden");
    audio.removeAttribute("src");
    $("voiceEmpty")?.classList.remove("hidden");
    $("playVoiceBtn").disabled = true;
    $("pauseVoiceBtn").disabled = true;
    $("deleteVoiceBtn").disabled = true;
    return;
  }

  const url = URL.createObjectURL(file);
  audio.src = url;
  audio.classList.remove("hidden");
  $("voiceEmpty")?.classList.add("hidden");
  $("playVoiceBtn").disabled = false;
  $("pauseVoiceBtn").disabled = false;
  $("deleteVoiceBtn").disabled = false;
}

$("voice")?.addEventListener("change", () => {
  recordedVoiceFile = null;
  updateVoiceUI();
  toast("Voice note attached.");
});

$("playVoiceBtn")?.addEventListener("click", () => $("voicePreview")?.play());
$("pauseVoiceBtn")?.addEventListener("click", () => $("voicePreview")?.pause());

$("deleteVoiceBtn")?.addEventListener("click", () => {
  recordedVoiceFile = null;
  if ($("voice")) $("voice").value = "";
  updateVoiceUI();
  toast("Voice note removed.");
});

async function toggleRecording() {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    mediaRecorder.stop();
    return;
  }

  if (!navigator.mediaDevices || !window.MediaRecorder) {
    toast("Voice recording is not supported.");
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream);

    mediaRecorder.addEventListener("dataavailable", event => {
      if (event.data && event.data.size) recordedChunks.push(event.data);
    });

    mediaRecorder.addEventListener("stop", () => {
      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      recordedVoiceFile = new File([blob], "memory-voice.webm", { type: blob.type });

      stream.getTracks().forEach(track => track.stop());

      $("recordingState").textContent = "Voice attached";
      $("recordVoiceBtn").textContent = "Record again";

      updateVoiceUI();
    });

    mediaRecorder.start();
    $("recordVoiceBtn").textContent = "Stop recording";
    $("recordingState").textContent = "Recording…";

  } catch (error) {
    toast("Microphone access was unavailable.");
  }
}

$("recordVoiceBtn")?.addEventListener("click", toggleRecording);


/* ============================================================
   CAPTURE SAVE — LIVE BACKEND
   ============================================================ */

function resetCaptureForm() {
  $("memoryForm")?.reset();
  setCurrentDateTime();
  selectMood("");
  selectedEmoji = "";
  selectedSticker = "";
  if ($("selectedEmoji")) $("selectedEmoji").value = "";
  if ($("selectedSticker")) $("selectedSticker").value = "";
  document.querySelectorAll("#emojiPicker button, #stickerPicker button").forEach(b => b.classList.remove("selected"));

  currentPhotos.forEach(p => { if (p.url?.startsWith("blob:")) URL.revokeObjectURL(p.url); });
  currentPhotos = [];
  currentPhotoIndex = 0;
  renderPhotos();

  recordedVoiceFile = null;
  if ($("voice")) $("voice").value = "";
  updateVoiceUI();
}

$("memoryForm")?.addEventListener("submit", async event => {
  event.preventDefault();

  if (!token) {
    showMessage("entryMsg", "Sign in first.", "error");
    return;
  }

  const story = $("story")?.value.trim();

  if (!story) {
    showMessage("entryMsg", "Write a little of what happened first.", "error");
    $("story")?.focus();
    return;
  }

  const saveBtn = $("saveMemoryBtn");
  saveBtn.disabled = true;
  showMessage("entryMsg", "Saving your memory…");

  const payload = {
    date: $("date")?.value || new Date().toISOString().slice(0, 10),
    story,
    title: $("memoryTitle")?.value.trim() || null,
    timestamp: $("timestamp")?.value || null,
    mood: currentMood || null,
    context: $("locationContext")?.value.trim() || null,
    location: $("locationContext")?.value.trim() || null,
    people: splitList($("people")?.value),
    keywords: splitList($("keywords")?.value),
    tags: [],
    emojis: selectedEmoji ? [selectedEmoji] : [],
    stickers: selectedSticker ? [selectedSticker] : []
  };

  try {
    const created = await apiFetch("/entries", { method: "POST", body: payload });
    const entryId = created.entry.id;

    if (currentPhotos.length) {
      const form = new FormData();
      form.append("file", currentPhotos[0].file);
      await apiFetch(`/entries/${entryId}/upload-photo`, { method: "POST", body: form, isForm: true });
    }

    const voiceFile = recordedVoiceFile || $("voice")?.files?.[0];
    if (voiceFile) {
      const form = new FormData();
      form.append("file", voiceFile);
      await apiFetch(`/entries/${entryId}/upload-voice`, { method: "POST", body: form, isForm: true });
    }

    showMessage("entryMsg", "Memory saved.", "success");
    toast("Memory saved to your second brain.");

    resetCaptureForm();
    refreshStorageUsage();

  } catch (error) {
    showMessage("entryMsg", friendlyError(error, "Could not save this memory."), "error");
  } finally {
    saveBtn.disabled = false;
  }
});


/* ============================================================
   RECALL — LIVE SEARCH
   ============================================================ */

async function fetchLinkedMemories(entryId) {
  try {
    const data = await apiFetch(`/entries/${entryId}/links`);
    return data.links || [];
  } catch (error) {
    return [];
  }
}

function entryMoodEmoji(mood) {
  const map = {
    happy: "😊", sad: "😢", angry: "😡", calm: "😌",
    excited: "😍", neutral: "😐", anxious: "😰", loved: "❤️"
  };
  return map[mood] || "";
}

async function renderResults() {
  const container = $("searchResults");
  if (!container) return;

  const count = currentResults.length;

  if (!count) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-art">
          <svg viewBox="0 0 160 120" fill="none">
            <path d="M34 75C26 54 41 32 63 31C83 30 95 43 97 59C119 55 136 68 135 87C134 104 120 112 101 111H59C43 111 34 99 34 75Z" fill="var(--surface)" stroke="var(--ink)" stroke-width="5"/>
            <circle cx="63" cy="63" r="17" fill="var(--illustration-main)" stroke="var(--ink)" stroke-width="4"/>
            <path d="M76 76L96 96" stroke="var(--ink)" stroke-width="6" stroke-linecap="round"/>
          </svg>
        </div>
        <strong>Describe a memory.</strong>
        <span>Try a person, place, feeling, object, event or fragment of the story.</span>
      </div>
    `;
    $("resultNavigation")?.classList.add("hidden");
    return;
  }

  const entry = currentResults[currentResultIndex];
  const people = (entry.people || []).join(", ");
  const media = entry.photo_url
    ? `<img class="result-media" src="${escapeHtml(entry.photo_url)}" alt="Memory photo">`
    : "";
  const voice = entry.voice_note_url
    ? `<audio class="voice-preview" controls src="${escapeHtml(entry.voice_note_url)}"></audio>`
    : "";

  container.innerHTML = `
    <article class="result-card" data-entry-id="${escapeHtml(entry.id)}">

      <div class="result-meta">
        <span>${escapeHtml(entry.date || "")}</span>
        ${entry.similarity !== undefined ? `<span class="match-tag">${Math.round((entry.similarity > 1 ? entry.similarity : entry.similarity * 100))}% match</span>` : ""}
      </div>

      <h3 class="result-title">${escapeHtml(entry.title || "Untitled memory")}</h3>

      <div class="result-story">${escapeHtml(entry.story || "")}</div>

      ${media}
      ${voice}

      ${entry.mood ? `<div class="memory-mood">${entryMoodEmoji(entry.mood)} ${escapeHtml(entry.mood)}</div>` : ""}
      ${people ? `<div class="memory-people">With: ${escapeHtml(people)}</div>` : ""}
      ${(entry.context || entry.location) ? `<div class="memory-context">${escapeHtml(entry.context || entry.location)}</div>` : ""}
      ${(entry.tags && entry.tags.length) ? `<div class="memory-tags">${entry.tags.map(t => escapeHtml(t)).join(" · ")}</div>` : ""}

      ${currentSummary && currentResultIndex === 0 ? `<div class="memory-summary">${escapeHtml(currentSummary)}</div>` : ""}

      <div class="linked-section">
        <h4>Linked Memories</h4>
        <div class="linked-memories" id="linkedMemoriesArea">
          <span class="msg">Loading linked memories…</span>
        </div>
      </div>

      <div class="result-actions">
        <button class="ml-btn secondary" type="button" data-action="edit">Edit</button>
        <button class="ml-btn ghost" type="button" data-action="link">Link Memory</button>
        <button class="ml-btn danger" type="button" data-action="delete">Delete</button>
      </div>

    </article>
  `;

  $("resultNavigation")?.classList.remove("hidden");
  updateResultNavigation();

  const linked = await fetchLinkedMemories(entry.id);
  const linkedArea = $("linkedMemoriesArea");

  if (linkedArea) {
    linkedArea.innerHTML = linked.length
      ? linked.map(item => `
          <button type="button" class="linked-memory" data-linked-id="${escapeHtml(item.id)}">
            <strong>${escapeHtml(item.title || "Untitled memory")}</strong>
            <span>${escapeHtml(item.date || "")}</span>
          </button>
        `).join("")
      : `<span class="msg">No linked memories yet.</span>`;
  }
}

$("searchResults")?.addEventListener("click", async event => {
  const actionBtn = event.target.closest("[data-action]");
  const linkedBtn = event.target.closest("[data-linked-id]");

  if (linkedBtn) {
    const targetId = linkedBtn.dataset.linkedId;
    const idx = currentResults.findIndex(r => r.id === targetId);
    if (idx >= 0) {
      currentResultIndex = idx;
      renderResults();
    }
    return;
  }

  if (!actionBtn) return;

  const card = actionBtn.closest("[data-entry-id]");
  const entryId = card?.dataset.entryId;
  const entry = currentResults.find(r => r.id === entryId);
  if (!entry) return;

  if (actionBtn.dataset.action === "edit") {
    openEditor(entry);
  }

  if (actionBtn.dataset.action === "link") {
    openLinkModal(entryId);
  }

  if (actionBtn.dataset.action === "delete") {
    if (!confirm("Delete this memory permanently?")) return;

    try {
      await apiFetch(`/entries/${entryId}`, { method: "DELETE" });
      currentResults = currentResults.filter(r => r.id !== entryId);
      currentResultIndex = Math.max(0, Math.min(currentResultIndex, currentResults.length - 1));
      renderResults();
      toast("Memory deleted.");
      refreshStorageUsage();
    } catch (error) {
      toast(friendlyError(error, "Could not delete this memory."));
    }
  }
});

async function performSearch() {
  const query = $("query")?.value.trim();

  if (!token) {
    toast("Sign in first.");
    return;
  }

  if (!query) {
    toast("Describe something you remember.");
    $("query")?.focus();
    return;
  }

  const searchBtn = $("searchBtn");
  searchBtn.disabled = true;

  try {
    const data = await apiFetch(`/search?query=${encodeURIComponent(query)}`);
    currentResults = data.results || [];
    currentSummary = data.summary || null;
    currentResultIndex = 0;

    if (!currentResults.length) {
      toast("No memories matched yet.");
    }

    renderResults();

  } catch (error) {
    toast(friendlyError(error, "Search failed."));
  } finally {
    searchBtn.disabled = false;
  }
}

$("searchBtn")?.addEventListener("click", performSearch);

$("query")?.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    performSearch();
  }
});


/* ============================================================
   RESULT NAVIGATION
   ============================================================ */

function updateResultNavigation() {
  const count = currentResults.length;
  $("resultCounter").textContent = `${count ? currentResultIndex + 1 : 0} / ${count}`;
  $("prevResultBtn").disabled = currentResultIndex <= 0;
  $("nextResultBtn").disabled = currentResultIndex >= count - 1;
}

$("prevResultBtn")?.addEventListener("click", () => {
  if (currentResultIndex > 0) {
    currentResultIndex--;
    renderResults();
  }
});

$("nextResultBtn")?.addEventListener("click", () => {
  if (currentResultIndex < currentResults.length - 1) {
    currentResultIndex++;
    renderResults();
  }
});


/* ============================================================
   LINK MEMORY MODAL — LIVE
   ============================================================ */

function openLinkModal(sourceEntryId) {
  linkSourceEntryId = sourceEntryId;

  $("linkModal")?.classList.remove("hidden");
  if ($("linkQuery")) $("linkQuery").value = "";
  if ($("linkResults")) $("linkResults").innerHTML = "";

  setTimeout(() => $("linkQuery")?.focus(), 100);
}

function closeLinkModal() {
  $("linkModal")?.classList.add("hidden");
  linkSourceEntryId = null;
}

async function renderLinkPreview() {
  const query = $("linkQuery")?.value.trim();
  const results = $("linkResults");
  if (!results) return;

  if (!query) {
    results.innerHTML = "";
    return;
  }

  results.innerHTML = `<span class="msg">Searching…</span>`;

  try {
    const data = await apiFetch(`/search?query=${encodeURIComponent(query)}`);
    const matches = (data.results || []).filter(r => r.id !== linkSourceEntryId);

    if (!matches.length) {
      results.innerHTML = `<span class="msg">No matches found.</span>`;
      return;
    }

    results.innerHTML = matches.map(entry => `
      <button type="button" class="link-target" data-target-id="${escapeHtml(entry.id)}">
        ✦ ${escapeHtml(entry.title || "Untitled memory")} — ${escapeHtml(entry.date || "")}
      </button>
    `).join("");

  } catch (error) {
    results.innerHTML = `<span class="msg error">${escapeHtml(friendlyError(error, "Search failed."))}</span>`;
  }
}

$("linkQuery")?.addEventListener("input", debounce(renderLinkPreview, 250));

$("linkResults")?.addEventListener("click", async event => {
  const button = event.target.closest("[data-target-id]");
  if (!button || !linkSourceEntryId) return;

  try {
    await apiFetch(`/entries/${linkSourceEntryId}/link`, {
      method: "POST",
      body: { target_entry_id: button.dataset.targetId }
    });

    toast("Memories linked.");
    closeLinkModal();

    if (currentView === "recallView") renderResults();

  } catch (error) {
    toast(friendlyError(error, "Could not link these memories."));
  }
});

$("closeLinkBtn")?.addEventListener("click", event => {
  event.preventDefault();
  event.stopPropagation();
  closeLinkModal();
});

$("cancelLinkBtn")?.addEventListener("click", event => {
  event.preventDefault();
  event.stopPropagation();
  closeLinkModal();
});

$("linkModal")?.addEventListener("click", event => {
  if (event.target === $("linkModal")) closeLinkModal();
});


/* ============================================================
   EDIT MEMORY MODAL — LIVE
   ============================================================ */

// Reusable hidden inputs for editor media (index.html doesn't
// define dedicated inputs for these buttons).
const editPhotoInput = document.createElement("input");
editPhotoInput.type = "file";
editPhotoInput.accept = "image/*";
editPhotoInput.className = "visually-hidden";
document.body.appendChild(editPhotoInput);

const editVoiceInput = document.createElement("input");
editVoiceInput.type = "file";
editVoiceInput.accept = "audio/*";
editVoiceInput.className = "visually-hidden";
document.body.appendChild(editVoiceInput);

function renderEditPhoto(entry) {
  const gallery = $("editPhotoGallery");
  if (!gallery) return;

  gallery.innerHTML = entry.photo_url
    ? `<div class="photo-item active"><img src="${escapeHtml(entry.photo_url)}" alt="Memory photo"></div>`
    : `<div class="media-empty">No photo attached.</div>`;
}

function renderEditVoice(entry) {
  const area = $("editVoiceArea");
  if (!area) return;

  area.innerHTML = entry.voice_note_url
    ? `<audio class="voice-preview" controls src="${escapeHtml(entry.voice_note_url)}"></audio>`
    : `<div class="media-empty">No voice note attached.</div>`;
}

async function renderEditLinkedMemories(entryId) {
  const area = $("editLinkedMemories");
  if (!area) return;

  const linked = await fetchLinkedMemories(entryId);

  area.innerHTML = linked.length
    ? linked.map(item => `<span class="msg">✦ ${escapeHtml(item.title || "Untitled memory")}</span>`).join("<br>")
    : `<span class="msg">No linked memories yet.</span>`;
}

function openEditor(entry) {
  editorEntry = entry;

  $("editMemoryTitle").value = entry.title || "";
  $("editTimestamp").value = entry.timestamp ? localDateTime(entry.timestamp) : "";
  $("editContent").value = entry.story || "";
  $("editMood").value = entry.mood || "";
  $("editPeople").value = (entry.people || []).join(", ");
  $("editContext").value = entry.context || entry.location || "";
  $("editTags").value = (entry.tags || []).join(", ");

  renderEditPhoto(entry);
  renderEditVoice(entry);
  renderEditLinkedMemories(entry.id);

  $("memoryEditor")?.classList.remove("hidden");
}

function closeEditor() {
  editorEntry = null;
  $("memoryEditor")?.classList.add("hidden");
}

$("closeMemoryEditorBtn")?.addEventListener("click", event => {
  event.preventDefault();
  closeEditor();
});

$("cancelMemoryEditBtn")?.addEventListener("click", event => {
  event.preventDefault();
  closeEditor();
});

$("saveMemoryChangesBtn")?.addEventListener("click", async () => {
  if (!editorEntry) return;

  const payload = {
    title: $("editMemoryTitle").value.trim() || null,
    story: $("editContent").value.trim() || null,
    timestamp: $("editTimestamp").value || null,
    mood: $("editMood").value || null,
    context: $("editContext").value.trim() || null,
    location: $("editContext").value.trim() || null,
    tags: splitList($("editTags").value)
  };

  const peopleValue = $("editPeople").value.trim();
  if (peopleValue) payload.people = splitList(peopleValue);

  try {
    await apiFetch(`/entries/${editorEntry.id}`, { method: "PATCH", body: payload });

    toast("Memory updated.");
    closeEditor();

    if (currentView === "recallView" && $("query")?.value.trim()) {
      performSearch();
    }

  } catch (error) {
    toast(friendlyError(error, "Could not save changes."));
  }
});

$("memoryEditor")?.addEventListener("click", event => {
  if (event.target === $("memoryEditor")) closeEditor();
});

$("editAddPhotoBtn")?.addEventListener("click", () => editPhotoInput.click());
$("editReplacePhotoBtn")?.addEventListener("click", () => editPhotoInput.click());

editPhotoInput.addEventListener("change", async () => {
  const file = editPhotoInput.files?.[0];
  editPhotoInput.value = "";
  if (!file || !editorEntry) return;

  try {
    const form = new FormData();
    form.append("file", file);
    const data = await apiFetch(`/entries/${editorEntry.id}/upload-photo`, { method: "POST", body: form, isForm: true });
    editorEntry.photo_url = data.photo_url;
    renderEditPhoto(editorEntry);
    toast("Photo updated.");
    refreshStorageUsage();
  } catch (error) {
    toast(friendlyError(error, "Could not upload photo."));
  }
});

$("editDeletePhotoBtn")?.addEventListener("click", async () => {
  if (!editorEntry) return;

  try {
    await apiFetch(`/entries/${editorEntry.id}/photo`, { method: "DELETE" });
    editorEntry.photo_url = null;
    renderEditPhoto(editorEntry);
    toast("Photo removed.");
    refreshStorageUsage();
  } catch (error) {
    toast(friendlyError(error, "Could not remove photo."));
  }
});

$("editReorderPhotoBtn")?.addEventListener("click", () => {
  toast("Only one photo per memory is supported right now.");
});

$("editAddVoiceBtn")?.addEventListener("click", () => editVoiceInput.click());
$("editReplaceVoiceBtn")?.addEventListener("click", () => editVoiceInput.click());

editVoiceInput.addEventListener("change", async () => {
  const file = editVoiceInput.files?.[0];
  editVoiceInput.value = "";
  if (!file || !editorEntry) return;

  try {
    const form = new FormData();
    form.append("file", file);
    const data = await apiFetch(`/entries/${editorEntry.id}/upload-voice`, { method: "POST", body: form, isForm: true });
    editorEntry.voice_note_url = data.voice_note_url;
    renderEditVoice(editorEntry);
    toast("Voice note updated.");
    refreshStorageUsage();
  } catch (error) {
    toast(friendlyError(error, "Could not upload voice note."));
  }
});

$("editDeleteVoiceBtn")?.addEventListener("click", async () => {
  if (!editorEntry) return;

  try {
    await apiFetch(`/entries/${editorEntry.id}/voice`, { method: "DELETE" });
    editorEntry.voice_note_url = null;
    renderEditVoice(editorEntry);
    toast("Voice note removed.");
    refreshStorageUsage();
  } catch (error) {
    toast(friendlyError(error, "Could not remove voice note."));
  }
});

$("editLinkMemoryBtn")?.addEventListener("click", () => {
  if (!editorEntry) return;
  const entryId = editorEntry.id;
  closeEditor();
  openLinkModal(entryId);
});


/* ============================================================
   DELETE ACCOUNT MODAL — LIVE
   ============================================================ */

function openDeleteModal() {
  $("deleteModal")?.classList.remove("hidden");
}

function closeDeleteModal() {
  $("deleteModal")?.classList.add("hidden");
  if ($("deleteConfirm")) $("deleteConfirm").value = "";
}

$("deleteAccountBtn")?.addEventListener("click", openDeleteModal);
$("closeDeleteBtn")?.addEventListener("click", closeDeleteModal);
$("cancelDeleteBtn")?.addEventListener("click", closeDeleteModal);

$("deleteModal")?.addEventListener("click", event => {
  if (event.target === $("deleteModal")) closeDeleteModal();
});

$("confirmDeleteBtn")?.addEventListener("click", async () => {
  const value = $("deleteConfirm")?.value.trim();

  if (value !== "DELETE") {
    toast("Type DELETE to confirm.");
    return;
  }

  try {
    await apiFetch("/account", { method: "DELETE" });
    closeDeleteModal();
    toast("Account deleted.");
    logout();
  } catch (error) {
    toast(friendlyError(error, "Could not delete account."));
  }
});


/* ============================================================
   THEMES MODAL
   ============================================================ */

$("themeBtn")?.addEventListener("click", () => $("themeModal")?.classList.remove("hidden"));
$("closeThemeBtn")?.addEventListener("click", () => $("themeModal")?.classList.add("hidden"));

$("themeModal")?.addEventListener("click", event => {
  if (event.target === $("themeModal")) $("themeModal").classList.add("hidden");
});


/* ============================================================
   ADMIN (disabled server-side until an admin policy exists)
   ============================================================ */

$("adminRefreshBtn")?.addEventListener("click", async () => {
  const content = $("adminContent");
  if (!content) return;

  content.innerHTML = `<span class="msg">Loading…</span>`;

  try {
    const data = await apiFetch("/admin/telemetry");
    content.innerHTML = `<pre>${escapeHtml(JSON.stringify(data, null, 2))}</pre>`;
  } catch (error) {
    content.innerHTML = `<span class="msg error">${escapeHtml(friendlyError(error, "Admin telemetry is not available."))}</span>`;
  }
});


/* ============================================================
   ESCAPE KEY
   ============================================================ */

document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;

  closeCamera();
  closePhotoViewer();
  closeLinkModal();
  closeEditor();
  closeDeleteModal();
  $("themeModal")?.classList.add("hidden");
});


/* ============================================================
   BACKDROP SCROLL SAFETY
   ============================================================ */

document.querySelectorAll(".modal-backdrop").forEach(backdrop => {
  backdrop.addEventListener("wheel", event => event.stopPropagation(), { passive: true });
});


/* ============================================================
   STORAGE USAGE — LIVE
   ============================================================ */

function updateStoragePreview(percent = 0, detail = "") {
  const safePercent = Math.max(0, Math.min(100, Number(percent) || 0));

  if ($("storageFill")) $("storageFill").style.width = `${safePercent}%`;
  if ($("storagePercent")) $("storagePercent").textContent = `${safePercent}%`;
  if ($("storageDetail")) {
    $("storageDetail").textContent = detail || `${safePercent}% of your memory space used`;
  }
}

async function refreshStorageUsage() {
  if (!token) return;

  try {
    const data = await apiFetch("/storage-usage");

    if (data.status === "success") {
      updateStoragePreview(
        data.percent_used,
        `${data.used_mb} MB of ${data.limit_mb} MB used`
      );
    }
  } catch (error) {
    // Storage usage is a nice-to-have; fail silently.
  }
}


/* ============================================================
   INITIALIZATION
   ============================================================ */

function init() {
  renderThemeGrid();
  setCurrentDateTime();
  renderPhotos();
  updateVoiceUI();
  selectMood("");
  restoreSession();
}

init();


/* ============================================================
   GLOBALS
   ============================================================ */

window.login = login;
window.signup = signup;
window.setView = setView;
window.openLinkModal = openLinkModal;
window.closeLinkModal = closeLinkModal;
window.openEditor = openEditor;
window.closeEditor = closeEditor;
window.openCamera = openCamera;
window.closeCamera = closeCamera;
window.takePhoto = takePhoto;
window.applyTheme = applyTheme;