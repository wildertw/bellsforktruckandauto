// build-utils.js — Shared constants and helpers for all build scripts
const fs = require('fs');
const path = require('path');

// ── Asset cache-busting version (build timestamp) ──
const ASSET_VERSION = Date.now().toString(36);

/** Append ?v=<version> to a local asset path for cache busting */
function versioned(assetPath) {
  if (!assetPath || assetPath.startsWith('http') || assetPath.startsWith('data:')) return assetPath;
  const sep = assetPath.includes('?') ? '&' : '?';
  return `${assetPath}${sep}v=${ASSET_VERSION}`;
}

// ── Dealer constants ──
// Canonical origin. netlify.toml 301s the apex domain to www, so every canonical, og:url,
// JSON-LD URL, sitemap <loc> and feed link must use www, not a URL that redirects.
const SITE_URL = 'https://www.bellsforktruckandauto.com';
const DEALER_NAME = 'Bells Fork Truck & Auto';
const DEALER_PHONE = '(252) 496-0005';
const DEALER_PHONE_TEL = '+12524960005';
const DEALER_SMS_TEL = '+12529170551';
const DEALER_ADDRESS = '3840 Charles Blvd, Greenville, NC 27858';
const DEALER_STREET = '3840 Charles Blvd';
const DEALER_CITY = 'Greenville';
const DEALER_STATE = 'NC';
const DEALER_ZIP = '27858';
const DEALER_LAT = '35.5641462';
const DEALER_LNG = '-77.349267';
const DEALER_EMAIL = 'bellsforkautoandtruck@gmail.com';
const DEALER_FB = 'https://www.facebook.com/profile.php?id=61585590120772';
const VEHICLE_ASSET_DIR = path.join(__dirname, 'assets', 'vehicles');

// ── TECOBI (SMS / lead platform) ──
// Client ID assigned to this dealership by TECOBI. The widget script must be present on
// every public page or the CTA toggle classes and data-tecobi-embed containers do nothing.
const TECOBI_CLIENT_ID = '2966';
// Quick Qualify is only available when the 700 Credit integration is active for the
// dealership. Flip to false to drop every "Quickly Qualify" CTA in one place.
const TECOBI_QUICK_QUALIFY = true;

/**
 * The TECOBI widget include, exactly as the vendor documents it.
 * Goes immediately before </body>. Keep the id attribute and do not add defer —
 * the vendor's loader reads its own tag, and their support expects this snippet verbatim.
 * The 12 hand-maintained HTML pages carry this same literal; tests/tecobi-widget.test.mjs
 * pins them to this function so the two cannot drift apart.
 */
function tecobiWidgetTag() {
  return (
    '<script id="tecobi-widget-include" src="https://widget.tecobi.com/widget.js?clientId=' +
    TECOBI_CLIENT_ID +
    '"></script>'
  );
}

