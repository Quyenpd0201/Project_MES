// Máy chung của tổ — gắn TRƯỚC requireAuth trong src/routes.js: dùng phiên riêng (stationAuth), không dùng phiên đăng nhập.
const express = require('express');
const rateLimit = require('express-rate-limit');
const requireAuth = require('../../core/requireAuth');
const team = require('../hr/team.route');
const { stationAuth } = require('./stationAuth');
const c = require('./stationController');

const router = express.Router();
const perStation = (max) => rateLimit({
  windowMs: 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `station:${req.station.jti}`,
  message: { message: 'Thao tác quá nhanh, vui lòng thử lại sau ít giây.' },
});

router.post('/station/open', requireAuth, team.requireTeamLeader, c.open);

// Phiên máy: danh sách tên, chấm công, kiểm PIN
router.post('/station/close', stationAuth('station'), c.close);
router.post('/station/identify', stationAuth('station'), perStation(30), c.identify);
router.use('/station/hr', stationAuth('station'), (req, res, next) => { req.url = `/hr${req.url}`; team(req, res, next); });

// Phiên công nhân: chỉ việc của mình
const worker = stationAuth('worker');
router.get('/station/tasks', worker, c.tasks);
router.put('/station/tasks/:taskId/status', worker, c.ownTask, c.setStatus);
router.get('/station/tasks/:taskId/rolls', worker, c.ownTask, c.rolls);
router.post('/station/tasks/:taskId/rolls', worker, c.ownTask, c.recordRolls);

module.exports = router;
