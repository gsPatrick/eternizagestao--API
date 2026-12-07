'use strict';

/**
 * Landing INSTITUCIONAL da plataforma (eternizagestao.com.br) — conteúdo
 * editável pelo super_admin em /admin → Página inicial.
 *
 * Guardado em platform_settings (key = 'landing'), forma:
 *   { heroImageUrl, footerImageUrl,   // /files/... CRU (assinado só na leitura)
 *     phrases: [string],              // frases do título (máquina de escrever)
 *     footerHeading: string,          // título grande do rodapé
 *     contact: { email, whatsapp, phone, social: { instagram, ... } } }
 *
 * Campo vazio = o site usa o conteúdo padrão (arte e textos originais).
 */

const AppError = require('../../utils/app-error');
const { PlatformSetting } = require('../../models');
const storage = require('../../providers/storage');
const { normalizeSocial, readSocial } = require('../../utils/tenant-social');

const KEY = 'landing';

const IMAGE_FIELDS = { hero: 'heroImageUrl', footer: 'footerImageUrl' };
const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const IMAGE_MAX_BYTES = 12 * 1024 * 1024; // 12 MB
const IMAGE_URL_TTL_SECONDS = Number(process.env.LOGO_URL_TTL_SECONDS || 7 * 24 * 3600);

const MAX_PHRASES = 5;
const MAX_PHRASE_LEN = 90;
const MAX_HEADING_LEN = 140;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sign(fileUrl) {
  return fileUrl ? storage.signedUrl(fileUrl, { ttlSeconds: IMAGE_URL_TTL_SECONDS }) : null;
}

async function loadRow() {
  const [row] = await PlatformSetting.findOrCreate({ where: { key: KEY }, defaults: { key: KEY, value: {} } });
  return row;
}

// Frase do título: até 2 linhas (a quebra vira <br> no site), sem espaços sobrando.
function cleanPhrase(raw) {
  const lines = String(raw ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 2);
  const text = lines.join('\n');
  return text.length > MAX_PHRASE_LEN ? text.slice(0, MAX_PHRASE_LEN).trim() : text;
}

function cleanPhrases(list) {
  if (!Array.isArray(list)) return [];
  return list.map(cleanPhrase).filter(Boolean).slice(0, MAX_PHRASES);
}

function cleanText(raw, max) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max).trim() : s;
}

function cleanContact(input = {}) {
  const email = cleanText(input.email, 150).toLowerCase();
  if (email && !EMAIL_RE.test(email)) {
    throw AppError.badRequest('E-mail de contato inválido.', 'INVALID_EMAIL');
  }
  const whatsapp = String(input.whatsapp ?? '').replace(/\D/g, '').slice(0, 15);
  const phone = cleanText(input.phone, 30);
  return { email, whatsapp, phone, social: normalizeSocial(input.social) };
}

// Valor salvo → forma pública (imagens assinadas, campos sempre presentes).
function toPublic(value = {}) {
  const contact = value.contact || {};
  return {
    heroImageUrl: sign(value.heroImageUrl),
    footerImageUrl: sign(value.footerImageUrl),
    phrases: cleanPhrases(value.phrases),
    footerHeading: value.footerHeading || '',
    contact: {
      email: contact.email || '',
      whatsapp: contact.whatsapp || '',
      phone: contact.phone || '',
      social: readSocial({ social: contact.social }),
    },
  };
}

// Painel (/admin): a forma pública + os caminhos CRUS das imagens (o que o
// formulário devolve no PATCH — gravar a URL assinada a faria expirar).
function toAdmin(value = {}) {
  return {
    ...toPublic(value),
    heroImageUrlRaw: value.heroImageUrl || '',
    footerImageUrlRaw: value.footerImageUrl || '',
  };
}

async function getPublicLanding() {
  const row = await PlatformSetting.findOne({ where: { key: KEY } });
  return toPublic(row ? row.value : {});
}

async function getLanding() {
  const row = await loadRow();
  return toAdmin(row.value);
}

async function updateLanding(data = {}) {
  const row = await loadRow();
  const next = { ...(row.value || {}) };

  for (const field of Object.values(IMAGE_FIELDS)) {
    if (data[field] === undefined) continue;
    const raw = data[field] ? storage.rawFileUrl(String(data[field])) : '';
    // Só aceita arquivo do próprio storage (/files/...) — nada de URL externa.
    if (raw && !raw.startsWith('/files/')) {
      throw AppError.badRequest('Imagem inválida. Envie o arquivo pelo botão de upload.', 'INVALID_IMAGE_URL');
    }
    next[field] = raw || null;
  }
  if (data.phrases !== undefined) next.phrases = cleanPhrases(data.phrases);
  if (data.footerHeading !== undefined) next.footerHeading = cleanText(data.footerHeading, MAX_HEADING_LEN);
  if (data.contact !== undefined) next.contact = cleanContact(data.contact || {});

  row.value = next;
  row.changed('value', true);
  await row.save();
  return toAdmin(next);
}

/**
 * Upload da imagem do topo (hero) ou do rodapé da landing. Só sobe o arquivo e
 * devolve as URLs — quem grava no conteúdo é o PATCH (botão Salvar).
 */
async function uploadLandingImage(kind, { contentBase64, fileName, mimeType } = {}) {
  const field = IMAGE_FIELDS[kind];
  if (!field) throw AppError.badRequest("Imagem inválida. Use 'hero' ou 'footer'.", 'INVALID_IMAGE_KIND');
  if (!contentBase64) throw AppError.badRequest('Envie o arquivo da imagem (contentBase64).', 'MISSING_FILE');

  const mime = String(mimeType || '').toLowerCase();
  if (!IMAGE_MIME_TYPES.includes(mime)) {
    throw AppError.badRequest('Formato inválido. Envie PNG, JPEG ou WEBP.', 'INVALID_IMAGE_TYPE');
  }
  const buffer = Buffer.from(contentBase64, 'base64');
  if (!buffer.length) throw AppError.badRequest('Arquivo vazio ou inválido.', 'INVALID_FILE');
  if (buffer.length > IMAGE_MAX_BYTES) {
    throw AppError.badRequest('Imagem muito grande. O limite é 12 MB.', 'FILE_TOO_LARGE');
  }

  const saved = await storage.saveFile({
    tenantId: null, // pasta 'shared' — a imagem é da plataforma, não de uma cidade
    fileName: fileName || `landing-${kind}.jpg`,
    content: buffer,
    mimeType: mime,
  });
  return { [field]: sign(saved.fileUrl), [`${field}Raw`]: saved.fileUrl, fileUrl: saved.fileUrl };
}

module.exports = { getPublicLanding, getLanding, updateLanding, uploadLandingImage };
