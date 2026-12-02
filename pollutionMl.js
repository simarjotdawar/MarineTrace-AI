/** Bridges the pollution module to the Python ML service (hotspots, risk, water anomalies). */
const m = require('../models/pollution');
const ml = require('../services/mlClient');
const { AppError, asyncHandler } = require('../middleware');

const toMlIncident = (i) => ({ id: String(i._id), lat: i.lat, lon: i.lon, date: new Date(i.observedAt).toISOString(), severity: i.severity, type: i.type });
// Same, plus the attributes the severity classifier uses (quantity = plastic kg or oil area km2).
const toMlRecord = (i) => ({
  ...toMlIncident(i),
  quantity: i.type === 'plastic' ? (i.plastic && i.plastic.quantityKg) ?? null : i.type === 'oil_spill' ? (i.oil && i.oil.areaKm2) ?? null : null,
  ecosystem: i.ecosystem || 'none',
  reliability: typeof i.reliability === 'number' ? i.reliability : 0.5,
});

const { sourceSummary } = require('../services/pollution/analytics');

async function history() {
  return (await m.PollutionIncident.find({ 'verification.status': { $ne: 'rejected' } }, 'lat lon observedAt severity type source isSynthetic plastic oil ecosystem reliability').limit(5000).lean());
}

async function runHotspotAnalysis(userId, { epsKm, minSamples, weightBySeverity, includeRisk }) {
  const live = await m.PollutionIncident.find({ status: { $nin: ['cleaned', 'dismissed'] }, 'verification.status': { $ne: 'rejected' } }, 'lat lon observedAt severity type source isSynthetic').limit(20000).lean();
  if (live.length < minSamples) throw new AppError(422, `Need at least ${minSamples} active incidents to look for hotspots (found ${live.length}).`);
  const out = await ml.pollutionHotspots({ points: live.map(toMlIncident), eps_km: epsKm, min_samples: minSamples, weight_by_severity: weightBySeverity });
  const synthetic = new Set(live.filter((i) => i.isSynthetic).map((i) => String(i._id)));
  const clusters = out.clusters.map((c) => ({ ...c, nSynthetic: c.member_ids.filter((id) => synthetic.has(id)).length }));
  let risk = null;
  if (includeRisk && clusters.length) {
    try {
      const hist = await history();
      risk = await ml.pollutionRisk({ incidents: hist.map(toMlIncident), queries: clusters.map((c) => ({ id: `cluster-${c.label}`, lat: c.lat, lon: c.lon })), as_of: new Date().toISOString() });
      if (risk.status === 'ok') {
        const byId = new Map(risk.predictions.map((p) => [p.id, p]));
        for (const c of clusters) { const p = byId.get(`cluster-${c.label}`); if (p && p.status === 'ok') c.risk = { probability: p.probability_high_or_critical, spread: p.spread, range: p.range_10_90 }; }
      }
    } catch (e) { risk = { status: 'unavailable', message: e.message }; }
  }
  const run = await m.PollutionHotspot.create({
    createdBy: userId, params: out.params, nPoints: out.n_points, nNoise: out.n_noise, clusters, dataSources: sourceSummary(live),
    risk: risk ? { status: risk.status, validation: risk.validation, message: risk.message, uncertainty_note: risk.uncertainty_note, feature_importance_top: risk.feature_importance_top } : null,
    note: out.score_note,
  });
  return run;
}
exports.runHotspotAnalysis = runHotspotAnalysis;

exports.hotspots = asyncHandler(async (req, res) => res.status(201).json(await runHotspotAnalysis(req.user._id, req.body)));

exports.latestHotspots = asyncHandler(async (_req, res) => {
  const run = await m.PollutionHotspot.findOne().sort({ createdAt: -1 }).lean();
  res.json({ run: run ? { ...run, clusters: run.clusters.map(({ member_ids, ...c }) => ({ ...c, nMembers: member_ids ? member_ids.length : c.n_incidents })) } : null });
});

exports.risk = asyncHandler(async (req, res) => {
  const hist = await history();
  const out = await ml.pollutionRisk({
    incidents: hist.map(toMlIncident), queries: req.body.points, radius_km: req.body.radiusKm, window_days: req.body.windowDays, as_of: new Date().toISOString(),
  });
  res.json({ ...out, dataSources: sourceSummary(hist), containsSyntheticTrainingData: hist.some((i) => i.isSynthetic),
    disclaimer: 'Model output estimated from the records currently stored. It is a statistical estimate, not a verified assessment; see "validation" for how it performed on a held-out later period.' });
});

exports.severity = asyncHandler(async (req, res) => {
  const hist = await history();
  const out = await ml.pollutionSeverity({
    incidents: hist.map(toMlRecord),
    queries: req.body.points.map((p) => ({ id: p.id, lat: p.lat, lon: p.lon, type: p.type,
      quantity: p.type === 'plastic' ? p.quantityKg ?? null : p.type === 'oil_spill' ? p.areaKm2 ?? null : null, ecosystem: p.ecosystem || 'none', reliability: p.reliability ?? 0.5 })),
    radius_km: req.body.radiusKm, window_days: req.body.windowDays, as_of: new Date().toISOString(),
  });
  res.json({ ...out, dataSources: sourceSummary(hist), containsSyntheticTrainingData: hist.some((i) => i.isSynthetic),
    sourceLabel: 'ai_predicted' });
});

exports.waterAnomalies = asyncHandler(async (req, res) => {
  const rows = await m.WaterQualityMeasurement.find({}).sort({ measuredAt: 1 }).limit(50000).lean();
  if (rows.length < 8) throw new AppError(422, 'Not enough water-quality measurements to analyse.');
  const dataSources = sourceSummary(rows, 'measuredAt');
  const out = await ml.pollutionWaterAnomalies({
    rows: rows.map((r) => ({ id: String(r._id), station: r.station, ph: r.ph, turbidity_ntu: r.turbidityNtu, dissolved_oxygen_mg_l: r.dissolvedOxygenMgL, temperature_c: r.temperatureC, salinity_psu: r.salinityPsu })),
    z_threshold: req.body.zThreshold, contamination: req.body.contamination,
  });
  const runAt = new Date();
  await m.WaterQualityMeasurement.updateMany({ anomaly: { $ne: null } }, { $set: { anomaly: null } });
  const ops = out.flags.map((f) => ({ updateOne: { filter: { _id: f.id }, update: { $set: { anomaly: { flagged: true, methods: f.methods, parameters: f.parameters, runAt } } } } }));
  if (ops.length) await m.WaterQualityMeasurement.bulkWrite(ops);
  const flaggedRows = rows.filter((r) => out.flags.some((f) => f.id === String(r._id))).slice(0, 50);
  res.json({ ...out, dataSources, sample: flaggedRows.map((r) => ({ id: r._id, station: r.station, measuredAt: r.measuredAt, flags: out.flags.find((f) => f.id === String(r._id)) })) });
});
