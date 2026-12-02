/**
 * Backend <-> ML wiring smoke test that needs NO npm/pip installs and NO MongoDB.
 *
 * It loads the REAL Express controller code (backend/src/controllers/pollutionMl.js plus the pure services) and sends
 * its REAL request payloads, built from the synthetic sample files, into the REAL ML endpoint functions (via
 * scripts/ml_bridge.py). Only these are replaced by stand-ins: MongoDB (in-memory arrays), the HTTP transport, and the
 * auth middleware. It therefore does NOT test Express routing, Mongoose, FastAPI, authentication or the network.
 *
 *   node scripts/contract_check.js          (needs Node 18+ and Python 3.11+ with pandas, numpy, scikit-learn, scipy, pydantic)
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const DAY = 86400000;
const sample = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'pollution', f), 'utf8'));
const now = Date.now();

// ---- in-memory stand-in for the Mongo collections (same shape the seed script writes) ----
const incidents = sample('sample_incidents.json').incidents.map((r, i) => ({
  _id: `inc${String(i).padStart(4, '0')}`, type: r.type, lat: r.lat, lon: r.lon, severity: r.severity, observedAt: new Date(now - r.days_ago * DAY),
  status: r.days_ago > 200 && i % 3 === 0 ? 'cleaned' : 'open', plastic: { quantityKg: r.quantity_kg ?? null }, oil: { areaKm2: r.area_km2 ?? null },
  ecosystem: r.ecosystem, reliability: r.reliability, source: { kind: 'synthetic' }, isSynthetic: true, verification: { status: 'not_required' },
}));
const water = sample('sample_water_quality.json').measurements.map((r, i) => ({
  _id: `wq${String(i).padStart(4, '0')}`, station: r.station, lat: r.lat, lon: r.lon, measuredAt: new Date(now - r.days_ago * DAY), ph: r.ph ?? null,
  turbidityNtu: r.turbidity_ntu ?? null, dissolvedOxygenMgL: r.dissolved_oxygen_mg_l ?? null, temperatureC: r.temperature_c ?? null, salinityPsu: r.salinity_psu ?? null,
  source: { kind: 'synthetic' }, isSynthetic: true,
}));
const chain = (rows) => ({ limit() { return this; }, sort() { return this; }, lean: async () => rows });
const fakeModels = {
  PollutionIncident: { find: (f = {}) => chain(incidents.filter((d) => !(f.status && f.status.$nin && f.status.$nin.includes(d.status)))) },
  WaterQualityMeasurement: { find: () => chain(water), updateMany: async () => ({}), bulkWrite: async (ops) => { fakeModels._bulk = ops; } },
  PollutionHotspot: { create: async (doc) => ({ ...doc, _id: 'run1', createdAt: new Date() }) },
};
let lastTransport = null;
const fakeMl = {};
for (const [fn, url] of [['pollutionHotspots', '/v1/pollution/hotspots'], ['pollutionRisk', '/v1/pollution/risk'], ['pollutionSeverity', '/v1/pollution/severity'], ['pollutionWaterAnomalies', '/v1/pollution/water-anomalies']]) {
  fakeMl[fn] = async (body) => {
    const r = spawnSync(PY, [path.join(__dirname, 'ml_bridge.py'), url], { input: JSON.stringify(body), encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`ML bridge failed (${PY}): ${r.stderr || r.error}`);
    const out = JSON.parse(r.stdout);
    lastTransport = { url, status: out.status_code };
    if (out.status_code !== 200) throw Object.assign(new Error(`Analysis service: ${JSON.stringify(out.body.detail).slice(0, 300)}`), { status: out.status_code });
    return out.body;
  };
}
class AppError extends Error { constructor(status, message) { super(message); this.status = status; } }
const stubs = { 'models/pollution': fakeModels, 'services/mlClient': fakeMl, 'middleware/index': { AppError, asyncHandler: (f) => f } };
const origLoad = Module._load;
Module._load = function (request, parent, ...rest) {
  if (parent && /backend[\\/]src[\\/]controllers[\\/]pollutionMl\.js$/.test(parent.filename)) {
    const key = Object.keys(stubs).find((k) => request.replace(/\\/g, '/').replace(/^\.\.\//, '').replace(/\/index$/, '') === k.replace(/\/index$/, ''));
    if (key) return stubs[key];
  }
  return origLoad.call(this, request, parent, ...rest);
};
const ctrl = require(path.join(ROOT, 'backend', 'src', 'controllers', 'pollutionMl.js'));
Module._load = origLoad;

let passed = 0; const failures = [];
const check = (name, cond, extra) => { if (cond) { passed++; console.log(`ok    ${name}`); } else { failures.push(name); console.log(`FAIL  ${name}${extra ? ` -> ${extra}` : ''}`); } };
const has = (o, keys) => keys.filter((k) => o == null || !(k in o));
const call = async (fn, body) => { const res = { code: 200, json(x) { this.out = x; return this; }, status(c) { this.code = c; return this; } }; await fn({ body, user: { _id: 'u1' } }, res); return res; };

(async () => {
  // 1. hotspots (+ risk for each cluster, as the real controller does)
  const run = await ctrl.runHotspotAnalysis('u1', { epsKm: 60, minSamples: 4, weightBySeverity: true, includeRisk: true });
  check('hotspots: clusters found', run.clusters.length > 0, `n=${run.clusters.length}`);
  const c = run.clusters[0];
  check('hotspots: fields the dashboard and map read', has(c, ['label', 'rank', 'lat', 'lon', 'n_incidents', 'score', 'radius_km', 'type_counts', 'nSynthetic', 'member_ids']).length === 0, has(c, ['label', 'rank', 'lat', 'lon', 'n_incidents', 'score', 'radius_km', 'type_counts', 'nSynthetic', 'member_ids']).join());
  check('hotspots: every member id maps back to a stored incident', c.member_ids.every((id) => incidents.some((i) => i._id === id)));
  check('hotspots: data-source summary says synthetic', run.dataSources.nRecords > 0 && run.dataSources.byKind.synthetic === run.dataSources.nRecords);
  check('hotspots: per-cluster risk attached and in [0,1]', run.clusters.some((k) => k.risk && k.risk.probability >= 0 && k.risk.probability <= 1));

  // 2. risk lookup
  const risk = (await call(ctrl.risk, { points: [{ lat: 13.2, lon: 80.5, type: 'plastic' }], radiusKm: 75, windowDays: 90 })).out;
  check('risk: status ok with validation block', risk.status === 'ok' && !!risk.validation, risk.message);
  const rp = risk.predictions && risk.predictions[0];
  check('risk: prediction fields the page reads', !!rp && has(rp, ['status', 'probability_high_or_critical', 'spread', 'range_10_90']).length === 0);
  check('risk: probability within [0,1]', rp.probability_high_or_critical >= 0 && rp.probability_high_or_critical <= 1);
  check('risk: dataSources + synthetic flag + disclaimer present', risk.containsSyntheticTrainingData === true && !!risk.dataSources && !!risk.disclaimer);

  // 3. severity
  const sev = (await call(ctrl.severity, { points: [{ lat: 13.2, lon: 80.5, type: 'plastic', quantityKg: 300, ecosystem: 'mangrove', reliability: 0.5 }], radiusKm: 75, windowDays: 90 })).out;
  check('severity: status ok with validation', sev.status === 'ok' && !!sev.validation, sev.message);
  const sp = sev.predictions && sev.predictions[0];
  check('severity: suggested level is one of the four', !!sp && ['low', 'medium', 'high', 'critical'].includes(sp.suggested_severity));
  check('severity: probabilities sum to ~1', !!sp && Math.abs(Object.values(sp.probabilities).reduce((a, b) => a + b, 0) - 1) < 0.02);
  check('severity: validation compares with a baseline', 'accuracy' in sev.validation && 'accuracy_majority_baseline' in sev.validation && 'beats_baseline' in sev.validation);
  check('severity: labelled ai_predicted', sev.sourceLabel === 'ai_predicted');

  // 4. water anomalies
  const wa = (await call(ctrl.waterAnomalies, { zThreshold: 3.5, contamination: 0.03 })).out;
  check('water anomalies: flags returned (sample has injected extremes)', Array.isArray(wa.flags) && wa.flags.length > 0, `n=${wa.flags && wa.flags.length}`);
  check('water anomalies: flags written back for stored rows', Array.isArray(fakeModels._bulk) && fakeModels._bulk.length === wa.flags.length);
  check('water anomalies: dataSources present', !!wa.dataSources && wa.dataSources.nRecords === water.length);

  // 5. the ML side rejects bad input with 422, which mlClient turns into a clean message
  let err = null;
  try { await fakeMl.pollutionHotspots({ points: [], eps_km: -5, min_samples: 4, weight_by_severity: false }); } catch (e) { err = e; }
  check('validation: eps_km <= 0 rejected with 422', !!err && err.status === 422);
  err = null;
  try { await fakeMl.pollutionRisk({ incidents: 'nope', queries: [], }); } catch (e) { err = e; }
  check('validation: wrong types rejected with 422', !!err && err.status === 422);

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
