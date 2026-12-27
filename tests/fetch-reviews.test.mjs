import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const FN_PATH = require.resolve('../netlify/functions/fetch-reviews');
const BLOB_PATH = require.resolve('../netlify/lib/blobStore');

function makeEvent(method = 'GET') {
  return { httpMethod: method, headers: { origin: 'https://www.bellsforktruckandauto.com' } };
}

// Load the handler with a fake blob store (stores: { name: { key: value } }).
function loadHandler(stores) {
  delete require.cache[FN_PATH];
  delete require.cache[BLOB_PATH];
  if (stores) {
    require.cache[BLOB_PATH] = {
      id: BLOB_PATH, filename: BLOB_PATH, loaded: true,
      exports: {
        blobStore(name) {
          const data = (stores[name] = stores[name] || {});
          return {
            get: async (k) => (k in data ? data[k] : null),
            set: async (k, v) => { data[k] = v; },
          };
        },
      },
    };
  }
  return require(FN_PATH).handler;
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const LEGACY_OK = {
  status: 'OK',
  result: {
    name: 'Bells Fork Truck & Auto', rating: 4.8, user_ratings_total: 40,
    reviews: [
      { author_name: 'Jane Smith', rating: 5, text: 'Great truck', time: 200, relative_time_description: 'a week ago' },
      { author_name: 'Bob Jones', rating: 3, text: 'OK', time: 300 },
    ],
  },
};

const NEW_OK = {
  displayName: { text: 'Bells Fork Truck & Auto' }, rating: 4.8, userRatingCount: 40,
  reviews: [
    { rating: 5, text: { text: 'Honest dealer' }, authorAttribution: { displayName: 'Sam Lee' },
      publishTime: '2026-12-01T00:00:00Z', relativePublishTimeDescription: '3 weeks ago' },
  ],
};

describe('fetch-reviews handler', () => {
  let fetchMock;
  beforeEach(() => {
    process.env.GOOGLE_PLACES_API_KEY = 'test-key';
    process.env.GOOGLE_PLACE_ID = 'test-place';
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.GOOGLE_PLACES_API_KEY;
    delete process.env.GOOGLE_PLACE_ID;
  });

  it('returns 5-star legacy reviews with masked names', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, LEGACY_OK));
    const handler = loadHandler({});
    const res = await handler(makeEvent());
    const body = JSON.parse(res.body);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('application/json');
    expect(body.source).toBe('google');
    expect(body.reviews).toHaveLength(1);
    expect(body.reviews[0].author).toBe('Jane S.');
    expect(body.overallRating).toBe(4.8);
  });

  it('falls back to Places API (New) when the legacy API is refused', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { status: 'REQUEST_DENIED', error_message: 'legacy not enabled' }))
      .mockResolvedValueOnce(jsonResponse(200, NEW_OK));
    const handler = loadHandler({});
    const res = await handler(makeEvent());
    const body = JSON.parse(res.body);
    expect(res.statusCode).toBe(200);
    expect(body.reviews[0].author).toBe('Sam L.');
    expect(body.reviews[0].text).toBe('Honest dealer');
    const [url, opts] = fetchMock.mock.calls[1];
    expect(url).toContain('places.googleapis.com/v1/places/test-place');
    expect(opts.headers['X-Goog-Api-Key']).toBe('test-key');
  });

  it('tries the key saved in the admin dashboard when the env key is refused', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { status: 'REQUEST_DENIED' }))
      .mockResolvedValueOnce(jsonResponse(403, { error: { status: 'PERMISSION_DENIED' } }))
      .mockResolvedValueOnce(jsonResponse(200, LEGACY_OK));
    const handler = loadHandler({ 'admin-config': { 'admin-settings': JSON.stringify({ googleKey: 'saved-key' }) } });
    const res = await handler(makeEvent());
    expect(res.statusCode).toBe(200);
    expect(fetchMock.mock.calls[2][0]).toContain('key=saved-key');
  });

  it('serves stale cached reviews when Google refuses everything', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { status: 'REQUEST_DENIED' }))
      .mockResolvedValueOnce(jsonResponse(403, { error: { status: 'PERMISSION_DENIED' } }));
    const stale = { reviews: [{ author: 'Old R.', rating: 5, text: 'Still good' }], fetchedAt: 1, overallRating: 4.7, totalRatings: 30 };
    const handler = loadHandler({ 'review-cache': { 'google-reviews': JSON.stringify(stale) } });
    const res = await handler(makeEvent());
    const body = JSON.parse(res.body);
    expect(res.statusCode).toBe(200);
    expect(body.source).toBe('cache-stale');
    expect(body.reviews[0].author).toBe('Old R.');
    expect(body.googleStatus).toEqual(['env:legacy:REQUEST_DENIED', 'env:new:PERMISSION_DENIED']);
  });

  it('returns 502 with Google status codes (never the key) when nothing is available', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { status: 'REQUEST_DENIED', error_message: 'The provided API key is expired.' }))
      .mockResolvedValueOnce(jsonResponse(400, { error: { status: 'INVALID_ARGUMENT', message: 'API key expired.' } }));
    const handler = loadHandler({});
    const res = await handler(makeEvent());
    expect(res.statusCode).toBe(502);
    expect(res.headers['Content-Type']).toBe('application/json');
    expect(res.body).not.toContain('test-key');
    expect(res.body).not.toContain('expired');
    expect(JSON.parse(res.body).googleStatus).toEqual(['env:legacy:REQUEST_DENIED/KEY_EXPIRED', 'env:new:INVALID_ARGUMENT']);
  });

  it('adds Google\'s reason code to the status, without Google\'s error text', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, {
        status: 'REQUEST_DENIED',
        error_message: 'You must enable Billing on the Google Cloud Project at https://console.cloud.google.com/project/_/billing/enable',
      }))
      .mockResolvedValueOnce(jsonResponse(403, { error: {
        status: 'PERMISSION_DENIED', message: 'Billing must be enabled for project 123456.',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'BILLING_DISABLED', metadata: { consumer: 'projects/123456' } }],
      } }));
    const handler = loadHandler({});
    const res = await handler(makeEvent());
    expect(JSON.parse(res.body).googleStatus).toEqual([
      'env:legacy:REQUEST_DENIED/BILLING_DISABLED',
      'env:new:PERMISSION_DENIED/BILLING_DISABLED',
    ]);
    expect(res.body).not.toContain('123456');
    expect(res.body).not.toContain('console.cloud.google.com');
  });

  it('maps legacy error messages to fixed reason codes', () => {
    const { legacyReason, newApiReason } = require(FN_PATH)._internal;
    expect(legacyReason('API keys with referer restrictions cannot be used with this API.')).toBe('REFERER_RESTRICTED');
    expect(legacyReason('This API project is not authorized to use this API.')).toBe('API_NOT_ENABLED');
    expect(legacyReason("You're calling a legacy API, which is not enabled for your project.")).toBe('LEGACY_API_NOT_ENABLED');
    expect(legacyReason('The provided API key is invalid.')).toBe('KEY_INVALID');
    expect(legacyReason('Something new')).toBe('');
    expect(newApiReason({ details: [{ reason: 'API_KEY_HTTP_REFERRER_BLOCKED' }] })).toBe('API_KEY_HTTP_REFERRER_BLOCKED');
    expect(newApiReason({ details: [{ reason: 'see https://example.com' }] })).toBe('');
  });

  it('serves a fresh cache without calling Google', async () => {
    const fresh = { reviews: [{ author: 'A B.', rating: 5, text: 'x' }], fetchedAt: Date.now(), overallRating: 5, totalRatings: 1 };
    const handler = loadHandler({ 'review-cache': { 'google-reviews': JSON.stringify(fresh) } });
    const res = await handler(makeEvent());
    expect(JSON.parse(res.body).source).toBe('cache');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
