const SYSTEM_PROMPT =
  "You are a veterinary anatomy tutor. Identify the bone in this photo. Reply ONLY with JSON: found (true/false), bone, animal (likely species or 'unclear'), confidence (0-100), position (axial or appendicular, region, which end is which), connects (neighbouring bones and joints), function (1 short sentence), tip (how to tell it apart from similar bones). If there is no bone, set found to false.";

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    found: { type: "BOOLEAN" },
    bone: { type: "STRING" },
    animal: { type: "STRING" },
    confidence: { type: "INTEGER" },
    position: { type: "STRING" },
    connects: { type: "STRING" },
    function: { type: "STRING" },
    tip: { type: "STRING" }
  },
  required: [
    "found",
    "bone",
    "animal",
    "confidence",
    "position",
    "connects",
    "function",
    "tip"
  ]
};

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Server is missing GEMINI_API_KEY environment variable."
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: "Invalid JSON request body." });
    }
  }

  const rawImage = body?.image;
  if (!rawImage || typeof rawImage !== "string") {
    return res.status(400).json({ error: "Missing base64 JPEG image." });
  }

  const base64Data = rawImage.replace(/^data:image\/\w+;base64,/, "");
  if (base64Data.length > 6_000_000) {
    return res.status(413).json({ error: "Image payload too large." });
  }

  const model = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  try {
    const geminiRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: SYSTEM_PROMPT },
              {
                inlineData: {
                  mimeType: "image/jpeg",
                  data: base64Data
                }
              }
            ]
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: RESPONSE_SCHEMA,
          thinkingConfig: {
            thinkingLevel: "LOW"
          }
        }
      })
    });

    if (geminiRes.status === 429) {
      return res.status(429).json({
        error: "Rate limit reached. Please wait a moment.",
        retryAfter: 10
      });
    }

    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => "");
      console.error("Gemini API error:", geminiRes.status, errText);
      return res.status(geminiRes.status >= 500 ? 502 : geminiRes.status).json({
        error: "Could not reach the bone identification service."
      });
    }

    const geminiJson = await geminiRes.json();
    const textPart = geminiJson?.candidates?.[0]?.content?.parts?.find(
      (p) => typeof p.text === "string"
    )?.text;

    if (!textPart) {
      return res.status(502).json({
        error: "Empty response from AI model."
      });
    }

    const parsed = JSON.parse(textPart);
    const confidence = Number.isFinite(Number(parsed.confidence))
      ? Math.max(0, Math.min(100, Math.round(Number(parsed.confidence))))
      : 0;

    return res.status(200).json({
      found: Boolean(parsed.found),
      bone: String(parsed.bone || "").trim(),
      animal: String(parsed.animal || "unclear").trim() || "unclear",
      confidence,
      position: String(parsed.position || "").trim(),
      connects: String(parsed.connects || "").trim(),
      function: String(parsed.function || "").trim(),
      tip: String(parsed.tip || "").trim()
    });
  } catch (err) {
    console.error("Identify handler error:", err);
    return res.status(500).json({
      error: "Unexpected server error while identifying bone."
    });
  }
}<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover"
    />
    <meta name="theme-color" content="#1b6b4a" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <title>Vet Bone Scanner</title>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" type="image/svg+xml" href="/icons/icon.svg" />
    <link rel="apple-touch-icon" href="/icons/icon.svg" />
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <main class="app-shell">
      <!-- Live Camera & Freeze Layer -->
      <video id="cameraVideo" autoplay playsinline muted></video>
      <canvas id="freezeCanvas" class="hidden" aria-hidden="true"></canvas>

      <!-- Subtle vignette for readable HUD -->
      <div class="camera-scrim" aria-hidden="true"></div>

      <!-- Top Header HUD -->
      <header class="top-hud">
        <div class="brand-pill">
          <span class="brand-emoji" aria-hidden="true">🦴</span>
          <span class="brand-title">Vet Bone Scanner</span>
        </div>

        <div class="hud-actions">
          <div class="scans-pill" id="scansPill" aria-live="polite">
            <span class="scans-label">Scans</span>
            <strong id="scansCount">0</strong>
          </div>
          <button
            type="button"
            id="historyBtn"
            class="icon-pill-btn"
            aria-label="Open recent bones list"
          >
            <span>Recent</span>
            <span class="history-badge" id="historyCount">0</span>
          </button>
        </div>
      </header>

      <!-- Offline / Error / Rate-Limit Banner -->
      <div id="statusBanner" class="status-banner hidden" role="status" aria-live="polite"></div>

      <!-- Center Scanning Reticle & Floating Label -->
      <section class="scanner-stage" aria-label="Live bone scanner">
        <div id="scanFrame" class="scan-frame is-pulsing">
          <span class="corner tl"></span>
          <span class="corner tr"></span>
          <span class="corner bl"></span>
          <span class="corner br"></span>
        </div>

        <!-- Prompt when nothing is detected -->
        <div id="promptPill" class="prompt-pill">
          <span class="pulse-dot" aria-hidden="true"></span>
          <span id="promptText">Point at a bone...</span>
        </div>

        <!-- Pokémon Go-style Floating Bone Label -->
        <button
          type="button"
          id="boneOverlay"
          class="bone-overlay hidden"
          aria-label="Bone detected. Tap for anatomy details."
        >
          <div class="overlay-top-row">
            <span id="overlaySpecies" class="species-chip">Species</span>
            <span id="overlayConfidenceText" class="confidence-pct">0%</span>
          </div>
          <div id="overlayBoneName" class="overlay-bone-name">Femur</div>
          <div class="confidence-track" aria-hidden="true">
            <div id="overlayConfidenceBar" class="confidence-fill"></div>
          </div>
          <div class="overlay-tap-hint">Tap for anatomy card ↑</div>
        </button>
      </section>

      <!-- Camera Permission / Hardware Error Overlay -->
      <section id="cameraErrorState" class="camera-error-state hidden" role="alert">
        <div class="error-card">
          <div class="error-emoji" aria-hidden="true">🦴</div>
          <h1 id="cameraErrorTitle">Camera Access Needed</h1>
          <p id="cameraErrorMessage">
            Allow camera access so Vet Bone Scanner can identify specimens in real time.
          </p>
          <button type="button" id="retryCameraBtn" class="primary-btn">
            Enable Camera
          </button>
        </div>
      </section>

      <!-- Bottom Controls + Textbook Disclaimer -->
      <footer class="bottom-dock">
        <div class="dock-controls">
          <button
            type="button"
            id="freezeBtn"
            class="primary-btn freeze-btn"
            aria-pressed="false"
          >
            <span id="freezeBtnIcon" aria-hidden="true">⏸</span>
            <span id="freezeBtnLabel">Freeze</span>
          </button>
        </div>
        <p class="footer-note">AI guesses can be wrong. Check with your textbook.</p>
      </footer>

      <!-- Slide-up Anatomy Card (Bottom Sheet) -->
      <div id="sheetBackdrop" class="sheet-backdrop hidden" aria-hidden="true"></div>
      <section
        id="detailSheet"
        class="bottom-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheetBoneName"
        aria-hidden="true"
      >
        <div class="sheet-handle" aria-hidden="true"></div>
        <div class="sheet-header">
          <div>
            <div class="sheet-meta">
              <span id="sheetSpecies" class="species-chip">Unclear</span>
              <span id="sheetConfidence" class="confidence-tag">0% confidence</span>
            </div>
            <h2 id="sheetBoneName" class="sheet-title">Bone</h2>
          </div>
          <button
            type="button"
            id="closeSheetBtn"
            class="close-circle-btn"
            aria-label="Close anatomy card"
          >
            ✕
          </button>
        </div>

        <div class="sheet-body">
          <article class="info-tile">
            <h3>Where it is</h3>
            <p id="sheetPosition">—</p>
          </article>
          <article class="info-tile">
            <h3>Connects to</h3>
            <p id="sheetConnects">—</p>
          </article>
          <article class="info-tile">
            <h3>Function</h3>
            <p id="sheetFunction">—</p>
          </article>
          <article class="info-tile tip-tile">
            <h3>Exam tip</h3>
            <p id="sheetTip">—</p>
          </article>
        </div>

        <div class="sheet-footer">
          <button type="button" id="sheetFreezeBtn" class="secondary-btn">
            Freeze View
          </button>
          <button type="button" id="sheetDoneBtn" class="primary-btn">
            Done
          </button>
        </div>
      </section>

      <!-- Last 10 Bones History Drawer -->
      <div id="historyBackdrop" class="sheet-backdrop hidden" aria-hidden="true"></div>
      <section
        id="historySheet"
        class="bottom-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="historyTitle"
        aria-hidden="true"
      >
        <div class="sheet-handle" aria-hidden="true"></div>
        <div class="sheet-header">
          <div>
            <span class="sheet-kicker">Saved on this device</span>
            <h2 id="historyTitle" class="sheet-title">Last 10 Bones Found</h2>
          </div>
          <button
            type="button"
            id="closeHistoryBtn"
            class="close-circle-btn"
            aria-label="Close recent bones"
          >
            ✕
          </button>
        </div>

        <div id="historyList" class="history-list"></div>

        <div class="sheet-footer">
          <button type="button" id="clearHistoryBtn" class="secondary-btn">
            Clear List
          </button>
          <button type="button" id="closeHistoryDoneBtn" class="primary-btn">
            Back to Camera
          </button>
        </div>
      </section>
    </main>

    <script src="/app.js" type="module"></script>
  </body>
