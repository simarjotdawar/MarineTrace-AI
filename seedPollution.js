/**
 * Seeds the SYNTHETIC pollution sample data (data/pollution/*.json) into MongoDB.
 * Records are labelled source.kind = "synthetic" and isSynthetic = true. Dates are shifted so the
 * newest records are recent (the files store "days_ago"). Idempotent: skipped if synthetic data exists.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config/env');
const m = require('../models/pollution');
const svc = require('../services/pollution/service');
const { DAY_MS } = require('../services/pollution/util');

const readJson = (f) => JSON.parse(fs.readFileSync(path.join(config.pollutionDataDir, f), 'utf8'));
const SRC = { kind: 'synthetic', name: 'MarineTrace synthetic sample generator (seed 42)', reference: 'scripts/generate_pollution_sample.py' };

const SAMPLE_REPORTS = [
  { type: 'plastic', locationName: 'Sample Beach (synthetic)', lat: 18.95, lon: 72.6, severity: 'high', daysAgo: 2, description: 'SAMPLE REPORT: Large amount of mixed plastic debris washed up along the tideline.' },
  { type: 'oil_spill', locationName: 'Sample Harbour (synthetic)', lat: 13.25, lon: 80.5, severity: 'medium', daysAgo: 4, description: 'SAMPLE REPORT: Thin oily sheen visible near moored boats.' },
  { type: 'water_quality', locationName: 'Sample Estuary (synthetic)', lat: 21.35, lon: 88.35, severity: 'medium', daysAgo: 6, description: 'SAMPLE REPORT: Water unusually cloudy with a strong smell after heavy rain.' },
  { type: 'plastic', locationName: 'Sample Fishing Port (synthetic)', lat: 11.15, lon: 75.05, severity: 'low', daysAgo: 9, description: 'SAMPLE REPORT: Discarded fishing nets and bottles near the jetty.' },
];

async function seedPollution({ admin, reporter, reset = false, analyze = false }) {
  if (reset) {
    await Promise.all([
      m.PollutionIncident.deleteMany({ isSynthetic: true }), m.WaterQualityMeasurement.deleteMany({ isSynthetic: true }),
      m.PollutionReport.deleteMany({ isSynthetic: true }), m.CleanupPriority.deleteMany({}), m.PollutionHotspot.deleteMany({}),
    ]);
  }
  if (await m.PollutionIncident.countDocuments({ isSynthetic: true })) {
    console.log('Pollution sample data already present (use --reset to recreate).');
    return;
  }
  const now = Date.now();
  const { config: cfg, version } = await svc.getConfigDoc();
  const incs = readJson('sample_incidents.json').incidents;
  await m.PollutionIncident.insertMany(incs.map((r, i) => ({
    type: r.type, title: r.title, description: r.description, severity: r.severity, lat: r.lat, lon: r.lon,
    observedAt: new Date(now - r.days_ago * DAY_MS),
    status: r.days_ago > 200 && i % 3 === 0 ? 'cleaned' : i % 11 === 0 ? 'in_progress' : 'open',
    plastic: { quantityKg: r.quantity_kg ?? null, debrisType: r.debris_type || '' }, oil: { areaKm2: r.area_km2 ?? null, oilType: r.oil_type || '' },
    ecosystem: r.ecosystem, reliability: r.reliability, source: SRC, verification: { status: 'not_required' }, isSynthetic: true, createdBy: admin._id,
  })));
  const wq = readJson('sample_water_quality.json').measurements;
  await m.WaterQualityMeasurement.insertMany(wq.map((r) => {
    const doc = { station: r.station, lat: r.lat, lon: r.lon, measuredAt: new Date(now - r.days_ago * DAY_MS), ph: r.ph ?? null, turbidityNtu: r.turbidity_ntu ?? null,
      dissolvedOxygenMgL: r.dissolved_oxygen_mg_l ?? null, temperatureC: r.temperature_c ?? null, salinityPsu: r.salinity_psu ?? null };
    return { ...doc, source: SRC, isSynthetic: true, createdBy: admin._id, classification: svc.classifyWaterDoc(doc, cfg, version) };
  }));
  if (reporter) {
    await m.PollutionReport.insertMany(SAMPLE_REPORTS.map((r) => ({ reporter: reporter._id, type: r.type, locationName: r.locationName, lat: r.lat, lon: r.lon,
      description: r.description, severity: r.severity, observedAt: new Date(now - r.daysAgo * DAY_MS), status: 'pending', isSynthetic: true })));
  }
  await svc.refreshPriorities();
  console.log(`Pollution sample data ready: ${incs.length} incidents, ${wq.length} water-quality measurements, ${reporter ? SAMPLE_REPORTS.length : 0} pending sample reports (all SYNTHETIC).`);

  if (analyze) {
    const ml = require('../controllers/pollutionMl');
    process.stdout.write('Running hotspot analysis (needs ML service)... ');
    try {
      const run = await ml.runHotspotAnalysis(admin._id, { epsKm: 60, minSamples: 4, weightBySeverity: false, includeRisk: true });
      console.log(`ok (${run.clusters.length} clusters)`);
    } catch (e) { console.log(`FAILED: ${e.message}`); }
  }
}

module.exports = { seedPollution };
