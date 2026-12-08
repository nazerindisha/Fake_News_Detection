/**
 * VERIFACT AI — CLIENT WORKSPACE ENGINE
 * Modular Frontend Application Logic (Bilingual Auto-Detect, Visual ELA, Verification History)
 */

const API_BASE = window.location.port === "8000" ? window.location.origin : "http://127.0.0.1:8000";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/avif"
]);
const ALLOWED_IMAGE_EXT = /\.(jpe?g|png|webp|avif)$/i;
const HISTORY_STORAGE_KEY = "vf_history_v1";
const MAX_HISTORY_ITEMS = 6;

let selectedLang = "auto";
let inputMode = "text";
let currentPreviewObjectUrl = null;
let currentImageFile = null;
let elaRenderGeneration = 0;
let elaQualityTimer = null;

// -------------------------------------------------------------
// SECURITY & SANITIZATION HELPERS
// -------------------------------------------------------------
function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch (_) {
    return null;
  }
  return null;
}

function showError(message) {
  const errorBox = document.getElementById("errorBox");
  if (!errorBox) return;
  errorBox.innerHTML = `
    <div class="flex items-start gap-2.5">
      <svg class="w-4 h-4 text-rose-500 shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path>
        <line x1="12" y1="9" x2="12" y2="13"></line>
        <line x1="12" y1="17" x2="12.01" y2="17"></line>
      </svg>
      <span>${escapeHtml(message)}</span>
    </div>
    <button type="button" onclick="hideError()" class="shrink-0 p-0.5 rounded hover:opacity-75 cursor-pointer" title="Dismiss error" aria-label="Dismiss error">
      <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    </button>
  `;
  errorBox.classList.remove("hidden");
}

function hideError() {
  const errorBox = document.getElementById("errorBox");
  if (errorBox) errorBox.classList.add("hidden");
}

// -------------------------------------------------------------
// THEME MANAGEMENT (WHITE MODE DEFAULT + GPU VIEW TRANSITION)
// -------------------------------------------------------------
function getStoredTheme() {
  return localStorage.getItem("vf_theme") || "light";
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem("vf_theme", theme);
  } catch (_) {}

  const themeIcon = document.getElementById("themeIcon");
  const themeLabel = document.getElementById("themeLabel");

  if (themeIcon && themeLabel) {
    if (theme === "dark") {
      themeIcon.innerHTML = `<svg class="w-3.5 h-3.5 text-indigo-400 transition-transform duration-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path></svg>`;
      themeLabel.textContent = "Dark";
    } else {
      themeIcon.innerHTML = `<svg class="w-3.5 h-3.5 text-amber-500 transition-transform duration-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="m4.93 4.93 1.41 1.41"></path><path d="m17.66 17.66 1.41 1.41"></path><path d="M2 12h2"></path><path d="M20 12h2"></path><path d="m6.34 17.66-1.41 1.41"></path><path d="m19.07 4.93-1.41 1.41"></path></svg>`;
      themeLabel.textContent = "Light";
    }
  }

  updateTabStyles();
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  const next = current === "light" ? "dark" : "light";

  if (typeof document.startViewTransition === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    document.documentElement.classList.add("theme-instant-swap");
    const vt = document.startViewTransition(() => {
      applyTheme(next);
      if (typeof window.refreshBackgroundTheme === "function") {
        window.refreshBackgroundTheme();
      }
      void document.documentElement.offsetHeight;
    });
    vt.finished.finally(() => {
      document.documentElement.classList.remove("theme-instant-swap");
    });
  } else {
    applyTheme(next);
    if (typeof window.refreshBackgroundTheme === "function") {
      window.refreshBackgroundTheme();
    }
  }
}

function updateTabStyles() {
  updateLiveLanguageDetection();
  setInputMode(inputMode);
}

// -------------------------------------------------------------
// CHARACTER COUNT, URL VALIDATION & AUTO LANGUAGE DETECTION
// -------------------------------------------------------------
function detectLanguageFromText(text) {
  if (!text || !text.trim()) return "auto";
  let bnCount = 0;
  let enCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x0980 && code <= 0x09ff) {
      bnCount++;
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      enCount++;
    }
  }
  if (bnCount === 0 && enCount === 0) return "auto";
  if (bnCount > 0 && (enCount === 0 || (bnCount / (bnCount + enCount)) >= 0.3)) {
    return "bn";
  }
  return "en";
}

function detectLanguageHintFromUrl(url) {
  if (!url || !url.trim()) return "auto";
  const lower = url.toLowerCase();
  const bnHints = [
    "prothomalo", "jugantor", "kalerkantho", "ittefaq", "samakal",
    "banglatribune", "jagonews24", "somoynews", "dhakapost", "risingbd",
    "mzamin", "dailyinqilab", "amadershomoy", "bd-pratidin", "kalbela",
    "/bengali", "/bangla", "/bn/", "%e0%a6", "%e0%a7"
  ];
  return bnHints.some(hint => lower.includes(hint)) ? "bn" : "auto";
}

function isValidHttpUrl(rawUrl) {
  const normalized = sanitizeHttpUrl(rawUrl);
  if (!normalized) return false;
  try {
    const u = new URL(normalized);
    return u.hostname === "localhost" || u.hostname.includes(".");
  } catch (_) {
    return false;
  }
}

function updateUrlValidationUI(urlVal) {
  const hintEl = document.getElementById("urlValidationHint");
  if (!hintEl) return;

  if (!urlVal) {
    hintEl.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-sky-500"></span><span>Scrapes text directly with SSRF protection against loopback/internal hosts.</span>`;
    return;
  }

  if (isValidHttpUrl(urlVal)) {
    hintEl.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span><span class="text-emerald-600 dark:text-emerald-400">Valid public URL ready for SSRF-guarded extraction.</span>`;
  } else {
    hintEl.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span><span class="text-amber-600 dark:text-amber-400">Enter a complete URL starting with https:// or http://</span>`;
  }
}