</html>const SCAN_INTERVAL_MS = 3000;
const MAX_IMAGE_DIM = 768;
const JPEG_QUALITY = 0.8;
const THUMB_SIZE = 32;
const MOTION_THRESHOLD = 5.5; // Mean absolute difference (0-255)
const CONFIDENCE_THRESHOLD = 60;
const MISSES_BEFORE_FADE = 2;
const RATE_LIMIT_WAIT_MS = 10000;
const MAX_HISTORY_ITEMS = 10;

const STORAGE_SCANS_KEY = "vet_bone_scanner_scans_v1";
const STORAGE_HISTORY_KEY = "vet_bone_scanner_history_v1";

// DOM Elements
const video = document.getElementById("cameraVideo");
const freezeCanvas = document.getElementById("freezeCanvas");
const freezeCtx = freezeCanvas.getContext("2d");

const scansCountEl = document.getElementById("scansCount");
const historyBtn = document.getElementById("historyBtn");
const historyCountEl = document.getElementById("historyCount");
const statusBanner = document.getElementById("statusBanner");

const scanFrame = document.getElementById("scanFrame");
const promptPill = document.getElementById("promptPill");
const promptText = document.getElementById("promptText");

const boneOverlay = document.getElementById("boneOverlay");
const overlaySpecies = document.getElementById("overlaySpecies");
const overlayConfidenceText = document.getElementById("overlayConfidenceText");
const overlayBoneName = document.getElementById("overlayBoneName");
const overlayConfidenceBar = document.getElementById("overlayConfidenceBar");

