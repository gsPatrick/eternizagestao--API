'use strict';

const { Router } = require('express');
const controller = require('./platform.controller');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/authorize');

// Conteúdo da landing institucional: exclusivo da plataforma (super_admin).
const router = Router();
router.use(auth, authorize()); // authorize() sem roles => só super_admin passa
router.get('/landing', controller.getLanding);
router.patch('/landing', controller.updateLanding);
router.post('/landing/image/:kind', controller.uploadLandingImage);

module.exports = router;
