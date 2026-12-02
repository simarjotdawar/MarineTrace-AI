/** Admin-triggered imports from external public sources. Currently: NOAA NDBC buoy sea-surface temperature. */
const axios = require('axios');
const m = require('../models/pollution');
const svc = require('../services/pollution/service');
const ndbc = require('../services/pollution/ndbc');
const { AppError, asyncHandler } = require('../middleware');

// `http` is injectable so tests can run without internet.
exports.http = axios;

exports.importNdbc = asyncHandler(async (req, res) => {
  const { station, lat, lon, limit } = req.body;
  let fetched;
  try {
    fetched = await ndbc.fetchStation(station, exports.http);
  } catch (e) {
    throw new AppError(502, `Could not download NDBC data for station ${station.toUpperCase()} (${e.message}). Check the station id and the server's internet access. Nothing was imported.`);
  }
  let rows;
  try { rows = ndbc.parseRealtime(fetched.text, { limit }); } catch (e) { throw new AppError(422, e.message); }
  if (!rows.length) throw new AppError(422, 'The file contains no usable water-temperature readings (all missing or out of range).');

  const stationName = `NDBC ${station.toUpperCase()}`;
  const existing = new Set((await m.WaterQualityMeasurement.find({ station: stationName, measuredAt: { $in: rows.map((r) => r.measuredAt) } }, 'measuredAt').lean()).map((d) => d.measuredAt.getTime()));
  const fresh = rows.filter((r) => !existing.has(r.measuredAt.getTime()));
  const { config, version } = await svc.getConfigDoc();
  if (fresh.length) {
    await m.WaterQualityMeasurement.insertMany(fresh.map((r) => {
      const doc = { station: stationName, lat, lon, measuredAt: r.measuredAt, ph: null, turbidityNtu: null, dissolvedOxygenMgL: null, temperatureC: r.temperatureC, salinityPsu: null };
      return { ...doc, source: { kind: 'measured', name: `NOAA NDBC realtime2, station ${station.toUpperCase()}`, reference: fetched.url }, isSynthetic: false, createdBy: req.user._id, classification: svc.classifyWaterDoc(doc, config, version) };
    }));
    await svc.refreshPriorities();
  }
  res.status(201).json({
    station: stationName, imported: fresh.length, skippedDuplicates: rows.length - fresh.length, newest: rows[0].measuredAt, oldest: rows[rows.length - 1].measuredAt,
    note: 'Only sea-surface temperature is imported. Temperature has no Good/Poor class unless you set a baseline in Settings, so these readings are classed "unknown" until then. Coordinates were supplied by you.',
    source: fetched.url,
  });
});