const freezeBtn = document.getElementById("freezeBtn");
const freezeBtnIcon = document.getElementById("freezeBtnIcon");
const freezeBtnLabel = document.getElementById("freezeBtnLabel");

const cameraErrorState = document.getElementById("cameraErrorState");
const cameraErrorTitle = document.getElementById("cameraErrorTitle");
const cameraErrorMessage = document.getElementById("cameraErrorMessage");
const retryCameraBtn = document.getElementById("retryCameraBtn");

// Detail Sheet Elements
const sheetBackdrop = document.getElementById("sheetBackdrop");
const detailSheet = document.getElementById("detailSheet");
const closeSheetBtn = document.getElementById("closeSheetBtn");
const sheetBoneName = document.getElementById("sheetBoneName");
const sheetSpecies = document.getElementById("sheetSpecies");
const sheetConfidence = document.getElementById("sheetConfidence");
const sheetPosition = document.getElementById("sheetPosition");
const sheetConnects = document.getElementById("sheetConnects");
const sheetFunction = document.getElementById("sheetFunction");
const sheetTip = document.getElementById("sheetTip");
const sheetFreezeBtn = document.getElementById("sheetFreezeBtn");
const sheetDoneBtn = document.getElementById("sheetDoneBtn");

// History Sheet Elements
const historyBackdrop = document.getElementById("historyBackdrop");
const historySheet = document.getElementById("historySheet");
const closeHistoryBtn = document.getElementById("closeHistoryBtn");
const closeHistoryDoneBtn = document.getElementById("closeHistoryDoneBtn");
const clearHistoryBtn = document.getElementById("clearHistoryBtn");
const historyListEl = document.getElementById("historyList");

// Offscreen canvases for capture & 32x32 greyscale comparison
const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d");

const thumbCanvas = document.createElement("canvas");
thumbCanvas.width = THUMB_SIZE;
thumbCanvas.height = THUMB_SIZE;
const thumbCtx = thumbCanvas.getContext("2d", { willReadFrequently: true });

// App State
let mediaStream = null;
let scanTimerId = null;
let rateLimitTimerId = null;
let fadeTimerId = null;

let isPaused = false;
let isRequestInFlight = false;
let rateLimitUntil = 0;

let lastSentThumb = null;
let currentResult = null;
let activeSheetBone = null;
let consecutiveMisses = 0;

let scansCount = loadScansCount();
let boneHistory = loadHistory();

// Initialize UI counters & Service Worker
renderCounters();
registerServiceWorker();
setupConnectivityListeners();
startCamera();

function loadScansCount() {
  try {
    const raw = localStorage.getItem(STORAGE_SCANS_KEY);
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  } catch {
    return 0;
  }
}

function saveScansCount() {
  try {
    localStorage.setItem(STORAGE_SCANS_KEY, String(scansCount));
  } catch {
    // Ignore storage quota errors
  }
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY_ITEMS) : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  try {
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(boneHistory));
  } catch {
    // Ignore storage quota errors
  }
}

function renderCounters() {
  scansCountEl.textContent = String(scansCount);
  historyCountEl.textContent = String(boneHistory.length);
}

function addBoneToHistory(result) {
  const entry = {
    bone: result.bone,
    animal: result.animal || "unclear",
    confidence: result.confidence,
    position: result.position,
    connects: result.connects,
    function: result.function,
    tip: result.tip,
    foundAt: Date.now()
  };

  // Avoid repeating the exact same bone consecutively at the top of the list
  const top = boneHistory[0];
  if (
    top &&
    top.bone.toLowerCase() === entry.bone.toLowerCase() &&
    top.animal.toLowerCase() === entry.animal.toLowerCase()
  ) {
    boneHistory[0] = entry;
  } else {
    boneHistory = [entry, ...boneHistory].slice(0, MAX_HISTORY_ITEMS);
  }

  saveHistory();
  renderCounters();
}

async function startCamera() {
  hideCameraError();

  if (!window.isSecureContext && location.hostname !== "localhost") {
    showCameraError(
      "HTTPS Required",
      "Camera access only works over a secure HTTPS connection. Open this app via HTTPS."
    );
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    showCameraError(
      "Camera Not Supported",
      "This browser does not support live camera access. Try Chrome or Safari on your phone."
    );
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false
    });
  } catch (err) {
    // Fallback for desktop webcams without an environment-facing constraint
    if (err?.name === "OverconstrainedError" || err?.name === "ConstraintNotSatisfiedError") {
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
      } catch (fallbackErr) {
        handleCameraError(fallbackErr);
        return;
      }
    } else {
      handleCameraError(err);
      return;
    }
  }

  video.srcObject = mediaStream;
  try {
    await video.play();
  } catch {
    // Autoplay handle
  }

  startScanLoop();
}