function updateLiveLanguageDetection() {
  const badge = document.getElementById("langSelector");
  const dot = document.getElementById("langAutoDot");
  const label = document.getElementById("langAutoText");

  if (!badge || !dot || !label) return;

  badge.classList.remove("badge-indigo", "badge-emerald", "badge-sky");

  if (inputMode === "url") {
    const urlVal = document.getElementById("newsUrlInput") ? document.getElementById("newsUrlInput").value.trim() : "";
    const urlHint = detectLanguageHintFromUrl(urlVal);
    selectedLang = "auto";
    if (urlHint === "bn") {
      badge.classList.add("badge-emerald");
      dot.className = "w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse";
      label.textContent = "Detected: বাংলা • URL";
    } else if (urlVal.length > 0) {
      badge.classList.add("badge-sky");
      dot.className = "w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse";
      label.textContent = "Auto-Detect on Scrape";
    } else {
      badge.classList.add("badge-indigo");
      dot.className = "w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse";
      label.textContent = "Auto-Detect: EN / বাংলা";
    }
    return;
  }

  const textVal = document.getElementById("newsInput") ? document.getElementById("newsInput").value : "";
  const detected = detectLanguageFromText(textVal);
  selectedLang = detected;

  if (detected === "bn") {
    badge.classList.add("badge-emerald");
    dot.className = "w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse";
    label.textContent = "Detected: বাংলা (Bangla)";
  } else if (detected === "en") {
    badge.classList.add("badge-sky");
    dot.className = "w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse";
    label.textContent = "Detected: English";
  } else {
    badge.classList.add("badge-indigo");
    dot.className = "w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse";
    label.textContent = "Auto-Detect: EN / বাংলা";
  }
}

function handleTextInput() {
  updateCharCount();
  updateLiveLanguageDetection();
}

function handleUrlInput() {
  const urlVal = document.getElementById("newsUrlInput") ? document.getElementById("newsUrlInput").value.trim() : "";
  updateUrlValidationUI(urlVal);
  updateLiveLanguageDetection();
}

function updateCharCount() {
  const input = document.getElementById("newsInput");
  const countEl = document.getElementById("charCount");
  if (input && countEl) {
    countEl.textContent = `${input.value.length} chars`;
  }
}

document.addEventListener("keydown", function(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    verifyNews();
  } else if (e.key === "Escape") {
    hideError();
  }
});

// -------------------------------------------------------------
// BACKEND HEALTH STATUS & INITIALIZATION
// -------------------------------------------------------------
async function fetchWithTimeout(url, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkEngineHealth(isManual = false) {
  const pill = document.getElementById("serverStatus");
  const dot = document.getElementById("statusDot");
  const text = document.getElementById("statusText");
  const mobileText = document.getElementById("statusMobileText");

  if (isManual) {
    if (dot) dot.className = "w-2 h-2 rounded-full bg-indigo-400 animate-ping";
    if (text) text.textContent = "Checking...";
  }

  try {
    let res = await fetchWithTimeout(`${API_BASE}/api/v1/health`, 3500);
    if (res.status === 404) {
      res = await fetchWithTimeout(`${API_BASE}/`, 3500);
    }
    if (!res.ok) throw new Error("API unreachable");

    const data = await res.json();
    const models = data.models_status || {};
    const enStatus = models.english_model_loaded ? "Ready" : "Offline";
    const bnStatus = models.bangla_model_loaded ? "Ready" : "Offline";

    if (dot) dot.className = "w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)] animate-pulse";
    if (text) text.textContent = "Engine Online";
    if (mobileText) mobileText.textContent = "Online";
    if (pill) {
      pill.title = `Engine Online • EN Model: ${enStatus} • BN Model: ${bnStatus} (Click to refresh)`;
    }
  } catch (_) {
    if (dot) dot.className = "w-2 h-2 rounded-full bg-zinc-400";
    if (text) text.textContent = "Engine Offline";
    if (mobileText) mobileText.textContent = "Offline";
    if (pill) {
      pill.title = `Engine unreachable at ${API_BASE} — Click to retry connection`;
    }
  }
}

async function initDashboard() {
  applyTheme(getStoredTheme());
  if (typeof window.setBackgroundPattern === "function") {
    window.setBackgroundPattern(localStorage.getItem("vf_bg_pattern") || "grid");
  }

  // Click-to-upload & Drag-and-Drop setup for Image Forensics
  const dropzone = document.getElementById("imageDropzone");
  const fileInput = document.getElementById("imageFileInput");
  if (dropzone && fileInput) {
    dropzone.addEventListener("click", (e) => {
      if (e.target !== fileInput) {
        fileInput.click();
      }
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("border-violet-500", "bg-violet-50/40");
    });
    dropzone.addEventListener("dragleave", (e) => {
      e.preventDefault();
      dropzone.classList.remove("border-violet-500", "bg-violet-50/40");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("border-violet-500", "bg-violet-50/40");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        assignImageFile(e.dataTransfer.files[0]);
      }
    });
  }

  // Clipboard Ctrl+V image screenshot paste support
  document.addEventListener("paste", (e) => {
    const items = e.clipboardData ? e.clipboardData.items : null;
    if (!items) return;
    let imageItem = null;
    let hasPlainText = false;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type === "text/plain") hasPlainText = true;
      if (items[i].type && items[i].type.startsWith("image/")) {
        imageItem = items[i];
      }
    }
    if (imageItem && (inputMode === "image" || !hasPlainText)) {
      const blob = imageItem.getAsFile();
      if (blob) {
        e.preventDefault();
        const ext = (blob.type.split("/")[1] || "png").replace("jpeg", "jpg");
        const pastedFile = new File([blob], `clipboard-capture.${ext}`, { type: blob.type });
        setInputMode("image");
        assignImageFile(pastedFile);
      }
    }
  });

  renderVerificationHistory();
  await checkEngineHealth(false);
}

