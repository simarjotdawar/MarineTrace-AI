/** User pollution reports: submit (with optional image), list, review, delete. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config/env');
const m = require('../models/pollution');
const { AppError, asyncHandler } = require('../middleware');
const svc = require('../services/pollution/service');
const { sniffImage } = require('../services/pollution/imageCheck');

const imageDir = () => path.join(config.uploadDir, 'reports');
const STORED = /^[a-f0-9]{32}\.(jpg|png|webp)$/;

function pathFor(storedName) {
  if (!STORED.test(storedName || '')) throw new AppError(404, 'Not found'); // also blocks path traversal
  return path.join(imageDir(), storedName);
}
const removeQuiet = (storedName) => { try { if (STORED.test(storedName || '')) fs.unlinkSync(path.join(imageDir(), storedName)); } catch { /* already gone */ } };

const view = (r, reporterName) => ({
  id: r._id, type: r.type, locationName: r.locationName, lat: r.lat, lon: r.lon, description: r.description, severity: r.severity,
  observedAt: r.observedAt, status: r.status, reviewNote: r.reviewNote, reviewedAt: r.reviewedAt, incident: r.incident || null,
  isSynthetic: !!r.isSynthetic, hasImage: !!(r.image && r.image.storedName), imageSize: r.image && r.image.size, createdAt: r.createdAt,
  reporter: reporterName,
  label: r.status === 'pending' ? 'Unverified: awaiting review' : r.status === 'verified' ? 'Verified by an administrator' : 'Rejected by an administrator',
});

exports.create = asyncHandler(async (req, res) => {
  let image;
  if (req.file) {
    const kind = sniffImage(req.file.buffer);
    if (!kind) throw new AppError(400, 'Image must be a JPEG, PNG or WebP file');
    const storedName = `${crypto.randomBytes(16).toString('hex')}.${kind.ext}`;
    fs.mkdirSync(imageDir(), { recursive: true });
    fs.writeFileSync(path.join(imageDir(), storedName), req.file.buffer, { flag: 'wx', mode: 0o640 });
    image = { storedName, mime: kind.mime, size: req.file.size, sha256: crypto.createHash('sha256').update(req.file.buffer).digest('hex') };
  }
  const doc = await m.PollutionReport.create({ ...req.body, reporter: req.user._id, ...(image ? { image } : {}) });
  res.status(201).json(view(doc.toObject(), req.user.name));
});

exports.list = asyncHandler(async (req, res) => {
  const { scope, status, page, limit } = req.query;
  const isAdmin = req.user.role === 'admin';
  if (scope === 'all' && !isAdmin) throw new AppError(403, 'Insufficient permissions');
  const f = {};
  if (scope !== 'all') f.reporter = req.user._id;
  if (status) f.status = status;
  const [rows, total] = await Promise.all([
    m.PollutionReport.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('reporter', 'name').lean(), m.PollutionReport.countDocuments(f),
  ]);
  res.json({ items: rows.map((r) => view(r, r.reporter && r.reporter.name)), total, page, limit });
});

async function loadAllowed(req) {
  const r = await m.PollutionReport.findById(req.params.id).populate('reporter', 'name').lean();
  // Non-owners get 404 (not 403) so report ids cannot be probed.
  if (!r || (req.user.role !== 'admin' && String(r.reporter._id) !== String(req.user._id))) throw new AppError(404, 'Not found');
  return r;
}

exports.get = asyncHandler(async (req, res) => { const r = await loadAllowed(req); res.json(view(r, r.reporter.name)); });

exports.image = asyncHandler(async (req, res) => {
  const r = await loadAllowed(req);
  if (!r.image || !r.image.storedName) throw new AppError(404, 'This report has no image');
  const file = pathFor(r.image.storedName);
  if (!fs.existsSync(file)) throw new AppError(404, 'Image file is missing');
  res.set({ 'Content-Type': r.image.mime, 'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
});

exports.review = asyncHandler(async (req, res) => {
  const { decision, note } = req.body;
  const updated = await m.PollutionReport.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' }, // atomic: a report can be reviewed only once
    { $set: { status: decision, reviewNote: note, reviewedBy: req.user._id, reviewedAt: new Date() } }, { new: true }
  );
  if (!updated) {
    const exists = await m.PollutionReport.exists({ _id: req.params.id });
    throw new AppError(exists ? 409 : 404, exists ? 'This report has already been reviewed' : 'Not found');
  }
  let incident = null;
  if (decision === 'verified') {
    incident = await m.PollutionIncident.create({
      type: updated.type, title: `${updated.locationName || updated.type.replace('_', ' ')} (reported)`, description: updated.description, severity: updated.severity,
      lat: updated.lat, lon: updated.lon, observedAt: updated.observedAt, reliability: 0.8,
      source: { kind: 'verified', name: 'User report verified by an administrator', reference: String(updated._id) },
      verification: { status: 'verified', reviewedBy: req.user._id, reviewedAt: new Date(), note },
      report: updated._id, createdBy: updated.reporter, ecosystem: 'none',
    });
    updated.incident = incident._id;
    await updated.save();
    await svc.refreshPriorities([incident._id]);
  }
  res.json({ report: view(updated.toObject(), undefined), incidentId: incident ? incident._id : null });
});

exports.remove = asyncHandler(async (req, res) => {
  const r = await m.PollutionReport.findById(req.params.id);
  const isAdmin = req.user.role === 'admin';
  if (!r || (!isAdmin && String(r.reporter) !== String(req.user._id))) throw new AppError(404, 'Not found');
  if (!isAdmin && r.status !== 'pending') throw new AppError(409, 'Reviewed reports cannot be deleted by their author');
  if (r.image && r.image.storedName) removeQuiet(r.image.storedName);
  await r.deleteOne();
  res.json({ deleted: true });
});
