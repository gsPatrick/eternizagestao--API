'use strict';

const { Router } = require('express');
const controller = require('./platform.controller');
const rateLimit = require('../../middlewares/rate-limit');

// Leitura PÚBLICA do conteúdo da landing institucional (sem tenant, sem auth).
// Rate limit por-rota: o router é montado junto dos outros em /v1/public.
const router = Router();
const limiter = rateLimit({ windowMs: 60_000, max: 600, keyPrefix: 'public-platform' });
router.get('/platform', limiter, controller.publicLanding);

module.exports = router;