function handleCameraError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    showCameraError(
      "Camera Permission Denied",
      "Allow camera permission in your browser settings, then tap Enable Camera to start scanning bones."
    );
  } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    showCameraError(
      "No Camera Found",
      "We could not find a camera on this device. Connect a camera and try again."
    );
  } else if (name === "NotReadableError" || name === "TrackStartError") {
    showCameraError(
      "Camera In Use",
      "Another app may be using your camera right now. Close it and tap Enable Camera."
    );
  } else {
    showCameraError(
      "Could Not Start Camera",
      "Something prevented the rear camera from opening. Check permissions and try again."
    );
  }
}

function showCameraError(title, message) {
  stopScanLoop();
  cameraErrorTitle.textContent = title;
  cameraErrorMessage.textContent = message;
  cameraErrorState.classList.remove("hidden");
}

function hideCameraError() {
  cameraErrorState.classList.add("hidden");
}

function startScanLoop() {
  stopScanLoop();
  // Trigger an initial scan shortly after video frames are ready
  setTimeout(() => {
    if (!isPaused) runScanTick();
  }, 600);
  scanTimerId = setInterval(runScanTick, SCAN_INTERVAL_MS);
}

function stopScanLoop() {
  if (scanTimerId) {
    clearInterval(scanTimerId);
    scanTimerId = null;
  }
}

function getGreyscaleThumb() {
  thumbCtx.drawImage(video, 0, 0, THUMB_SIZE, THUMB_SIZE);
  const data = thumbCtx.getImageData(0, 0, THUMB_SIZE, THUMB_SIZE).data;
  const luma = new Uint8Array(THUMB_SIZE * THUMB_SIZE);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    luma[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }
  return luma;
}

function meanAbsoluteDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
}

function captureResizedJpegBase64() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(vw, vh));
  const targetW = Math.max(1, Math.round(vw * scale));
  const targetH = Math.max(1, Math.round(vh * scale));

  captureCanvas.width = targetW;
  captureCanvas.height = targetH;
  captureCtx.drawImage(video, 0, 0, targetW, targetH);

  const dataUrl = captureCanvas.toDataURL("image/jpeg", JPEG_QUALITY);
  return dataUrl.split(",")[1];
}

async function runScanTick() {
  if (isPaused || isRequestInFlight || document.hidden) return;
  if (!video.videoWidth || !video.videoHeight) return;

  if (!navigator.onLine) {
    showStatusBanner("No internet connection. Reconnect to scan.", "warn");
    return;
  }

  if (Date.now() < rateLimitUntil) {
    return;
  }

  const currentThumb = getGreyscaleThumb();
  if (lastSentThumb && meanAbsoluteDiff(currentThumb, lastSentThumb) < MOTION_THRESHOLD) {
    // Scene barely changed — save API call
    return;
  }

  const base64Image = captureResizedJpegBase64();
  if (!base64Image) return;

  isRequestInFlight = true;
  lastSentThumb = currentThumb;

  try {
    const response = await fetch("/api/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: base64Image })
    });

    if (response.status === 429) {
      triggerRateLimitCooldown();
      return;
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      showStatusBanner(payload.error || "API error. Retrying on next scan...", "error");
      return;
    }

    hideStatusBanner();
    scansCount += 1;
    saveScansCount();
    renderCounters();

    handleScanResult(payload);
  } catch {
    if (!navigator.onLine) {
      showStatusBanner("No internet connection. Reconnect to scan.", "warn");
    } else {
      showStatusBanner("Network hiccup. Retrying...", "warn");
    }
  } finally {
    isRequestInFlight = false;
  }
}

function triggerRateLimitCooldown() {
  rateLimitUntil = Date.now() + RATE_LIMIT_WAIT_MS;
  showStatusBanner("Busy, retrying...", "warn");

  if (rateLimitTimerId) clearTimeout(rateLimitTimerId);
  rateLimitTimerId = setTimeout(() => {
    rateLimitUntil = 0;
    if (navigator.onLine) hideStatusBanner();
  }, RATE_LIMIT_WAIT_MS);
}

function handleScanResult(data) {
  if (data.found && data.bone && data.confidence > CONFIDENCE_THRESHOLD) {
    consecutiveMisses = 0;
    if (fadeTimerId) {
      clearTimeout(fadeTimerId);
      fadeTimerId = null;
    }
    showBoneOverlay(data);
    addBoneToHistory(data);
  } else {
    if (currentResult) {
      consecutiveMisses += 1;
      if (consecutiveMisses >= MISSES_BEFORE_FADE) {
        fadeOutBoneOverlay();
      }
    } else {
      showSearchingState();
    }
  }
}

function showBoneOverlay(data) {
  const isNewBone =
    !currentResult ||
    currentResult.bone.toLowerCase() !== data.bone.toLowerCase() ||
    boneOverlay.classList.contains("hidden");

  currentResult = data;

  overlayBoneName.textContent = data.bone;
  overlaySpecies.textContent = formatSpeciesLabel(data.animal);
  overlayConfidenceText.textContent = `${data.confidence}%`;
  overlayConfidenceBar.style.width = `${data.confidence}%`;

  boneOverlay.classList.remove("hidden", "is-fading");
  promptPill.classList.add("hidden");
  scanFrame.classList.remove("is-pulsing");
  scanFrame.classList.add("is-locked");

  if (isNewBone) {
    boneOverlay.classList.remove("pop-in");
    void boneOverlay.offsetWidth; // Reflow to replay animation
    boneOverlay.classList.add("pop-in");
  }
}

