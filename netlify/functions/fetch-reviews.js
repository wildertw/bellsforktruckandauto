/**
 * Bells Fork Truck & Auto — Fetch Reviews Function
 * GET /.netlify/functions/fetch-reviews
 *
 * Fetches 5-star reviews from Google Places, masks full names for privacy,
 * and caches results in Netlify Blobs (refreshes every 24 hours).
 *
 * Credentials (first that works wins):
 *   1. GOOGLE_PLACES_API_KEY + GOOGLE_PLACE_ID env vars
 *   2. Key / Place ID saved in the admin dashboard (Settings → Google Reviews),
 *      stored in the "admin-config" blob under "admin-settings"
 *
 * For each set of credentials the legacy Place Details API is tried first,
 * then Places API (New). Google lets a key's project have either one enabled,
 * and the legacy API can no longer be turned on for new projects.
 *
 * When Google refuses every attempt, the last good result is served from the
 * cache (however old) so the site keeps showing reviews, and the Google status
 * codes are returned (never the key or Google's error text) so the cause can be
 * seen without reading function logs. Where Google says why, a short reason
 * code is added after the status, e.g. "env:new:PERMISSION_DENIED/BILLING_DISABLED".
 *
 * Optional env var:
 *   REVIEW_CACHE_HOURS — Cache duration in hours (default: 24)
 */

const { blobStore: sharedBlobStore } = require('../lib/blobStore');

function blobStore(name) {
  try { return sharedBlobStore(name); } catch { return null; }
}

const ALLOWED_ORIGINS = new Set([
  'https://bellsforktruckandauto.com',
  'https://www.bellsforktruckandauto.com',
  'https://bellsforktruckandauto.netlify.app',
]);