// ── Helpers ──

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/`/g, '&#96;');
}

const UPPER_WORDS = new Set([
  'BMW', 'GMC', 'RAM', 'AMG', 'GT', 'SRT', 'TRD',
  'GLA', 'GLB', 'GLC', 'GLE', 'GLK', 'GLS', 'CLA', 'CLS', 'SLK',
  'XLE', 'XSE', 'SE', 'LE', 'LT', 'LTZ', 'AWD', 'FWD', 'RWD', 'SUV',
]);

function normalizeVehicleText(str) {
  const s = String(str == null ? '' : str).trim().replace(/\s+/g, ' ');
  if (!s) return '';
  return s.toLowerCase().split(' ').filter(Boolean).map(function (word) {
    // Check uppercase exception (ignore hyphens for matching)
    var bare = word.replace(/-/g, '').toUpperCase();
    if (UPPER_WORDS.has(bare)) return bare;
    // Capitalize each hyphen-segment
    return word.split('-').map(function (seg) {
      if (!seg) return seg;
      return seg.charAt(0).toUpperCase() + seg.slice(1);
    }).join('-');
  }).join(' ');
}

// Keep backward-compatible alias
var titleCase = normalizeVehicleText;

function normalizeVehicleTitle(v) {
  var parts = [v.year, normalizeVehicleText(v.make), normalizeVehicleText(v.model)];
  return parts.filter(Boolean).join(' ').trim();
}

function formatMoney(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 'Call for Price';
  return `$${num.toLocaleString('en-US')}`;
}

// Dealer documentation fee added on top of every priced vehicle.
const DOC_FEE = 399;

/** Price plus DOC_FEE, or null when the vehicle has no numeric price. */
function priceWithDocFee(price) {
  const num = Number(price);
  if (!price || !Number.isFinite(num)) return null;
  return num + DOC_FEE;
}

function slugify(str) {
  return String(str || '').trim().replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function buildVDPSlug(v) {
  const parts = ['Used', v.year, normalizeVehicleText(v.make), normalizeVehicleText(v.model), v.trim, 'for-sale-in-Greenville-NC-27858']
    .filter(Boolean)
    .map(p => slugify(String(p)))
    .filter(Boolean);
  // Lowercase: Netlify serves paths in lowercase, so mixed-case links, canonicals and
  // sitemap entries would all point at an address that redirects.
  return parts.join('-').toLowerCase();
}

function buildVDPId(v) {
  return (v.stockNumber || v.vin || v.id || 'NA').toString().replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function buildVDPPath(v) {
  return `/vdp/${buildVDPId(v)}/${buildVDPSlug(v)}/`;
}

function todayISO() {
  return new Date().toISOString().split('T')[0];
}

// ── Image resolution ──

function buildLocalImageCandidates(name) {
  const raw = String(name || '').trim();
  if (!raw || raw.startsWith('http') || raw.startsWith('blob:')) return [];

  const out = [];
  const seen = new Set();
  const add = (candidate) => {
    const clean = String(candidate || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  const extMatch = raw.match(/^(.+?)(?:\.([a-z0-9]+))?$/i);
  const base = extMatch ? extMatch[1] : raw;
  const originalExt = extMatch && extMatch[2] ? extMatch[2].toLowerCase() : '';

  const baseVariants = [];
  const baseSeen = new Set();
  const addBase = (b) => {
    const clean = String(b || '').trim();
    if (!clean || baseSeen.has(clean)) return;
    baseSeen.add(clean);
    baseVariants.push(clean);
  };
  addBase(base);

  const zeroPadMatch = base.match(/^(.*?)([-_])0([1-9]\d*)$/);
  if (zeroPadMatch) {
    const prefix = zeroPadMatch[1];
    const sep = zeroPadMatch[2];
    const num = zeroPadMatch[3];
    const altSep = sep === '-' ? '_' : '-';
    addBase(`${prefix}${sep}${num}`);
    addBase(`${prefix}${altSep}${num}`);
  }

  const plainNumMatch = base.match(/^(.*?)([-_])([1-9]\d*)$/);
  if (plainNumMatch) {
    const prefix = plainNumMatch[1];
    const sep = plainNumMatch[2];
    const num = plainNumMatch[3];
    const altSep = sep === '-' ? '_' : '-';
    const padded = num.padStart(2, '0');
    addBase(`${prefix}${sep}${padded}`);
    addBase(`${prefix}${altSep}${num}`);
    addBase(`${prefix}${altSep}${padded}`);
  }

  const extList = [];
  const extSeen = new Set();
  const addExt = (ext) => {
    const clean = String(ext || '').toLowerCase();
    if (!clean || extSeen.has(clean)) return;
    extSeen.add(clean);
    extList.push(clean);
  };
  addExt(originalExt);
  ['png', 'jpg', 'jpeg', 'webp'].forEach(addExt);

  baseVariants.forEach((b) => {
    extList.forEach((ext) => add(`${b}.${ext}`));
  });

  return out;
}

function resolveInventoryImageName(name) {
  const raw = String(name || '').trim();
  if (!raw || raw.startsWith('http') || raw.startsWith('blob:')) return raw;
  const candidates = buildLocalImageCandidates(raw);
  for (const c of candidates) {
    if (fs.existsSync(path.join(VEHICLE_ASSET_DIR, c))) return c;
  }
  return raw;
}

function resolveImg(img, prefix) {
  if (!img) return '';
  if (img.startsWith('http')) return img;
  if (img.startsWith('blob:')) return `${prefix || ''}photos/${img.slice(5)}`;
  return `${prefix || ''}assets/vehicles/${img}`;
}

/**
 * <img> src (plus fallback) for a resized copy from Netlify Image CDN. Vehicle photos are stored
 * at full phone size, so cards and thumbnails ask the CDN for a smaller, modern-format copy.
 * If the CDN request fails (e.g. local dev server) the browser falls back to the original file.
 * Returns attribute text: src="..." onerror="..."
 */
function cdnImgAttrs(src, width) {
  if (!src) return 'src=""';
  if (/^https?:/i.test(src)) return `src="${escapeAttr(src)}"`;
  const local = '/' + String(src).replace(/^(\.\.?\/)+/, '').replace(/^\/+/, '');
  // Only uploaded photos (/photos/, served from Blobs at full size) go through the CDN;
  // files under /assets/ keep their own fallback handling.
  if (!local.startsWith('/photos/')) return `src="${escapeAttr(src)}"`;
  const cdn = `/.netlify/images?url=${encodeURIComponent(local)}&w=${width}&q=75`;
  return `src="${escapeAttr(cdn)}" onerror="this.onerror=null;this.src='${escapeAttr(local)}'"`;
}

function resolveImgAbs(img) {
  if (!img) return `${SITE_URL}/assets/hero/shop-front-og.jpg`;
  if (img.startsWith('http')) return img;
  if (img.startsWith('blob:')) return `${SITE_URL}/photos/${img.slice(5)}`;
  return `${SITE_URL}/assets/vehicles/${img}`;
}

// ── Vehicle type inference ──
// Many vehicles have type "used" instead of a proper category.
// This maps known models to truck/suv/car/diesel based on model name.

const TRUCK_MODEL_RE = /f[-\s]?150|f[-\s]?250|f[-\s]?350|f[-\s]?450|silverado|sierra|ram|tundra|tacoma|colorado|frontier|ranger|titan|gladiator|ridgeline|canyon/i;
const SUV_MODEL_RE = /tahoe|suburban|expedition|explorer|cherokee|wrangler|4runner|highlander|rav4|escape|equinox|terrain|pathfinder|pilot|bronco|yukon|durango|traverse|blazer|trailblazer|santa\s?fe|tucson|sorento|telluride|qx80|qx60|sequoia|armada|escalade|wagoneer|cayenne|nautilus|range\s?rover/i;
const CAR_MODEL_RE = /camaro|corvette|mustang|challenger|charger|camry|corolla|accord|civic|altima|maxima|wrx|impreza|legacy|jetta|passat|sonata|elantra|malibu|impala|fusion|focus|xjl|portfolio|thunderbird/i;

/** True for any diesel vehicle, whatever body style it is filed under. */
function isDieselVehicle(v) {
  return String(v.fuelType || '').toLowerCase().includes('diesel') ||
    String(v.type || '').toLowerCase().trim() === 'diesel';
}

/**
 * Body style for category pages: 'truck', 'suv', 'car', 'van', ...
 * The admin's type field wins, with two exceptions: "Diesel" is a fuel, not a body style, so the
 * model decides; and a full-size SUV filed as "Truck" (Tahoe, Yukon, Suburban...) is an SUV.
 * Use isDieselVehicle() for the diesel page, so a diesel pickup shows on both the trucks page
 * and the diesel page.
 */
function inferVehicleType(v) {
  const raw = String(v.type || '').toLowerCase().trim();
  const model = String(v.model || '').toLowerCase();

  if (raw === 'truck' && SUV_MODEL_RE.test(model)) return 'suv';
  if (raw === 'pickup') return 'truck';
  if (raw === 'crossover') return 'suv';
  if (raw === 'sedan' || raw === 'coupe') return 'car';
  if (raw && !['used', 'other', 'diesel'].includes(raw)) return raw;

  if (SUV_MODEL_RE.test(model)) return 'suv';
  if (TRUCK_MODEL_RE.test(model) || /\b(1500|2500|3500)\b/.test(model)) return 'truck';
  if (CAR_MODEL_RE.test(model)) return 'car';

  // Unknown model: diesels on this lot are almost always pickups
  if (isDieselVehicle(v)) return 'truck';
  return 'car';
}

// ── Color lookup integration ──
const { resolveVehicleColorDisplay, filterPublicImages } = require('./color-lookup');

// ── Load inventory helper ──

function loadAvailableVehicles() {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'inventory.json'), 'utf8'));
  return (data.vehicles || [])
    .filter(v => v.status === 'available' || !v.status)
    .map(v => {
      // Resolve image names and infer type
      if (v.images && v.images.length) {
        v.images = v.images.map(img => resolveInventoryImageName(img));
      }
      v._inferredType = inferVehicleType(v);

      // Resolve color display from all sources (paint code, OEM scan, name)
      v._colorDisplay = resolveVehicleColorDisplay(v);

      // Build public-facing images list (excludes OEM label photos)
      v._publicImages = filterPublicImages(v.images || [], v.photo_roles || []);

      return v;
    });
}

// ── Shared header: Connect icons, centred logo, phone + address ──
// Used by vehicle pages, category landing pages and form pages so they match the main site.
function identityBarHTML(prefix = '/') {
  const ASSET_PREFIX = prefix;
  return `  <!-- TOP IDENTITY BAR -->
  <div class="site-identity-bar bg-white border-bottom py-3" style="position:relative;">
    <div class="container">
      <div class="d-flex align-items-center justify-content-between gap-3">
        <div class="d-flex flex-column align-items-start gap-1" style="min-width:120px;">
          <span class="fw-bold text-muted" style="font-size:.7rem;letter-spacing:.1em;text-transform:uppercase;">Connect</span>
          <div class="d-flex gap-2 align-items-center">
            <a href="${DEALER_FB}" target="_blank" aria-label="Facebook"
               style="display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:5px;background:#1877f2;color:#fff;text-decoration:none;">
              <svg width="17" height="17" fill="currentColor" viewBox="0 0 16 16"><path d="M16 8.049c0-4.446-3.582-8.05-8-8.05C3.58 0-.002 3.603-.002 8.05c0 4.017 2.926 7.347 6.75 7.951v-5.625h-2.03V8.05H6.75V6.275c0-2.017 1.195-3.131 3.022-3.131.876 0 1.791.157 1.791.157v1.98h-1.009c-.993 0-1.303.621-1.303 1.258v1.51h2.218l-.354 2.326H9.25V16c3.824-.604 6.75-3.934 6.75-7.951z"/></svg>
            </a>
            <a href="https://www.instagram.com/bellsforktruckandauto" target="_blank" aria-label="Instagram"
               style="display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:5px;background:radial-gradient(circle at 30% 107%,#fdf497 0%,#fd5949 45%,#d6249f 60%,#285AEB 90%);color:#fff;text-decoration:none;">
              <svg width="17" height="17" fill="currentColor" viewBox="0 0 16 16"><path d="M8 0C5.829 0 5.556.01 4.703.048 3.85.088 3.269.222 2.76.42a3.9 3.9 0 0 0-1.417.923A3.9 3.9 0 0 0 .42 2.76C.222 3.268.087 3.85.048 4.7.01 5.555 0 5.827 0 8.001c0 2.172.01 2.444.048 3.297.04.852.174 1.433.372 1.942.205.526.478.972.923 1.417.444.445.89.719 1.416.923.51.198 1.09.333 1.942.372C5.555 15.99 5.827 16 8 16s2.444-.01 3.298-.048c.851-.04 1.434-.174 1.943-.372a3.9 3.9 0 0 0 1.416-.923c.445-.445.718-.891.923-1.417.197-.509.332-1.09.372-1.942C15.99 10.445 16 10.173 16 8s-.01-2.445-.048-3.299c-.04-.851-.175-1.433-.372-1.941a3.9 3.9 0 0 0-.923-1.417A3.9 3.9 0 0 0 13.24.42c-.51-.198-1.092-.333-1.943-.372C10.443.01 10.172 0 7.998 0h.003zm-.717 1.442h.718c2.136 0 2.389.007 3.232.046.78.035 1.204.166 1.486.275.373.145.64.319.92.599.28.28.453.546.598.92.11.281.24.705.275 1.485.039.843.047 1.096.047 3.231s-.008 2.389-.047 3.232c-.035.78-.166 1.203-.275 1.485a2.47 2.47 0 0 1-.599.919c-.28.28-.546.453-.92.598-.28.11-.704.24-1.485.276-.843.038-1.096.047-3.232.047s-2.39-.009-3.232-.047c-.78-.036-1.203-.166-1.485-.276a2.478 2.478 0 0 1-.92-.598 2.48 2.48 0 0 1-.6-.92c-.109-.281-.24-.705-.275-1.485-.038-.843-.046-1.096-.046-3.233 0-2.136.008-2.388.046-3.231.036-.78.166-1.204.276-1.486.145-.373.319-.64.599-.92.28-.28.546-.453.92-.598.282-.11.705-.24 1.485-.276.738-.034 1.024-.044 2.515-.045v.002zm4.988 1.328a.96.96 0 1 0 0 1.92.96.96 0 0 0 0-1.92zm-4.27 1.122a4.109 4.109 0 1 0 0 8.217 4.109 4.109 0 0 0 0-8.217zm0 1.441a2.667 2.667 0 1 1 0 5.334 2.667 2.667 0 0 1 0-5.334z"/></svg>
            </a>
            <a href="https://x.com/BellsForkAuto" target="_blank" aria-label="X"
               style="display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:5px;background:#000;color:#fff;text-decoration:none;">
              <svg width="15" height="15" fill="currentColor" viewBox="0 0 16 16"><path d="M12.6.75h2.454l-5.36 6.142L16 15.25h-4.937l-3.867-5.07-4.425 5.07H.316l5.733-6.57L0 .75h5.063l3.495 4.633L12.601.75Zm-.86 13.028h1.36L4.323 2.145H2.865z"/></svg>
            </a>

            <a href="https://www.google.com/maps/place/Bells+Fork+Truck+and+Auto/@35.5641622,-77.367721,15z/data=!3m1!4b1!4m6!3m5!1s0x89aeddacc00176bf:0x2e8db9e8d1d56161!8m2!3d35.5641462!4d-77.349267!16s%2Fg%2F11yxj2p8q_?hl=en&entry=ttu&g_ep=EgoyMDI2MDIyNS4wIKXMDSoASAFQAw%3D%3D" target="_blank" rel="noreferrer" aria-label="Google Business"
               style="display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:5px;text-decoration:none;overflow:hidden;box-shadow:0 0 0 1px rgba(0,0,0,0.1);">
              <img src="${ASSET_PREFIX}assets/google-icon-color.png" alt="Google Business" width="34" height="34" style="display:block;">
            </a>
          </div>
        </div>
        <a href="${ASSET_PREFIX}index.html#top" class="text-decoration-none"
           style="position:absolute;left:50%;transform:translateX(-50%);">
          <img src="${ASSET_PREFIX}assets/logo.png" height="68" alt="${DEALER_NAME} Logo">
        </a>
        <div class="text-end ms-auto" style="min-width:160px;">
          <a href="tel:${DEALER_PHONE_TEL}" class="text-decoration-none fw-bold d-flex align-items-center justify-content-end gap-2" style="font-size:1.2rem;color:#111;">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" viewBox="0 0 16 16">
              <path fill-rule="evenodd" d="M1.885.511a1.745 1.745 0 0 1 2.61.163L6.29 2.98c.329.423.445.974.315 1.494l-.547 2.19a.678.678 0 0 0 .178.643l2.457 2.457a.678.678 0 0 0 .644.178l2.189-.547a1.745 1.745 0 0 1 1.494.315l2.306 1.794c.829.645.905 1.87.163 2.611l-1.034 1.034c-.74.74-1.846 1.065-2.877.702a18.634 18.634 0 0 1-7.01-4.42 18.634 18.634 0 0 1-4.42-7.009c-.362-1.03-.037-2.137.703-2.877L1.885.511z"/>
            </svg>
            ${DEALER_PHONE}
          </a>
          <a href="https://maps.google.com/?q=3840+Charles+Blvd+Greenville+NC" target="_blank"
             class="text-decoration-none text-muted d-flex align-items-start justify-content-end gap-1 mt-1" style="font-size:.82rem;line-height:1.5;">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" class="flex-shrink-0 mt-1" viewBox="0 0 16 16">
              <path d="M8 16s6-5.686 6-10A6 6 0 0 0 2 6c0 4.314 6 10 6 10zm0-7a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/>
            </svg>
            <span>${DEALER_STREET}<br>${DEALER_CITY}, ${DEALER_STATE} ${DEALER_ZIP}</span>
          </a>
        </div>
      </div>
    </div>
  </div>`;
}

module.exports = {
  ASSET_VERSION, versioned,
  SITE_URL, DEALER_NAME, DEALER_PHONE, DEALER_PHONE_TEL, DEALER_SMS_TEL,
  DEALER_ADDRESS, DEALER_STREET, DEALER_CITY, DEALER_STATE, DEALER_ZIP,
  DEALER_LAT, DEALER_LNG, DEALER_EMAIL, DEALER_FB, VEHICLE_ASSET_DIR,
  TECOBI_CLIENT_ID, TECOBI_QUICK_QUALIFY, tecobiWidgetTag,
  identityBarHTML,
  escapeHtml, escapeAttr, titleCase, normalizeVehicleText, normalizeVehicleTitle, formatMoney, DOC_FEE, priceWithDocFee, slugify,
  buildVDPSlug, buildVDPId, buildVDPPath, todayISO,
  buildLocalImageCandidates, resolveInventoryImageName, resolveImg, resolveImgAbs, cdnImgAttrs,
  inferVehicleType, isDieselVehicle, loadAvailableVehicles,
  resolveVehicleColorDisplay, filterPublicImages,
};