function fadeOutBoneOverlay() {
  if (boneOverlay.classList.contains("hidden")) {
    showSearchingState();
    return;
  }

  boneOverlay.classList.add("is-fading");
  if (fadeTimerId) clearTimeout(fadeTimerId);
  fadeTimerId = setTimeout(() => {
    currentResult = null;
    consecutiveMisses = 0;
    boneOverlay.classList.add("hidden");
    boneOverlay.classList.remove("is-fading", "pop-in");
    showSearchingState();
  }, 420);
}

function showSearchingState() {
  promptPill.classList.remove("hidden");
  promptText.textContent = "Point at a bone...";
  scanFrame.classList.add("is-pulsing");
  scanFrame.classList.remove("is-locked");
}

function formatSpeciesLabel(animal) {
  const value = (animal || "unclear").trim();
  const lower = value.toLowerCase();
  if (lower.includes("dog") || lower.includes("canine")) return `🐕 ${value}`;
  if (lower.includes("cat") || lower.includes("feline")) return `🐈 ${value}`;
  if (lower.includes("horse") || lower.includes("equine")) return `🐎 ${value}`;
  if (lower.includes("cow") || lower.includes("cattle") || lower.includes("bovine")) {
    return `🐄 ${value}`;
  }
  if (lower.includes("sheep") || lower.includes("ovine")) return `🐑 ${value}`;
  if (lower.includes("pig") || lower.includes("porcine")) return `🐖 ${value}`;
  return `🐾 ${value}`;
}

// Freeze & Resume
function setFrozen(freeze) {
  isPaused = freeze;

  if (freeze) {
    if (video.videoWidth && video.videoHeight) {
      freezeCanvas.width = video.videoWidth;
      freezeCanvas.height = video.videoHeight;
      freezeCtx.drawImage(video, 0, 0, freezeCanvas.width, freezeCanvas.height);
      freezeCanvas.classList.remove("hidden");
    }
    video.pause();
    freezeBtn.classList.add("is-frozen");
    freezeBtn.setAttribute("aria-pressed", "true");
    freezeBtnIcon.textContent = "▶";
    freezeBtnLabel.textContent = "Resume";
    sheetFreezeBtn.textContent = "Resume Live View";
    scanFrame.classList.remove("is-pulsing");
    if (!currentResult) {
      promptText.textContent = "Paused";
    }
  } else {
    freezeCanvas.classList.add("hidden");
    video.play().catch(() => {});
    freezeBtn.classList.remove("is-frozen");
    freezeBtn.setAttribute("aria-pressed", "false");
    freezeBtnIcon.textContent = "⏸";
    freezeBtnLabel.textContent = "Freeze";
    sheetFreezeBtn.textContent = "Freeze View";
    lastSentThumb = null; // Force fresh scan on resume
    if (!currentResult) {
      showSearchingState();
    }
    runScanTick();
  }
}

// Slide-up Anatomy Detail Sheet
function openDetailSheet(boneData) {
  if (!boneData) return;
  activeSheetBone = boneData;

  sheetBoneName.textContent = boneData.bone;
  sheetSpecies.textContent = formatSpeciesLabel(boneData.animal);
  sheetConfidence.textContent = `${boneData.confidence}% confidence`;
  sheetPosition.textContent = boneData.position || "Not specified";
  sheetConnects.textContent = boneData.connects || "Not specified";
  sheetFunction.textContent = boneData.function || "Not specified";
  sheetTip.textContent = boneData.tip || "Not specified";
  sheetFreezeBtn.textContent = isPaused ? "Resume Live View" : "Freeze View";

  sheetBackdrop.classList.remove("hidden");
  detailSheet.classList.add("is-open");
  detailSheet.setAttribute("aria-hidden", "false");
}

function closeDetailSheet() {
  sheetBackdrop.classList.add("hidden");
  detailSheet.classList.remove("is-open");
  detailSheet.setAttribute("aria-hidden", "true");
}

// History Sheet
function openHistorySheet() {
  renderHistoryList();
  historyBackdrop.classList.remove("hidden");
  historySheet.classList.add("is-open");
  historySheet.setAttribute("aria-hidden", "false");
}

function closeHistorySheet() {
  historyBackdrop.classList.add("hidden");
  historySheet.classList.remove("is-open");
  historySheet.setAttribute("aria-hidden", "true");
}

function renderHistoryList() {
  historyListEl.innerHTML = "";
  if (boneHistory.length === 0) {
    const empty = document.createElement("div");
    empty.className = "history-empty";
    empty.textContent = "No bones found yet. Point the camera at a specimen to begin.";
    historyListEl.appendChild(empty);
    return;
  }

  for (const item of boneHistory) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "history-item";

    const left = document.createElement("div");
    const title = document.createElement("div");
    title.className = "history-item-title";
    title.textContent = item.bone;

    const sub = document.createElement("div");
    sub.className = "history-item-sub";
    sub.textContent = `${formatSpeciesLabel(item.animal)} · ${formatRelativeTime(
      item.foundAt
    )}`;

    left.append(title, sub);

    const pct = document.createElement("span");
    pct.className = "confidence-pct";
    pct.textContent = `${item.confidence}%`;

    btn.append(left, pct);
    btn.addEventListener("click", () => {
      closeHistorySheet();
      openDetailSheet(item);
    });

    historyListEl.appendChild(btn);
  }
}

