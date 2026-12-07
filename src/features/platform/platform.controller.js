'use strict';

const catchAsync = require('../../utils/catch-async');
const { ok } = require('../../utils/http-response');
const { pick } = require('../../utils/validation');
const service = require('./platform.service');

// GET /v1/public/platform — conteúdo da landing institucional (sem auth).
const publicLanding = catchAsync(async (req, res) => ok(res, await service.getPublicLanding()));

// GET /v1/platform/landing — o mesmo conteúdo para o formulário do /admin.
const getLanding = catchAsync(async (req, res) => ok(res, await service.getLanding()));

// PATCH /v1/platform/landing — grava banner, rodapé, frases e contato.
const updateLanding = catchAsync(async (req, res) => {
  const data = pick(req.body || {}, ['heroImageUrl', 'footerImageUrl', 'phrases', 'footerHeading', 'contact']);
  return ok(res, await service.updateLanding(data));
});

// POST /v1/platform/landing/image/:kind — upload da imagem do topo/rodapé.
const uploadLandingImage = catchAsync(async (req, res) => {
  const data = pick(req.body || {}, ['contentBase64', 'fileName', 'mimeType']);
  return ok(res, await service.uploadLandingImage(req.params.kind, data));
});

module.exports = { publicLanding, getLanding, updateLanding, uploadLandingImage };
