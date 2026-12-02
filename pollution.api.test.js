/**
 * Pollution module: auth gating on every route and request-schema validation.
 * No MongoDB needed (schemas are exercised directly; gated routes are rejected before any query).
 */
const request = require('supertest');
const app = require('../src/app');
const v = require('../src/validators/pollution');

const ID = '507f1f77bcf86cd799439011';

describe('pollution routes require authentication', () => {
  test.each([
    ['get', '/api/pollution/summary'], ['get', '/api/pollution/map'], ['get', '/api/pollution/analytics'], ['get', '/api/pollution/incidents'],
    ['post', '/api/pollution/incidents'], ['get', `/api/pollution/incidents/${ID}`], ['put', `/api/pollution/incidents/${ID}`], ['delete', `/api/pollution/incidents/${ID}`],
    ['get', '/api/pollution/priorities'], ['post', '/api/pollution/priorities/recompute'], ['get', '/api/pollution/water-quality'], ['post', '/api/pollution/water-quality'],
    ['get', '/api/pollution/reports'], ['post', '/api/pollution/reports'], ['get', `/api/pollution/reports/${ID}/image`], ['patch', `/api/pollution/reports/${ID}/review`],
    ['get', '/api/pollution/config'], ['put', '/api/pollution/config'], ['post', '/api/pollution/ml/hotspots'], ['post', '/api/pollution/ml/risk'], ['post', '/api/pollution/ml/water-anomalies'],
    ['get', '/api/pollution/integrations'], ['post', '/api/pollution/ml/severity'], ['post', '/api/pollution/integrations/ndbc/import'],
  ])('%s %s -> 401 without a token', async (method, url) => {
    const res = await request(app)[method](url);
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBeDefined();
  });
});

describe('incident schema', () => {
  const ok = { type: 'plastic', title: 'Sample item', severity: 'high', lat: '12.5', lon: '75', observedAt: '2026-01-02', quantityKg: '40' };
  test('accepts a valid body and coerces form strings', () => {
    const r = v.incidentBody.safeParse(ok);
    expect(r.success).toBe(true);
    expect(r.data.lat).toBe(12.5);
    expect(r.data.quantityKg).toBe(40);
    expect(r.data.sourceKind).toBe('verified');
  });
  test.each([
    [{ lat: 91 }], [{ lat: '' }], [{ lon: null }], [{ lon: -181 }], [{ type: 'nuclear' }], [{ severity: 'extreme' }], [{ title: 'ab' }], [{ observedAt: '2999-01-01' }], [{ observedAt: 'not a date' }], [{ quantityKg: -5 }],
  ])('rejects %j', (patch) => {
    expect(v.incidentBody.safeParse({ ...ok, ...patch }).success).toBe(false);
  });
  test('empty quantity becomes null (unknown), not zero', () => {
    expect(v.incidentBody.safeParse({ ...ok, quantityKg: '' }).data.quantityKg).toBeNull();
  });
  test('partial update does not reset omitted fields', () => {
    const r = v.incidentUpdate.safeParse({ severity: 'low' });
    expect(r.success).toBe(true);
    expect(Object.keys(r.data)).toEqual(['severity']);
  });
  test('ai_predicted cannot be entered manually', () => {
    expect(v.incidentBody.safeParse({ ...ok, sourceKind: 'ai_predicted' }).success).toBe(false);
  });
});

describe('report schema', () => {
  const ok = { type: 'oil_spill', lat: '10', lon: '70', description: 'Dark slick near the jetty', severity: 'medium', observedAt: '2026-05-01' };
  test('valid', () => expect(v.reportBody.safeParse(ok).success).toBe(true));
  test('short description, bad coordinates, future date are rejected', () => {
    expect(v.reportBody.safeParse({ ...ok, description: 'oil' }).success).toBe(false);
    expect(v.reportBody.safeParse({ ...ok, lat: '120' }).success).toBe(false);
    expect(v.reportBody.safeParse({ ...ok, observedAt: '2999-01-01' }).success).toBe(false);
  });
  test('review decision must be verified or rejected', () => {
    expect(v.reviewBody.safeParse({ decision: 'verified' }).success).toBe(true);
    expect(v.reviewBody.safeParse({ decision: 'pending' }).success).toBe(false);
  });
});

describe('water-quality schema', () => {
  const base = { station: 'S1', lat: 10, lon: 70, measuredAt: '2026-05-01' };
  test('needs at least one parameter', () => expect(v.waterBody.safeParse(base).success).toBe(false));
  test('pH must be 0-14', () => {
    expect(v.waterBody.safeParse({ ...base, ph: 8.1 }).success).toBe(true);
    expect(v.waterBody.safeParse({ ...base, ph: 15 }).success).toBe(false);
  });
});

describe('query and ML schemas', () => {
  test('incident query defaults and limits', () => {
    const r = v.incidentQuery.safeParse({});
    expect(r.data).toMatchObject({ page: 1, limit: 25, sort: '-observedAt' });
    expect(v.incidentQuery.safeParse({ limit: '9999' }).success).toBe(false);
  });
  test('hotspot parameters are bounded; "false" strings are not truthy', () => {
    expect(v.hotspotBody.safeParse({}).data).toMatchObject({ epsKm: 60, minSamples: 4, weightBySeverity: false, includeRisk: true });
    expect(v.hotspotBody.safeParse({ weightBySeverity: 'false' }).data.weightBySeverity).toBe(false);
    expect(v.hotspotBody.safeParse({ epsKm: 0 }).success).toBe(false);
    expect(v.hotspotBody.safeParse({ minSamples: 1 }).success).toBe(false);
  });
  test('risk points are validated and capped', () => {
    expect(v.riskBody.safeParse({ points: [] }).success).toBe(false);
    expect(v.riskBody.safeParse({ points: [{ lat: 1, lon: 2 }] }).success).toBe(true);
    expect(v.riskBody.safeParse({ points: Array.from({ length: 101 }, () => ({ lat: 1, lon: 2 })) }).success).toBe(false);
  });
});

describe('severity and NDBC request schemas', () => {
  test('severity body: valid, coerced, bounded', () => {
    const r = v.severityBody.safeParse({ points: [{ lat: '12', lon: '75', type: 'plastic', quantityKg: '300', ecosystem: 'mangrove' }] });
    expect(r.success).toBe(true);
    expect(r.data.points[0].quantityKg).toBe(300);
    expect(r.data.radiusKm).toBe(75);
    for (const bad of [{ points: [] }, { points: [{ lat: 95, lon: 0, type: 'plastic' }] }, { points: [{ lat: 1, lon: 1, type: 'x' }] }, { points: [{ lat: 1, lon: 1, type: 'plastic', reliability: 2 }] }]) {
      expect(v.severityBody.safeParse(bad).success).toBe(false);
    }
  });
  test('ndbc body: station id must be 4-8 alphanumerics, coordinates required', () => {
    expect(v.ndbcBody.safeParse({ station: '41009', lat: 28.5, lon: -80.2 }).success).toBe(true);
    for (const bad of [{ station: '../x', lat: 1, lon: 1 }, { station: '41009', lat: '', lon: 1 }, { station: 'abc', lat: 1, lon: 1 }, { station: '41009', lat: 1, lon: 1, limit: 9999 }]) {
      expect(v.ndbcBody.safeParse(bad).success).toBe(false);
    }
  });
});