function assignImageFile(file) {
  const fileInput = document.getElementById("imageFileInput");
  if (!fileInput || !file) return;
  try {
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
  } catch (_) {}
  previewSelectedImage(file);
}

// -------------------------------------------------------------
// INPUT MODES, SAMPLES & LIVE CLIENT ELA HEATMAP
// -------------------------------------------------------------
function setLanguage(lang) {
  selectedLang = lang;
  updateLiveLanguageDetection();
}

function setInputMode(mode) {
  inputMode = mode;
  const tabText = document.getElementById("tabText");
  const tabUrl = document.getElementById("tabUrl");
  const tabImage = document.getElementById("tabImage");

  const textContainer = document.getElementById("textInputContainer");
  const urlContainer = document.getElementById("urlInputContainer");
  const imageContainer = document.getElementById("imageInputContainer");
  const langSelector = document.getElementById("langSelector");
  const btnLabel = document.getElementById("btnLabel");
  const sampleLabel = document.getElementById("sampleLabel");
  const sampleEnBtn = document.getElementById("sampleEnBtn");
  const sampleBnBtn = document.getElementById("sampleBnBtn");
  const sampleUrlBtn = document.getElementById("sampleUrlBtn");

  const tabs = [
    { el: tabText, id: "text" },
    { el: tabUrl, id: "url" },
    { el: tabImage, id: "image" }
  ];

  tabs.forEach(t => {
    if (!t.el) return;
    const isSelected = t.id === mode;
    t.el.setAttribute("aria-selected", isSelected ? "true" : "false");
    if (isSelected) {
      t.el.style.background = "var(--tab-active-bg)";
      t.el.style.color = "var(--tab-active-text)";
      t.el.style.boxShadow = "var(--tab-active-shadow)";
      t.el.style.fontWeight = "600";
    } else {
      t.el.style.background = "transparent";
      t.el.style.color = "var(--tab-inactive-text)";
      t.el.style.boxShadow = "none";
      t.el.style.fontWeight = "500";
    }
  });

  if (textContainer) textContainer.classList.toggle("hidden", mode !== "text");
  if (urlContainer) urlContainer.classList.toggle("hidden", mode !== "url");
  if (imageContainer) imageContainer.classList.toggle("hidden", mode !== "image");
  if (langSelector) langSelector.classList.toggle("hidden", mode === "image");

  if (sampleLabel) sampleLabel.classList.toggle("hidden", mode === "image");
  if (sampleEnBtn) sampleEnBtn.classList.toggle("hidden", mode === "image");
  if (sampleBnBtn) sampleBnBtn.classList.toggle("hidden", mode === "image");
  if (sampleUrlBtn) sampleUrlBtn.classList.toggle("hidden", mode !== "url");

  if (btnLabel) {
    btnLabel.textContent = mode === "image" ? "Analyze Image Forensics" : "Analyze & Verify Claim";
  }

  updateLiveLanguageDetection();
}

function validateImageFile(file) {
  if (!file) return "No image selected.";
  const mimeOk = file.type ? ALLOWED_IMAGE_MIME.has(file.type.toLowerCase()) : false;
  const extOk = file.name ? ALLOWED_IMAGE_EXT.test(file.name) : false;
  if (!mimeOk && !extOk) {
    return `Unsupported file type '${file.type || "unknown"}'. Allowed: JPEG, PNG, WebP, AVIF.`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(2);
    return `Image size (${mb} MB) exceeds the 5 MB limit.`;
  }
  return null;
}

function previewSelectedImage(overrideFile = null) {
  const fileInput = document.getElementById("imageFileInput");
  const wrapper = document.getElementById("imagePreviewWrapper");
  const preview = document.getElementById("imagePreview");
  const fileInfo = document.getElementById("imageFileInfo");

  const file = overrideFile || (fileInput && fileInput.files && fileInput.files[0] ? fileInput.files[0] : null);

  if (file) {
    const err = validateImageFile(file);
    if (err) {
      showError(err);
      clearImagePreview();
      return;
    }

    hideError();
    currentImageFile = file;

    if (currentPreviewObjectUrl) {
      URL.revokeObjectURL(currentPreviewObjectUrl);
      currentPreviewObjectUrl = null;
    }
    currentPreviewObjectUrl = URL.createObjectURL(file);

    const sizeKb = (file.size / 1024).toFixed(1);
    if (fileInfo) fileInfo.textContent = `${file.name} (${sizeKb} KB)`;
    if (preview) preview.src = currentPreviewObjectUrl;
    if (wrapper) wrapper.classList.remove("hidden");

    const quality = Number(document.getElementById("elaQualityRange")?.value || 90);
    renderClientElaHeatmap(currentPreviewObjectUrl, quality);
  } else {
    clearImagePreview();
  }
}

function handleElaQualityChange() {
  const range = document.getElementById("elaQualityRange");
  const valEl = document.getElementById("elaQualityValue");
  const q = Number(range ? range.value : 90);
  if (valEl) valEl.textContent = `${q}%`;

  if (currentPreviewObjectUrl) {
    clearTimeout(elaQualityTimer);
    elaQualityTimer = setTimeout(() => {
      renderClientElaHeatmap(currentPreviewObjectUrl, q);
    }, 65);
  }
}