function corsHeaders(event) {
  const origin = ((event && event.headers) || {}).origin || '';
  const matched = ALLOWED_ORIGINS.has(origin) ? origin : 'https://bellsforktruckandauto.com';
  return {
    'Access-Control-Allow-Origin': matched,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function json(event, statusCode, body, extraHeaders) {
  return {
    statusCode,
    headers: { ...corsHeaders(event), 'Content-Type': 'application/json', ...(extraHeaders || {}) },
    body: JSON.stringify(body),
  };
}

const CACHE_KEY = 'google-reviews';
const DEFAULT_CACHE_HOURS = 24;
const FETCH_TIMEOUT_MS = 8000;

/**
 * Mask a full name for privacy: "Trey Wilder" → "Trey W."
 * If only one name, return as-is: "Trey" → "Trey"
 */
function maskName(fullName) {
  if (!fullName) return 'Anonymous';
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  const firstName = parts[0];
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return firstName + ' ' + lastInitial + '.';
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...(options || {}), signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Google's error text can hold URLs and project numbers, so only short,
// fixed reason codes are ever returned to the browser.
const LEGACY_REASONS = [
  [/referer restriction/i, 'REFERER_RESTRICTED'],
  [/not authorized to use this API key/i, 'KEY_APP_RESTRICTED'],
  [/enable billing/i, 'BILLING_DISABLED'],
  [/legacy API/i, 'LEGACY_API_NOT_ENABLED'],
  [/not authorized to use this API/i, 'API_NOT_ENABLED'],
  [/expired/i, 'KEY_EXPIRED'],
  [/key is invalid|invalid key|not valid/i, 'KEY_INVALID'],
];

function legacyReason(message) {
  if (!message) return '';
  for (const [pattern, code] of LEGACY_REASONS) {
    if (pattern.test(message)) return code;
  }
  return '';
}

/** Reason code from a Google API error (ErrorInfo.reason), e.g. SERVICE_DISABLED. */
function newApiReason(err) {
  const details = Array.isArray(err && err.details) ? err.details : [];
  for (const d of details) {
    if (d && typeof d.reason === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(d.reason)) return d.reason;
  }
  return '';
}

function withReason(status, reason) {
  return reason ? status + '/' + reason : status;
}

/** Legacy Place Details API. Returns { ok, status, place? }. */
async function fetchLegacy(apiKey, placeId) {
  // The legacy API only takes the key as a query parameter. It stays server-side.
  const url = 'https://maps.googleapis.com/maps/api/place/details/json' +
    '?place_id=' + encodeURIComponent(placeId) +
    '&fields=reviews,rating,user_ratings_total,name' +
    '&reviews_sort=newest' +
    '&key=' + encodeURIComponent(apiKey);

  const res = await fetchWithTimeout(url);
  if (!res.ok) return { ok: false, status: 'HTTP_' + res.status };

  const data = await res.json();
  if (data.status !== 'OK') {
    console.error('[fetch-reviews] legacy Places API:', data.status, data.error_message || '');
    return { ok: false, status: withReason(data.status || 'UNKNOWN', legacyReason(data.error_message)) };
  }

  const r = data.result || {};
  return {
    ok: true,
    status: 'OK',
    place: {
      name: r.name || '',
      rating: r.rating || 0,
      total: r.user_ratings_total || 0,
      reviews: (r.reviews || []).map(function (rv) {
        return {
          authorName: rv.author_name,
          rating: rv.rating,
          text: rv.text || '',
          time: rv.time,
          relativeTime: rv.relative_time_description || '',
        };
      }),
    },
  };
}

/** Places API (New). Returns { ok, status, place? }. */
async function fetchNew(apiKey, placeId) {
  const url = 'https://places.googleapis.com/v1/places/' + encodeURIComponent(placeId) + '?languageCode=en';
  const res = await fetchWithTimeout(url, {
    headers: {
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'displayName,rating,userRatingCount,reviews',
    },
  });

  let data = {};
  try { data = await res.json(); } catch { /* non-JSON body */ }

  if (!res.ok) {
    const err = data.error || {};
    console.error('[fetch-reviews] Places API (New):', res.status, err.status || '', err.message || '');
    return { ok: false, status: withReason(err.status || ('HTTP_' + res.status), newApiReason(err)) };
  }

  return {
    ok: true,
    status: 'OK',
    place: {
      name: (data.displayName && data.displayName.text) || '',
      rating: data.rating || 0,
      total: data.userRatingCount || 0,
      reviews: (data.reviews || []).map(function (rv) {
        const text = (rv.text && rv.text.text) || (rv.originalText && rv.originalText.text) || '';
        const published = rv.publishTime ? Date.parse(rv.publishTime) : NaN;
        return {
          authorName: rv.authorAttribution && rv.authorAttribution.displayName,
          rating: rv.rating,
          text: text,
          time: isNaN(published) ? 0 : Math.floor(published / 1000),
          relativeTime: rv.relativePublishTimeDescription || '',
        };
      }),
    },
  };
}

/** Credential sets to try, in order, without duplicates. */
async function loadCredentials() {
  const sets = [];
  const envKey = process.env.GOOGLE_PLACES_API_KEY;
  const envPlace = process.env.GOOGLE_PLACE_ID;
  if (envKey && envPlace) sets.push({ label: 'env', apiKey: envKey, placeId: envPlace });

  const configStore = blobStore('admin-config');
  if (configStore) {
    try {
      const raw = await configStore.get('admin-settings');
      const saved = raw ? JSON.parse(raw) : {};
      const key = saved.googleKey || envKey;
      const place = saved.placeId || envPlace;
      const isDup = sets.some(function (s) { return s.apiKey === key && s.placeId === place; });
      if (key && place && !isDup) sets.push({ label: 'admin', apiKey: key, placeId: place });
    } catch { /* no saved settings */ }
  }
  return sets;
}

async function loadManualReviews(store) {
  if (!store) return [];
  try {
    const raw = await store.get('manual-reviews');
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: corsHeaders(event), body: '' };
  }
  if (event.httpMethod !== 'GET') {
    return json(event, 405, { error: 'Method not allowed' });
  }

  const cacheHours = parseInt(process.env.REVIEW_CACHE_HOURS, 10) || DEFAULT_CACHE_HOURS;
  const store = blobStore('review-cache');

  // Cache first. Keep the entry even when stale so it can stand in if Google fails.
  let cached = null;
  if (store) {
    try {
      const raw = await store.get(CACHE_KEY);
      if (raw) cached = JSON.parse(raw);
    } catch { /* cache miss */ }
  }
  if (cached && Date.now() - (cached.fetchedAt || 0) < cacheHours * 60 * 60 * 1000) {
    return json(event, 200, {
      ok: true,
      reviews: cached.reviews,
      overallRating: cached.overallRating,
      totalRatings: cached.totalRatings,
      source: 'cache',
      fetchedAt: cached.fetchedAt,
    }, { 'X-Cache': 'HIT' });
  }

  const credentials = await loadCredentials();
  const manualReviews = await loadManualReviews(store);

  if (!credentials.length) {
    return json(event, 200, {
      ok: true,
      reviews: manualReviews,
      source: 'manual',
      message: 'Google Places API key or Place ID not set',
    });
  }

  // Try each credential set against both Google APIs until one works.
  const attempts = [];
  let place = null;
  for (const cred of credentials) {
    for (const api of [['legacy', fetchLegacy], ['new', fetchNew]]) {
      try {
        const result = await api[1](cred.apiKey, cred.placeId);
        attempts.push(cred.label + ':' + api[0] + ':' + result.status);
        if (result.ok) { place = result.place; break; }
      } catch (err) {
        attempts.push(cred.label + ':' + api[0] + ':' + (err && err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR'));
      }
    }
    if (place) break;
  }

  if (!place) {
    console.error('[fetch-reviews] all Google attempts failed:', attempts.join(', '));

    // Serve the last good result, however old, rather than nothing.
    if (cached && Array.isArray(cached.reviews) && cached.reviews.length) {
      return json(event, 200, {
        ok: true,
        reviews: cached.reviews,
        overallRating: cached.overallRating,
        totalRatings: cached.totalRatings,
        source: 'cache-stale',
        fetchedAt: cached.fetchedAt,
        googleStatus: attempts,
      }, { 'X-Cache': 'STALE' });
    }
    if (manualReviews.length) {
      return json(event, 200, { ok: true, reviews: manualReviews, source: 'manual', googleStatus: attempts });
    }
    return json(event, 502, { error: 'Failed to fetch reviews from Google', googleStatus: attempts });
  }

  const fiveStarReviews = place.reviews
    .filter(function (r) { return r.rating === 5; })
    .map(function (r) {
      return {
        author: maskName(r.authorName),
        rating: r.rating,
        text: r.text,
        time: r.time,
        relativeTime: r.relativeTime,
        source: 'google',
      };
    });

  const combined = fiveStarReviews.concat(manualReviews);
  combined.sort(function (a, b) { return (b.time || 0) - (a.time || 0); });

  const fetchedAt = Date.now();
  if (store) {
    try {
      await store.set(CACHE_KEY, JSON.stringify({
        reviews: combined,
        fetchedAt: fetchedAt,
        overallRating: place.rating,
        totalRatings: place.total,
        businessName: place.name,
      }));
    } catch { /* cache write failed, non-fatal */ }
  }

  return json(event, 200, {
    ok: true,
    reviews: combined,
    overallRating: place.rating,
    totalRatings: place.total,
    source: 'google',
    fetchedAt: fetchedAt,
  }, { 'X-Cache': 'MISS' });
};

// Exposed for tests.
exports._internal = { maskName, legacyReason, newApiReason };
