const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const config = require('../config/env');
const { requireRole, validate, validId, AppError } = require('../middleware');
const v = require('../validators/pollution');
const c = require('../controllers/pollution');
const r = require('../controllers/pollutionReports');
const ml = require('../controllers/pollutionMl');
const integ = require('../controllers/pollutionIntegrations');

const router = express.Router(); // mounted under requireAuth in routes/index.js
const admin = requireRole('admin');

const IMAGE_LIMIT = 5 * 1024 * 1024;
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: IMAGE_LIMIT, files: 1, fields: 12 } });
const uploadImage = (req, res, next) => imageUpload.single('image')(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'Image too large (limit 5 MB)'));
  return next(new AppError(400, 'Upload failed: send one image in the "image" field'));
});

// The ML routes do real computation on all records: limit them per client (not applied in tests).
const mlLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, skip: () => config.isTest, message: { error: { message: 'Too many AI requests. Wait a minute and try again.' } } });
router.use('/ml', mlLimiter);

// configuration & integrations
router.get('/config', c.getConfig);
router.put('/config', admin, validate(v.configBody), c.putConfig);
router.post('/config/reset', admin, c.resetConfig);
router.get('/integrations', c.integrations);
router.post('/integrations/ndbc/import', admin, validate(v.ndbcBody), integ.importNdbc);

// dashboard, map, analytics
router.get('/summary', validate(v.summaryQuery, 'query'), c.summary);
router.get('/map', validate(v.mapQuery, 'query'), c.map);
router.get('/analytics', validate(v.rangeQuery, 'query'), c.analytics);

// incidents
router.get('/incidents', validate(v.incidentQuery, 'query'), c.listIncidents);
router.post('/incidents', admin, validate(v.incidentBody), c.createIncident);
router.get('/incidents/:id', validId(), c.getIncident);
router.put('/incidents/:id', admin, validId(), validate(v.incidentUpdate), c.updateIncident);
router.delete('/incidents/:id', admin, validId(), c.deleteIncident);

// priorities
router.get('/priorities', c.priorities);
router.post('/priorities/recompute', admin, c.recomputePriorities);

// water quality
router.get('/water-quality', validate(v.waterQuery, 'query'), c.listWater);
router.get('/water-quality/stations', c.waterStations);
router.post('/water-quality', admin, validate(v.waterBody), c.createWater);
router.put('/water-quality/:id', admin, validId(), validate(v.waterUpdate), c.updateWater);
router.delete('/water-quality/:id', admin, validId(), c.deleteWater);

// reports (any signed-in user may submit; only admins review)
router.get('/reports', validate(v.reportQuery, 'query'), r.list);
router.post('/reports', uploadImage, validate(v.reportBody), r.create);
router.get('/reports/:id', validId(), r.get);
router.get('/reports/:id/image', validId(), r.image);
router.patch('/reports/:id/review', admin, validId(), validate(v.reviewBody), r.review);
router.delete('/reports/:id', validId(), r.remove);

// AI / ML
router.post('/ml/hotspots', admin, validate(v.hotspotBody), ml.hotspots);
router.get('/ml/hotspots/latest', ml.latestHotspots);
router.post('/ml/risk', validate(v.riskBody), ml.risk);
router.post('/ml/severity', validate(v.severityBody), ml.severity);
router.post('/ml/water-anomalies', admin, validate(v.waterAnomalyBody), ml.waterAnomalies);

module.exports = router;