function renderClientElaHeatmap(imageUrl, quality = 90) {
  const canvas = document.getElementById("elaHeatmapCanvas");
  const noteEl = document.getElementById("elaCanvasNote");
  if (!canvas || !imageUrl) return;

  const genId = ++elaRenderGeneration;
  const img = new Image();
  img.onload = () => {
    if (genId !== elaRenderGeneration) return;
    try {
      const maxDim = 420;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));

      const origCanvas = document.createElement("canvas");
      origCanvas.width = w;
      origCanvas.height = h;
      const origCtx = origCanvas.getContext("2d", { willReadFrequently: true });
      origCtx.drawImage(img, 0, 0, w, h);
      const origData = origCtx.getImageData(0, 0, w, h).data;

      const recompressedUrl = origCanvas.toDataURL("image/jpeg", Math.max(0.1, Math.min(1.0, quality / 100)));
      const recompImg = new Image();
      recompImg.onload = () => {
        if (genId !== elaRenderGeneration) return;
        const compCanvas = document.createElement("canvas");
        compCanvas.width = w;
        compCanvas.height = h;
        const compCtx = compCanvas.getContext("2d", { willReadFrequently: true });
        compCtx.drawImage(recompImg, 0, 0, w, h);
        const compData = compCtx.getImageData(0, 0, w, h).data;

        canvas.width = w;
        canvas.height = h;
        const outCtx = canvas.getContext("2d");
        const outImg = outCtx.createImageData(w, h);
        const out = outImg.data;

        let totalDelta = 0;
        let maxDelta = 0;
        const nPixels = w * h;

        for (let i = 0; i < origData.length; i += 4) {
          const dr = Math.abs(origData[i] - compData[i]);
          const dg = Math.abs(origData[i + 1] - compData[i + 1]);
          const db = Math.abs(origData[i + 2] - compData[i + 2]);
          const mean = (dr + dg + db) / 3;
          totalDelta += mean;
          if (mean > maxDelta) maxDelta = mean;

          // Forensic heatmap ramp (amplified 10x for clear human inspection)
          const amplified = Math.min(255, mean * 10);
          const t = amplified / 255;

          if (t < 0.25) {
            out[i] = 15;
            out[i + 1] = Math.round(23 + t * 240);
            out[i + 2] = Math.round(42 + t * 480);
          } else if (t < 0.6) {
            const u = (t - 0.25) / 0.35;
            out[i] = Math.round(30 + u * 215);
            out[i + 1] = Math.round(90 + u * 130);
            out[i + 2] = Math.round(180 - u * 140);
          } else {
            const u = (t - 0.6) / 0.4;
            out[i] = 250;
            out[i + 1] = Math.round(220 - u * 140);
            out[i + 2] = Math.round(40 + u * 165);
          }
          out[i + 3] = 255;
        }

        outCtx.putImageData(outImg, 0, 0);
        if (noteEl) {
          const meanDiff = (totalDelta / nPixels).toFixed(2);
          noteEl.textContent = `Preview Spectrum @ Q=${quality}% • Avg Delta: ${meanDiff} • Peak: ${maxDelta.toFixed(1)}`;
        }
      };
      recompImg.src = recompressedUrl;
    } catch (_) {
      if (noteEl) noteEl.textContent = "Client heatmap preview unavailable for this format; server analysis ready.";
    }
  };
  img.src = imageUrl;
}