function formatRelativeTime(ts) {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs}h ago`;
}

// Status Banner Helpers
function showStatusBanner(message, type = "warn") {
  statusBanner.textContent = message;
  statusBanner.classList.remove("hidden", "is-warn", "is-error");
  statusBanner.classList.add(type === "error" ? "is-error" : "is-warn");
}

function hideStatusBanner() {
  statusBanner.classList.add("hidden");
}

function setupConnectivityListeners() {
  window.addEventListener("offline", () => {
    showStatusBanner("No internet connection. Reconnect to scan.", "warn");
  });
  window.addEventListener("online", () => {
    if (Date.now() >= rateLimitUntil) {
      hideStatusBanner();
    }
  });
  if (!navigator.onLine) {
    showStatusBanner("No internet connection. Reconnect to scan.", "warn");
  }
}

// Event Wiring
freezeBtn.addEventListener("click", () => setFrozen(!isPaused));
retryCameraBtn.addEventListener("click", startCamera);

boneOverlay.addEventListener("click", () => {
  if (currentResult) openDetailSheet(currentResult);
});

closeSheetBtn.addEventListener("click", closeDetailSheet);
sheetDoneBtn.addEventListener("click", closeDetailSheet);
sheetBackdrop.addEventListener("click", closeDetailSheet);

sheetFreezeBtn.addEventListener("click", () => {
  setFrozen(!isPaused);
  if (activeSheetBone) {
    sheetFreezeBtn.textContent = isPaused ? "Resume Live View" : "Freeze View";
  }
});

historyBtn.addEventListener("click", openHistorySheet);
closeHistoryBtn.addEventListener("click", closeHistorySheet);
closeHistoryDoneBtn.addEventListener("click", closeHistorySheet);
historyBackdrop.addEventListener("click", closeHistorySheet);

clearHistoryBtn.addEventListener("click", () => {
  boneHistory = [];
  saveHistory();
  renderCounters();
  renderHistoryList();
});

// Service Worker Registration
function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.warn("Service worker registration failed:", err);
      });
    });
  }
}:root {
  --bg: #f6f7f2;
  --surface: #ffffff;
  --surface-soft: #ecf1ea;
  --surface-glass: rgba(246, 247, 242, 0.9);
  --surface-dark-glass: rgba(20, 44, 33, 0.78);
  --green: #1b6b4a;
  --green-bright: #279466;
  --green-soft: #dff1e7;
  --text: #15221b;
  --text-muted: #4b5e53;
  --border: rgba(27, 107, 74, 0.16);
  --warn-bg: #fff3d6;
  --warn-text: #7a4c00;
  --err-bg: #fde8e8;
  --err-text: #8c1d18;
  --shadow: 0 14px 36px rgba(10, 28, 19, 0.24);
  --radius-lg: 22px;
  --radius-md: 16px;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1713;
    --surface: #18231d;
    --surface-soft: #213028;
    --surface-glass: rgba(24, 35, 29, 0.92);
    --surface-dark-glass: rgba(12, 22, 17, 0.84);
    --green: #31b179;
    --green-bright: #3ec98c;
    --green-soft: #1a3a2b;
    --text: #f3f6f1;
    --text-muted: #a6b7ad;
    --border: rgba(62, 201, 140, 0.22);
    --warn-bg: #402e09;
    --warn-text: #ffd67c;
    --err-bg: #441616;
    --err-text: #ffb4ae;
    --shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
  }
}

* {
  box-sizing: border-box;
  -webkit-tap-highlight-color: transparent;
}

html,
body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #0b1410;
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
  user-select: none;
}

.hidden {
  display: none !important;
}

.app-shell {
  position: relative;
  width: 100%;
  height: 100dvh;
  overflow: hidden;
}

#cameraVideo,
#freezeCanvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #0b1410;
}

#freezeCanvas {
  z-index: 2;
}

.camera-scrim {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background: linear-gradient(
    to bottom,
    rgba(9, 20, 15, 0.55) 0%,
    rgba(9, 20, 15, 0.05) 24%,
    rgba(9, 20, 15, 0.05) 72%,
    rgba(9, 20, 15, 0.72) 100%
  );
}

/* Top HUD */
.top-hud {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(env(safe-area-inset-top, 10px) + 10px) 14px 10px;
}

.brand-pill,
.scans-pill,
.icon-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 44px;
  padding: 0 13px;
  border-radius: 999px;
  background: var(--surface-glass);
  color: var(--text);
  border: 1px solid var(--border);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
  font-size: 0.92rem;
  font-weight: 700;
}

.brand-emoji {
  font-size: 1.15rem;
}

.hud-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.scans-label {
  font-weight: 600;
  color: var(--text-muted);
}

.icon-pill-btn {
  cursor: pointer;
}

.icon-pill-btn:active {
  transform: scale(0.96);
}

.history-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--green);
  color: #ffffff;
  font-size: 0.78rem;
  font-weight: 800;
}

/* Status Banner */
.status-banner {
  position: absolute;
  top: calc(env(safe-area-inset-top, 10px) + 66px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 12;
  max-width: calc(100% - 32px);
  padding: 10px 16px;
  border-radius: 999px;
  font-size: 0.9rem;
  font-weight: 700;
  text-align: center;
  box-shadow: var(--shadow);
}

.status-banner.is-warn {
  background: var(--warn-bg);
  color: var(--warn-text);
}

.status-banner.is-error {
  background: var(--err-bg);
  color: var(--err-text);
}

/* Center Stage */
.scanner-stage {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 20px;
  pointer-events: none;
}

.scan-frame {
  position: relative;
  width: min(72vw, 290px);
  height: min(72vw, 290px);
  border-radius: 26px;
  transition: transform 0.25s ease, opacity 0.25s ease;
}

.scan-frame.is-pulsing {
  animation: framePulse 2s ease-in-out infinite;
}

.scan-frame .corner {
  position: absolute;
  width: 34px;
  height: 34px;
  border-color: #f6f7f2;
  border-style: solid;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.45));
}

.scan-frame.is-locked .corner {
  border-color: #4ee39f;
}

.corner.tl {
  top: 0;
  left: 0;
  border-width: 4px 0 0 4px;
  border-top-left-radius: 20px;
}

.corner.tr {
  top: 0;
  right: 0;
  border-width: 4px 4px 0 0;
  border-top-right-radius: 20px;
}

.corner.bl {
  bottom: 0;
  left: 0;
  border-width: 0 0 4px 4px;
  border-bottom-left-radius: 20px;
}

.corner.br {
  bottom: 0;
  right: 0;
  border-width: 0 4px 4px 0;
  border-bottom-right-radius: 20px;
}

.prompt-pill {
  margin-top: 18px;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 10px 18px;
  border-radius: 999px;
  background: var(--surface-dark-glass);
  color: #f6f7f2;
  font-size: 0.98rem;
  font-weight: 700;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.16);
}

.pulse-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #4ee39f;
  animation: dotBlink 1.4s ease-in-out infinite;
}

/* Pokémon Go-style Floating Bone Label */
.bone-overlay {
  position: absolute;
  pointer-events: auto;
  cursor: pointer;
  width: min(86vw, 330px);
  padding: 16px 18px 14px;
  border-radius: var(--radius-lg);
  border: 2px solid var(--green-bright);
  background: var(--surface-glass);
  color: var(--text);
  text-align: left;
  box-shadow: var(--shadow);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  transition: opacity 0.4s ease, transform 0.2s ease;
}

.bone-overlay:active {
  transform: scale(0.97);
}

.bone-overlay.pop-in {
  animation: popIn 0.36s cubic-bezier(0.22, 1.35, 0.36, 1) forwards;
}

.bone-overlay.is-fading {
  opacity: 0;
  pointer-events: none;
}

.overlay-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.species-chip {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--green-soft);
  color: var(--green);
  font-size: 0.78rem;
  font-weight: 800;
  text-transform: capitalize;
}

.confidence-pct {
  font-size: 0.85rem;
  font-weight: 800;
  color: var(--green);
}

.overlay-bone-name {
  font-size: 1.65rem;
  line-height: 1.15;
  font-weight: 800;
  letter-spacing: -0.02em;
  margin-bottom: 10px;
}

.confidence-track {
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: var(--surface-soft);
  overflow: hidden;
  margin-bottom: 8px;
}

.confidence-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--green), var(--green-bright));
  transition: width 0.35s ease;
}

.overlay-tap-hint {
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--text-muted);
}

/* Bottom Controls & Disclaimer */
.bottom-dock {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 12px 16px calc(env(safe-area-inset-bottom, 12px) + 10px);
}

.dock-controls {
  width: 100%;
  max-width: 360px;
  display: flex;
  justify-content: center;
}

.primary-btn,
.secondary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 54px;
  padding: 0 24px;
  border-radius: 999px;
  border: none;
  font-size: 1.05rem;
  font-weight: 800;
  cursor: pointer;
  transition: transform 0.15s ease, background-color 0.2s ease;
}

.primary-btn {
  background: var(--green);
  color: #ffffff;
  box-shadow: 0 8px 22px rgba(13, 56, 38, 0.36);
}

.primary-btn:active,
.secondary-btn:active {
  transform: scale(0.97);
}

.secondary-btn {
  background: var(--surface-soft);
  color: var(--text);
  border: 1px solid var(--border);
}

.freeze-btn {
  width: 100%;
  max-width: 240px;
}

.freeze-btn.is-frozen {
  background: var(--surface);
  color: var(--green);
  border: 2px solid var(--green-bright);
}

.footer-note {
  margin: 0;
  font-size: 0.78rem;
  font-weight: 600;
  color: rgba(246, 247, 242, 0.88);
  text-align: center;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.65);
}

/* Camera Error Overlay */
.camera-error-state {
  position: absolute;
  inset: 0;
  z-index: 25;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bg);
}

.error-card {
  width: 100%;
  max-width: 380px;
  padding: 28px 24px;
  border-radius: var(--radius-lg);
  background: var(--surface);
  border: 1px solid var(--border);
  text-align: center;
  box-shadow: var(--shadow);
}

.error-emoji {
  font-size: 3rem;
  margin-bottom: 10px;
}

.error-card h1 {
  margin: 0 0 10px;
  font-size: 1.35rem;
}

.error-card p {
  margin: 0 0 20px;
  color: var(--text-muted);
  line-height: 1.5;
}

/* Bottom Sheets (Anatomy Card & History) */
.sheet-backdrop {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: rgba(8, 18, 13, 0.56);
  backdrop-filter: blur(3px);
}

.bottom-sheet {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 35;
  max-height: 86dvh;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--text);
  border-top-left-radius: 26px;
  border-top-right-radius: 26px;
  border-top: 1px solid var(--border);
  box-shadow: 0 -14px 40px rgba(0, 0, 0, 0.35);
  transform: translateY(105%);
  transition: transform 0.32s cubic-bezier(0.22, 1, 0.36, 1);
  padding-bottom: calc(env(safe-area-inset-bottom, 12px) + 12px);
}

.bottom-sheet.is-open {
  transform: translateY(0);
}

.sheet-handle {
  width: 44px;
  height: 5px;
  border-radius: 999px;
  background: var(--border);
  margin: 10px auto 4px;
  flex-shrink: 0;
}

.sheet-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 20px 14px;
  border-bottom: 1px solid var(--border);
}

.sheet-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.confidence-tag {
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--text-muted);
}

.sheet-kicker {
  display: block;
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--green);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 4px;
}

.sheet-title {
  margin: 0;
  font-size: 1.55rem;
  line-height: 1.2;
}

.close-circle-btn {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 1.1rem;
  font-weight: 700;
  cursor: pointer;
}

.sheet-body {
  padding: 16px 20px;
  overflow-y: auto;
  display: grid;
  gap: 12px;
}

.info-tile {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--surface);
  border: 1px solid var(--border);
}

.info-tile h3 {
  margin: 0 0 6px;
  font-size: 0.82rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--green);
}

.info-tile p {
  margin: 0;
  font-size: 0.98rem;
  line-height: 1.48;
}

.tip-tile {
  background: var(--green-soft);
}

.sheet-footer {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  padding: 12px 20px 4px;
  border-top: 1px solid var(--border);
}

/* History List */
.history-list {
  padding: 14px 20px;
  overflow-y: auto;
  display: grid;
  gap: 10px;
}

.history-item {
  width: 100%;
  min-height: 60px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  cursor: pointer;
}

.history-item:active {
  transform: scale(0.985);
}

.history-item-title {
  font-size: 1.05rem;
  font-weight: 800;
  margin-bottom: 4px;
}

.history-item-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.82rem;
  color: var(--text-muted);
}

.history-empty {
  padding: 32px 16px;
  text-align: center;
  color: var(--text-muted);
  font-weight: 600;
}

@keyframes framePulse {
  0%,
  100% {
    transform: scale(1);
    opacity: 0.92;
  }
  50% {
    transform: scale(1.03);
    opacity: 1;
  }
}

@keyframes dotBlink {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.8);
  }
}

@keyframes popIn {
  0% {
    opacity: 0;
    transform: scale(0.74) translateY(10px);
  }
  100% {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}const CACHE_NAME = "vet-bone-scanner-v1";
const APP_SHELL = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/icon-maskable.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never cache API calls or non-GET requests
  if (event.request.method !== "GET" || url.pathname.startsWith("/api/")) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && url.origin === location.origin) {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return networkResponse;
      });
    })
  );
});{
  "name": "Vet Bone Scanner",
  "short_name": "Bone Scanner",
  "description": "Live camera veterinary bone identifier for exhibitions and anatomy study.",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "orientation": "portrait",
  "background_color": "#1b6b4a",
  "theme_color": "#1b6b4a",
  "icons": [
    {
      "src": "/icons/icon.svg",
      "sizes": "any",
      "type": "image/svg+xml",
      "purpose": "any"
    },
    {
      "src": "/icons/icon-maskable.svg",
      "sizes": "any",
      "type": "image/svg+xml",
      "purpose": "maskable"
    }
  ]
}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#1B6B4A" />
  <rect x="34" y="34" width="444" height="444" rx="88" fill="none" stroke="#4EE39F" stroke-width="10" stroke-dasharray="48 28" opacity="0.55" />
  <g transform="translate(256 256) rotate(-32) translate(-256 -256)" fill="#F6F7F2">
    <rect x="134" y="226" width="244" height="60" rx="22" />
    <circle cx="136" cy="220" r="36" />
    <circle cx="136" cy="292" r="36" />
    <circle cx="376" cy="220" r="36" />
    <circle cx="376" cy="292" r="36" />
  </g>
</svg><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#1B6B4A" />
  <g transform="translate(256 256) scale(0.76) rotate(-32) translate(-256 -256)" fill="#F6F7F2">
    <rect x="134" y="226" width="244" height="60" rx="22" />
    <circle cx="136" cy="220" r="36" />
    <circle cx="136" cy="292" r="36" />
    <circle cx="376" cy="220" r="36" />
    <circle cx="376" cy="292" r="36" />
  </g>
</svg>{
  "name": "vet-bone-scanner",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=20.0.0"
  }
}{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "headers": [
    {
      "source": "/sw.js",
      "headers": [
        { "key": "Cache-Control", "value": "no-cache, no-store, must-revalidate" }
      ]
    },
    {
      "source": "/api/(.*)",
      "headers": [
        { "key": "Cache-Control", "value": "no-store" }
      ]
    }
  ]
}