function clearImagePreview() {
  const fileInput = document.getElementById("imageFileInput");
  const preview = document.getElementById("imagePreview");
  const wrapper = document.getElementById("imagePreviewWrapper");
  const fileInfo = document.getElementById("imageFileInfo");
  const canvas = document.getElementById("elaHeatmapCanvas");
  const noteEl = document.getElementById("elaCanvasNote");

  elaRenderGeneration++;
  currentImageFile = null;
  if (currentPreviewObjectUrl) {
    URL.revokeObjectURL(currentPreviewObjectUrl);
    currentPreviewObjectUrl = null;
  }

  if (fileInput) fileInput.value = "";
  if (preview) preview.src = "";
  if (fileInfo) fileInfo.textContent = "";
  if (canvas) {
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  if (noteEl) noteEl.textContent = "Brighter zones indicate higher JPEG error variance";
  if (wrapper) wrapper.classList.add("hidden");
}

function loadSample(lang) {
  setInputMode("text");
  const input = document.getElementById("newsInput");
  if (input) {
    if (lang === "en") {
      input.value = "NASA scientists confirm discovery of definitive evidence of subterranean water ice reserves on the Moon ahead of upcoming manned lunar explorations.";
    } else {
      input.value = "বাংলাদেশ ব্যাংক নতুন মুদ্রানীতি ঘোষণা করেছে এবং মূল্যস্ফীতি নিয়ন্ত্রণে নীতিগত সুদের হার ৫০ ভিত্তি পয়েন্ট বাড়ানোর সিদ্ধান্ত নিয়েছে।";
    }
  }
  hideError();
  handleTextInput();
}

function loadUrlSample() {
  setInputMode("url");
  const urlInput = document.getElementById("newsUrlInput");
  if (urlInput) {
    urlInput.value = "https://www.bbc.com/news";
  }
  hideError();
  handleUrlInput();
}

function clearAll() {
  const textInput = document.getElementById("newsInput");
  const urlInput = document.getElementById("newsUrlInput");
  const resultSec = document.getElementById("resultSection");

  if (textInput) textInput.value = "";
  if (urlInput) urlInput.value = "";
  clearImagePreview();
  if (resultSec) resultSec.classList.add("hidden");
  hideError();
  handleUrlInput();
  handleTextInput();
}

// -------------------------------------------------------------
// VERIFICATION SUBMISSION & API COMMUNICATION
// -------------------------------------------------------------
async function verifyNews() {
  const resultSection = document.getElementById("resultSection");
  const verifyBtn = document.getElementById("verifyBtn");
  const btnLabel = document.getElementById("btnLabel");
  const btnSpinner = document.getElementById("btnSpinner");

  hideError();

  const textVal = document.getElementById("newsInput") ? document.getElementById("newsInput").value.trim() : "";
  const urlVal = document.getElementById("newsUrlInput") ? document.getElementById("newsUrlInput").value.trim() : "";
  const fileInput = document.getElementById("imageFileInput");
  const imageFile = currentImageFile || (fileInput && fileInput.files && fileInput.files[0] ? fileInput.files[0] : null);

  if (inputMode === "text" && !textVal) {
    showError("Please enter a news claim or article text before verifying.");
    return;
  }
  if (inputMode === "url") {
    if (!urlVal) {
      showError("Please enter an article URL before verifying.");
      return;
    }
    if (!isValidHttpUrl(urlVal)) {
      showError("Please enter a valid public URL starting with https:// or http://.");
      return;
    }
  }
  if (inputMode === "image") {
    if (!imageFile) {
      showError("Please select, drop, or paste an image file before analyzing.");
      return;
    }
    const imgErr = validateImageFile(imageFile);
    if (imgErr) {
      showError(imgErr);
      return;
    }
  }

  if (verifyBtn) verifyBtn.disabled = true;
  if (btnLabel) btnLabel.textContent = "Analyzing...";
  if (btnSpinner) btnSpinner.classList.remove("hidden");

  try {
    if (inputMode === "image") {
      const formData = new FormData();
      formData.append("file", imageFile);
      const quality = Number(document.getElementById("elaQualityRange")?.value || 90);

      const response = await fetch(`${API_BASE}/predict-image?quality=${encodeURIComponent(quality)}`, {
        method: "POST",
        body: formData
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail ? (typeof data.detail === "object" ? JSON.stringify(data.detail) : data.detail) : "Image analysis failed.");
      }

      renderImageResults(data);
      if (resultSection) {
        resultSection.classList.remove("hidden");
        resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } else {
      const resolvedLang = inputMode === "text" ? detectLanguageFromText(textVal) : "auto";
      const payload = {
        text: inputMode === "text" ? textVal : null,
        url: inputMode === "url" ? urlVal : null,
        language: resolvedLang
      };

      const response = await fetch(`${API_BASE}/predict`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail ? (typeof data.detail === "object" ? JSON.stringify(data.detail) : data.detail) : "Verification request failed.");
      }

      renderResults(data);
      if (resultSection) {
        resultSection.classList.remove("hidden");
        resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  } catch (err) {
    showError(`Error: ${err.message}. Ensure your FastAPI server is running at ${API_BASE}.`);
  } finally {
    if (verifyBtn) verifyBtn.disabled = false;
    if (btnLabel) btnLabel.textContent = inputMode === "image" ? "Analyze Image Forensics" : "Analyze & Verify Claim";
    if (btnSpinner) btnSpinner.classList.add("hidden");
  }
}

// -------------------------------------------------------------
// RESULT RENDERERS (3-STATE VERDICT, PREVIEWS & SANITIZED HTML)
// -------------------------------------------------------------
function renderImageResults(data, skipHistorySave = false) {
  const rawJson = document.getElementById("rawJson");
  const langBadge = document.getElementById("langBadge");
  const verdictSubtitle = document.getElementById("verdictSubtitle");
  const evidenceHeading = document.getElementById("evidenceHeading");
  const sourceBadge = document.getElementById("sourceBadge");
  const linksContainer = document.getElementById("linksContainer");

  if (linksContainer) linksContainer.classList.add("hidden");
  if (rawJson) rawJson.textContent = JSON.stringify(data, null, 2);
  if (langBadge) langBadge.textContent = data.features?.format || "IMAGE";
  if (verdictSubtitle) verdictSubtitle.textContent = `Mode: ${data.mode || "heuristic_baseline"}`;
  if (evidenceHeading) evidenceHeading.textContent = "Error Level Analysis (ELA) Forensic Metrics";
  if (sourceBadge) sourceBadge.textContent = data.filename || "Uploaded Image";

  const verdictStr = String(data.verdict || "UNKNOWN").toUpperCase();
  const isSuspicious = verdictStr.includes("SUSPICIOUS") || verdictStr.includes("FAKE") || verdictStr.includes("EDITED");

  const verdictTitle = document.getElementById("verdictTitle");
  const verdictCard = document.getElementById("verdictCard");
  const confidenceBar = document.getElementById("confidenceBar");
  const confidenceLevel = document.getElementById("confidenceLevel");

  if (isSuspicious) {
    if (verdictTitle) {
      verdictTitle.innerHTML = `<svg class="w-5 h-5 text-amber-500 shrink-0 inline-block mr-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg><span>${escapeHtml(data.verdict || "SUSPICIOUS / MANIPULATED")}</span>`;
      verdictTitle.className = "text-xl font-black mt-3.5 tracking-tight text-amber-600 dark:text-amber-400 flex items-center";
    }
    if (verdictCard) verdictCard.style.borderLeft = "5px solid #f59e0b";
    if (confidenceBar) confidenceBar.style.background = "#f59e0b";
    if (confidenceLevel) {
      confidenceLevel.textContent = "High Local Compression Discrepancy";
      confidenceLevel.className = "text-[10px] font-mono mt-1 text-amber-600 dark:text-amber-400 font-semibold";
    }
    if (langBadge) langBadge.className = "text-[10px] font-mono px-2.5 py-0.5 rounded-full badge-amber font-bold";
  } else {
    if (verdictTitle) {
      verdictTitle.innerHTML = `<svg class="w-5 h-5 text-emerald-500 shrink-0 inline-block mr-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg><span>${escapeHtml(data.verdict || "AUTHENTIC / UNMODIFIED")}</span>`;
      verdictTitle.className = "text-xl font-black mt-3.5 tracking-tight text-emerald-700 dark:text-emerald-400 flex items-center";
    }
    if (verdictCard) verdictCard.style.borderLeft = "5px solid #10b981";
    if (confidenceBar) confidenceBar.style.background = "#10b981";
    if (confidenceLevel) {
      confidenceLevel.textContent = "Uniform Error Level Spectrum";
      confidenceLevel.className = "text-[10px] font-mono mt-1 text-emerald-600 dark:text-emerald-400 font-semibold";
    }
    if (langBadge) langBadge.className = "text-[10px] font-mono px-2.5 py-0.5 rounded-full badge-emerald font-bold";
  }

  let conf = Number(data.confidence ?? 0.5);
  if (conf <= 1) conf = Math.round(conf * 100);
  else conf = Math.round(conf);

  const confText = document.getElementById("confidenceText");
  if (confText) confText.textContent = `${conf}%`;
  if (confidenceBar) confidenceBar.style.width = `${Math.min(Math.max(conf, 5), 100)}%`;

  const f = data.features || {};
  const matchesContainer = document.getElementById("matchesContainer");
  if (matchesContainer) {
    matchesContainer.innerHTML = `
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
        <div class="p-3.5 rounded-xl mono-card-subtle border border-indigo-200/50 dark:border-indigo-800/40">
          <div class="text-[10px] uppercase font-bold text-indigo-600 dark:text-indigo-400">ela_mean</div>
          <div class="text-base font-extrabold mt-1" style="color: var(--text-main);">${escapeHtml(f.ela_mean ?? "-")}</div>
          <span class="text-[9px]" style="color: var(--text-muted);">&lt; 4.5 typical</span>
        </div>
        <div class="p-3.5 rounded-xl mono-card-subtle border border-purple-200/50 dark:border-purple-800/40">
          <div class="text-[10px] uppercase font-bold text-purple-600 dark:text-purple-400">ela_std</div>
          <div class="text-base font-extrabold mt-1" style="color: var(--text-main);">${escapeHtml(f.ela_std ?? "-")}</div>
          <span class="text-[9px]" style="color: var(--text-muted);">Standard deviation</span>
        </div>
        <div class="p-3.5 rounded-xl mono-card-subtle border border-amber-200/50 dark:border-amber-800/40">
          <div class="text-[10px] uppercase font-bold text-amber-600 dark:text-amber-400">ela_max</div>
          <div class="text-base font-extrabold mt-1" style="color: var(--text-main);">${escapeHtml(f.ela_max ?? "-")}</div>
          <span class="text-[9px]" style="color: var(--text-muted);">Max delta pixel</span>
        </div>
        <div class="p-3.5 rounded-xl mono-card-subtle border border-sky-200/50 dark:border-sky-800/40">
          <div class="text-[10px] uppercase font-bold text-sky-600 dark:text-sky-400">high_error_ratio</div>
          <div class="text-base font-extrabold mt-1" style="color: var(--text-main);">${escapeHtml(f.high_error_ratio ?? "-")}</div>
          <span class="text-[9px]" style="color: var(--text-muted);">Anomaly ratio</span>
        </div>
      </div>
      <div class="p-4 rounded-xl mono-card-subtle text-xs space-y-1.5 font-mono">
        <div><span style="color: var(--text-subtle);">Dimensions & Format:</span> ${escapeHtml(f.width ?? "?")}x${escapeHtml(f.height ?? "?")} (${escapeHtml(f.format ?? "UNKNOWN")}, quality=${escapeHtml(f.quality ?? 90)})</div>
        <div><span style="color: var(--text-subtle);">Content-Type:</span> ${escapeHtml(data.content_type || "N/A")}</div>
      </div>
      <p class="text-xs rounded-xl p-3.5 font-mono pill-theme leading-relaxed">
        ${escapeHtml(data.note || "Baseline ELA forensic analysis completed.")}
      </p>
    `;
  }

  if (!skipHistorySave) {
    saveToHistory("image", data.filename || "Image ELA", conf, isSuspicious ? "EDITED" : "AUTHENTIC", data);
  }
}

function renderResults(data, skipHistorySave = false) {
  const verdictSubtitle = document.getElementById("verdictSubtitle");
  const evidenceHeading = document.getElementById("evidenceHeading");
  const rawJson = document.getElementById("rawJson");
  const langBadge = document.getElementById("langBadge");

  if (verdictSubtitle) verdictSubtitle.textContent = "Classification & Retrieval Assessment";
  if (evidenceHeading) evidenceHeading.textContent = "Hybrid Fact Retrieval & Pattern Analysis";
  if (rawJson) rawJson.textContent = JSON.stringify(data, null, 2);
  if (langBadge) langBadge.textContent = data.language || (selectedLang === "bn" ? "Bangla" : "English");

  const rawLabel = String(data.prediction ?? "UNKNOWN").toUpperCase();
  const isFake = rawLabel.includes("FAKE") || rawLabel.includes("FALSE") || rawLabel === "0";
  const isUnverified = !isFake && (rawLabel.includes("UNVERIFIED") || rawLabel.includes("UNKNOWN") || rawLabel.includes("INCONCLUSIVE"));

  const verdictTitle = document.getElementById("verdictTitle");
  const verdictCard = document.getElementById("verdictCard");
  const confidenceBar = document.getElementById("confidenceBar");
  const confidenceLevel = document.getElementById("confidenceLevel");

  let historyVerdict = "REAL";

  if (isFake) {
    historyVerdict = "FAKE";
    if (verdictTitle) {
      verdictTitle.innerHTML = `<svg class="w-5 h-5 text-rose-500 shrink-0 inline-block mr-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"></polygon><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg><span>FAKE / MISLEADING</span>`;
      verdictTitle.className = "text-2xl font-black mt-3.5 tracking-tight text-rose-600 dark:text-rose-400 flex items-center";
    }
    if (verdictCard) verdictCard.style.borderLeft = "5px solid #f43f5e";
    if (confidenceBar) confidenceBar.style.background = "#f43f5e";
    if (confidenceLevel) {
      confidenceLevel.textContent = "Linguistic & Empirical Anomaly Detected";
      confidenceLevel.className = "text-[10px] font-mono mt-1 text-rose-600 dark:text-rose-400 font-semibold";
    }
    if (langBadge) langBadge.className = "text-[10px] font-mono px-2.5 py-0.5 rounded-full badge-rose font-bold";
  } else if (isUnverified) {
    historyVerdict = "UNVERIFIED";
    if (verdictTitle) {
      verdictTitle.innerHTML = `<svg class="w-5 h-5 text-amber-500 shrink-0 inline-block mr-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg><span>UNVERIFIED</span>`;
      verdictTitle.className = "text-2xl font-black mt-3.5 tracking-tight text-amber-600 dark:text-amber-400 flex items-center";
    }
    if (verdictCard) verdictCard.style.borderLeft = "5px solid #f59e0b";
    if (confidenceBar) confidenceBar.style.background = "#f59e0b";
    if (confidenceLevel) {
      confidenceLevel.textContent = "Insufficient Model or Ground-Truth Signal";
      confidenceLevel.className = "text-[10px] font-mono mt-1 text-amber-600 dark:text-amber-400 font-semibold";
    }
    if (langBadge) langBadge.className = "text-[10px] font-mono px-2.5 py-0.5 rounded-full badge-amber font-bold";
  } else {
    historyVerdict = "REAL";
    if (verdictTitle) {
      verdictTitle.innerHTML = `<svg class="w-5 h-5 text-emerald-500 shrink-0 inline-block mr-2" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg><span>REAL / AUTHENTIC</span>`;
      verdictTitle.className = "text-2xl font-black mt-3.5 tracking-tight text-emerald-700 dark:text-emerald-400 flex items-center";
    }
    if (verdictCard) verdictCard.style.borderLeft = "5px solid #10b981";
    if (confidenceBar) confidenceBar.style.background = "#10b981";
    if (confidenceLevel) {
      confidenceLevel.textContent = "Corroborated by Verified Records";
      confidenceLevel.className = "text-[10px] font-mono mt-1 text-emerald-600 dark:text-emerald-400 font-semibold";
    }
    if (langBadge) langBadge.className = "text-[10px] font-mono px-2.5 py-0.5 rounded-full badge-emerald font-bold";
  }

  let conf = Number(data.confidence ?? 85);
  if (conf <= 1) conf = Math.round(conf * 100);
  else conf = Math.round(conf);

  const confText = document.getElementById("confidenceText");
  if (confText) confText.textContent = `${conf}%`;
  if (confidenceBar) confidenceBar.style.width = `${Math.min(Math.max(conf, 5), 100)}%`;

  const matchesContainer = document.getElementById("matchesContainer");
  if (matchesContainer) {
    matchesContainer.innerHTML = "";

    // 1. Scraped / Evaluated Input Preview (Crucial for Article URL verification)
    if (data.input_preview) {
      const previewBox = document.createElement("div");
      previewBox.className = "p-4 rounded-xl mono-card-subtle space-y-1.5";
      previewBox.innerHTML = `
        <div class="text-[11px] font-bold uppercase tracking-wider font-mono flex items-center gap-2" style="color: var(--text-subtle);">
          <span class="w-1.5 h-1.5 rounded-full bg-indigo-500"></span>
          <span>Evaluated Material Preview</span>
        </div>
        <p class="text-xs leading-relaxed whitespace-pre-line break-words" style="color: var(--text-secondary);">${escapeHtml(data.input_preview)}</p>
      `;
      matchesContainer.appendChild(previewBox);
    }

    // 2. Explainability Signals
    if (Array.isArray(data.explanations) && data.explanations.length > 0) {
      const expBox = document.createElement("div");
      expBox.className = "p-4 rounded-xl mono-card-subtle space-y-2";
      expBox.innerHTML = `
        <div class="text-[11px] font-bold uppercase tracking-wider font-mono flex items-center gap-2" style="color: var(--text-main);">
          <span class="w-1.5 h-1.5 rounded-full" style="background: var(--text-main);"></span>
          <span>Detected Linguistic &amp; Stylistic Patterns</span>
        </div>
        <ul class="list-disc list-inside text-xs space-y-1.5 pl-1 leading-relaxed" style="color: var(--text-secondary);">
          ${data.explanations.map(item => `<li>${escapeHtml(item)}</li>`).join("")}
        </ul>
      `;
      matchesContainer.appendChild(expBox);
    }

    // 3. Matched Ground Truth Articles / Live Web Sources with Rich Metadata
    const matches = data.actual_news_matches || [];
    if (Array.isArray(matches) && matches.length > 0) {
      matches.forEach(item => {
        const card = document.createElement("div");
        card.className = "p-4 rounded-xl mono-card-subtle space-y-2 transition hover:translate-y-[-1px]";
        if (typeof item === "string") {
          card.textContent = item;
        } else {
          const title = escapeHtml(item.title || item.headline || "Verified Historical Match");
          const snippet = escapeHtml(item.content || item.text || item.snippet || "");
          const score = item.similarity_score ? `${Math.round(Number(item.similarity_score) * 100)}% Match` : "";
          const sourceLabel = item.source_label ? escapeHtml(item.source_label) : "Verified Record";
          const isWeb = item.source_type === "live_web_search";
          const subject = item.subject ? escapeHtml(item.subject) : "";
          const pubDate = item.date ? escapeHtml(item.date) : "";
          const safeUrl = sanitizeHttpUrl(item.url);

          const metaBadges = [
            `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${isWeb ? "badge-sky" : "badge-emerald"}">${sourceLabel}</span>`,
            subject ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono pill-theme">${subject}</span>` : "",
            pubDate ? `<span class="text-[10px] font-mono" style="color: var(--text-muted);">${pubDate}</span>` : "",
            score ? `<span class="ml-auto text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-400">${score}</span>` : ""
          ].filter(Boolean).join("");

          card.innerHTML = `
            <div class="flex flex-wrap items-center gap-1.5">${metaBadges}</div>
            <div class="font-bold text-xs leading-snug" style="color: var(--text-main);">
              ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="hover:underline">${title}</a>` : title}
            </div>
            <p class="text-xs leading-relaxed" style="color: var(--text-secondary);">${snippet}</p>
          `;
        }
        matchesContainer.appendChild(card);
      });
    } else {
      const emptyNote = document.createElement("p");
      emptyNote.className = "text-xs font-mono p-2";
      emptyNote.style.color = "var(--text-muted)";
      emptyNote.textContent = isFake
        ? "No matching verified article found in local corpus."
        : (isUnverified
          ? "Models are uninitialized or input yielded insufficient empirical correlation."
          : "Claim verified as authentic by the bilingual ML classification pipeline.");
      matchesContainer.appendChild(emptyNote);
    }

    // 4. Backend Diagnostic Note (if returned)
    if (data.note) {
      const noteEl = document.createElement("p");
      noteEl.className = "text-xs rounded-xl p-3 font-mono badge-amber leading-relaxed";
      noteEl.textContent = data.note;
      matchesContainer.appendChild(noteEl);
    }
  }

  const srcBadge = document.getElementById("sourceBadge");
  if (srcBadge) srcBadge.textContent = `${data.language || "Bilingual"} Hybrid Engine`;

  // Render deduplicated, protocol-verified ground-truth reference links
  const linksList = document.getElementById("linksList");
  const linksContainer = document.getElementById("linksContainer");
  if (linksList && linksContainer) {
    linksList.innerHTML = "";
    const seenUrls = new Set();
    const urls = [];

    const addUrl = (rawU, rawTitle) => {
      const safe = sanitizeHttpUrl(rawU);
      if (safe && !seenUrls.has(safe)) {
        seenUrls.add(safe);
        urls.push({ url: safe, title: rawTitle || safe });
      }
    };

    if (Array.isArray(data.sources)) {
      data.sources.forEach(s => {
        if (typeof s === "string") addUrl(s, s);
        else if (s && s.url) addUrl(s.url, s.title || s.url);
      });
    }
    if (Array.isArray(data.actual_news_matches)) {
      data.actual_news_matches.forEach(m => {
        if (m && m.url) addUrl(m.url, m.title || m.headline || m.url);
      });
    }

    if (urls.length > 0) {
      urls.forEach(u => {
        const li = document.createElement("li");
        li.innerHTML = `<a href="${escapeHtml(u.url)}" target="_blank" rel="noopener noreferrer" class="text-sky-600 dark:text-sky-400 hover:opacity-80 transition inline-flex items-center gap-1.5 break-all">
          <svg class="w-3.5 h-3.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>
          <span>${escapeHtml(u.title)}</span>
        </a>`;
        linksList.appendChild(li);
      });
      linksContainer.classList.remove("hidden");
    } else {
      linksContainer.classList.add("hidden");
    }
  }

  if (!skipHistorySave) {
    const label = data.input_preview || "Verified Claim";
    saveToHistory("text", label, conf, historyVerdict, data);
  }
}

// -------------------------------------------------------------
// LOCAL VERIFICATION HISTORY (ZERO CLUTTER WHEN EMPTY)
// -------------------------------------------------------------
function loadVerificationHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveToHistory(kind, label, confidence, verdictTag, data) {
  try {
    const current = loadVerificationHistory();
    const snippet = String(label).replace(/\s+/g, " ").trim().slice(0, 58);
    const entry = {
      kind,
      snippet: snippet || "Assessment",
      confidence,
      verdictTag,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      data
    };
    const next = [entry, ...current].slice(0, MAX_HISTORY_ITEMS);
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    renderVerificationHistory();
  } catch (_) {}
}

function renderVerificationHistory() {
  const section = document.getElementById("historySection");
  const list = document.getElementById("historyList");
  if (!section || !list) return;

  const items = loadVerificationHistory();
  if (items.length === 0) {
    section.classList.add("hidden");
    list.innerHTML = "";
    return;
  }

  list.innerHTML = "";
  items.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.onclick = () => restoreHistoryItem(idx);
    btn.className = "text-left p-3 rounded-xl mono-card-subtle flex flex-col justify-between gap-1.5 cursor-pointer hover:border-indigo-400/50 transition";

    const tag = String(item.verdictTag || "").toUpperCase();
    let badgeClass = "badge-emerald";
    let dotClass = "bg-emerald-500";
    if (tag === "FAKE") {
      badgeClass = "badge-rose";
      dotClass = "bg-rose-500";
    } else if (tag === "UNVERIFIED" || tag === "EDITED") {
      badgeClass = "badge-amber";
      dotClass = "bg-amber-500";
    }

    btn.innerHTML = `
      <div class="flex items-center justify-between gap-2 w-full">
        <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${badgeClass}">
          <span class="w-1.5 h-1.5 rounded-full ${dotClass}"></span>
          <span>${escapeHtml(tag)}</span>
        </span>
        <span class="text-[10px] font-mono font-bold" style="color: var(--text-muted);">${escapeHtml(item.confidence)}% • ${escapeHtml(item.timestamp)}</span>
      </div>
      <div class="text-xs font-medium truncate w-full" style="color: var(--text-main);">${escapeHtml(item.snippet)}</div>
    `;
    list.appendChild(btn);
  });

  section.classList.remove("hidden");
}

function restoreHistoryItem(index) {
  const items = loadVerificationHistory();
  const item = items[index];
  const resultSection = document.getElementById("resultSection");
  if (!item || !item.data) return;

  hideError();
  if (item.kind === "image") {
    renderImageResults(item.data, true);
  } else {
    renderResults(item.data, true);
  }
  if (resultSection) {
    resultSection.classList.remove("hidden");
    resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function clearVerificationHistory() {
  try {
    localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch (_) {}
  renderVerificationHistory();
}

function copyJsonPayload(e) {
  if (e) e.stopPropagation();
  const rawJson = document.getElementById("rawJson");
  const code = rawJson ? rawJson.textContent : "";
  if (!navigator.clipboard) return;
  navigator.clipboard.writeText(code).then(() => {
    const btn = document.getElementById("copyJsonBtnText");
    const icon = document.getElementById("copyJsonIcon");
    if (btn) btn.textContent = "Copied!";
    if (icon) icon.innerHTML = `<polyline points="20 6 9 17 4 12"></polyline>`;
    setTimeout(() => {
      if (btn) btn.textContent = "Copy JSON";
      if (icon) icon.innerHTML = `<rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path>`;
    }, 2000);
  }).catch(() => {});
}

// Auto-initialize when DOM is ready
document.addEventListener("DOMContentLoaded", initDashboard);
