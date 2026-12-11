'use strict';

const AppError = require('../../utils/app-error');
const storage = require('../../providers/storage');
const { readGeoreference, isTiff } = require('../../utils/geotiff');
const { rasterToWebImage } = require('../../utils/raster-to-web');
const {
  Cemetery, Orthophoto, MapPath, Grave, Block, Street, Lot,
  GraveStatus, Concession, Person, Deceased,
} = require('../../models');

// TTL longo (7 dias) para a URL assinada da ortofoto: é branding/mapa exibido via
// <img>/<iframe>, o painel rebusca fresco antes de expirar.
const ORTHO_TTL_SECONDS = Number(process.env.ORTHOPHOTO_URL_TTL_SECONDS || 7 * 24 * 3600);

// Serializa uma Orthophoto trocando o fileUrl cru (/files/...) pela URL ASSINADA.
function serializeOrthophoto(ortho) {
  if (!ortho) return ortho;
  const json = typeof ortho.toJSON === 'function' ? ortho.toJSON() : { ...ortho };
  if (json.fileUrl) json.fileUrl = storage.signedUrl(json.fileUrl, { ttlSeconds: ORTHO_TTL_SECONDS });
  return json;
}

async function assertCemetery(tenantId, cemeteryId) {
  const cemetery = await Cemetery.findOne({ where: { id: cemeteryId, tenantId } });
  if (!cemetery) throw AppError.notFound('Cemitério não encontrado.');
  return cemetery;
}

// ---- Ortofotos ----
async function listOrthophotos(tenantId, cemeteryId) {
  await assertCemetery(tenantId, cemeteryId);
  const rows = await Orthophoto.findAll({ where: { tenantId, cemeteryId }, order: [['createdAt', 'DESC']] });
  return rows.map(serializeOrthophoto);
}

// Valida o shape de corners { tl,tr,br,bl } com cada canto = [lat, lng].
/**
 * Ortofoto a EXIBIR no mapa.
 *
 * Não basta pegar a ativa: subir uma ortofoto nova a marca como ativa e desativa
 * a anterior, mas ela nasce SEM CANTOS — e sem cantos não há como desenhá-la.
 * O resultado era todo mapa (detalhe da sepultura, do sepultado e o público)
 * ficar cego assim que alguém subia um arquivo novo, mesmo havendo uma ortofoto
 * já posicionada e perfeitamente utilizável.
 *
 * Regra: a ativa POSICIONADA manda; na falta dela, a posicionada mais recente;
 * só então a ativa sem posição (para a tela saber que existe algo a posicionar).
 */
async function pickDisplayOrthophoto(tenantId, cemeteryId, extra = {}) {
  const todas = await Orthophoto.findAll({
    where: { tenantId, cemeteryId },
    order: [['isActive', 'DESC'], ['createdAt', 'DESC']],
    ...extra,
  });
  const comCantos = todas.filter((o) => o.corners);
  return comCantos.find((o) => o.isActive) || comCantos[0] || todas[0] || null;
}

function assertCorners(corners) {
  if (corners == null) return;
  const keys = ['tl', 'tr', 'br', 'bl'];
  const ok = corners && typeof corners === 'object' && keys.every((k) => {
    const c = corners[k];
    return Array.isArray(c) && c.length === 2 && c.every((n) => typeof n === 'number' && Number.isFinite(n));
  });
  if (!ok) {
    throw AppError.badRequest(
      'corners deve ser { tl:[lat,lng], tr:[lat,lng], br:[lat,lng], bl:[lat,lng] } com números.',
      'INVALID_CORNERS'
    );
  }
}

function assertOpacity(opacity) {
  if (opacity == null) return;
  if (typeof opacity !== 'number' || opacity < 0 || opacity > 1) {
    throw AppError.badRequest('opacity deve ser um número entre 0 e 1.', 'INVALID_OPACITY');
  }
}

// Zera isActive das demais ortofotos do cemitério, deixando só `keepId` ativa.
async function deactivateOthers(tenantId, cemeteryId, keepId) {
  await Orthophoto.update(
    { isActive: false },
    { where: { tenantId, cemeteryId, id: { [require('sequelize').Op.ne]: keepId } } }
  );
}

async function uploadOrthophoto(tenantId, cemeteryId, data) {
  await assertCemetery(tenantId, cemeteryId);
  assertCorners(data.corners);
  assertOpacity(data.opacity);
  let fileUrl = data.fileUrl;

  // Campos que o GeoTIFF preenche sozinho (quando for um GeoTIFF).
  let geo = null;

  if (data.content || data.contentBase64) {
    let content = data.content
      || (data.contentBase64 ? Buffer.from(data.contentBase64, 'base64') : null);
    let fileName = data.fileName || 'ortofoto.png';
    let mimeType = data.mimeType || 'image/png';

    // GEOTIFF: o ortomosaico do drone já sabe onde fica no mundo. Lendo isso, a
    // ortofoto nasce posicionada — sem ninguém encaixar a foto no mapa à mão,
    // e com a precisão da própria aerofotogrametria. Mas nenhum navegador
    // exibe TIFF, então convertemos a imagem para web e guardamos a convertida.
    if (content && isTiff(content)) {
      geo = readGeoreference(content);
      const web = await rasterToWebImage(content, geo || {});
      content = web.content;
      mimeType = web.mimeType;
      fileName = `${String(fileName).replace(/\.[^.]+$/, '')}.webp`;
    }

    const saved = await storage.saveFile({
      tenantId,
      fileName,
      content, // Buffer (upload binário) — sem inchaço do base64
      mimeType,
    });
    fileUrl = saved.fileUrl;
  }
  if (!fileUrl) throw AppError.badRequest('Informe o arquivo (binário/base64) ou fileUrl.', 'MISSING_FILE');

  const ortho = await Orthophoto.create({
    tenantId, cemeteryId, fileUrl,
    name: data.name,
    bounds: data.bounds,
    // O que veio do arquivo tem prioridade sobre o que veio da requisição: a
    // georreferência do GeoTIFF é medida, não estimada.
    corners: (geo && geo.corners) || data.corners,
    opacity: data.opacity,
    widthPx: (geo && geo.widthPx) || data.widthPx,
    heightPx: (geo && geo.heightPx) || data.heightPx,
    resolutionCmPx: (geo && geo.resolutionCmPx) || data.resolutionCmPx,
    capturedAt: data.capturedAt,
  });

  // apenas uma ortofoto ativa por cemitério
  if (data.setActive !== false) {
    await deactivateOthers(tenantId, cemeteryId, ortho.id);
    await ortho.update({ isActive: true });
  }
  return serializeOrthophoto(ortho);
}

async function updateOrthophoto(tenantId, id, data) {
  const ortho = await Orthophoto.findOne({ where: { id, tenantId } });
  if (!ortho) throw AppError.notFound('Ortofoto não encontrada.');
  assertCorners(data.corners);
  assertOpacity(data.opacity);
  // Só sobrescreve os campos presentes no payload (PATCH parcial).
  const patch = {};
  for (const key of ['name', 'bounds', 'corners', 'opacity', 'widthPx', 'heightPx', 'resolutionCmPx', 'capturedAt', 'isActive']) {
    if (data[key] !== undefined) patch[key] = data[key];
  }
  await ortho.update(patch);
  // Ao ativar via PATCH, garante unicidade da ortofoto ativa por cemitério.
  if (patch.isActive === true) await deactivateOthers(tenantId, ortho.cemeteryId, ortho.id);
  return serializeOrthophoto(ortho);
}

// fileUrl (/files/<tenant>/<arquivo>) → storagePath (<tenant>/<arquivo>), que é o
// que o provider de storage espera em deleteFile. URLs externas não têm arquivo
// local para apagar.
function storagePathFromFileUrl(fileUrl) {
  const p = String(fileUrl || '');
  if (!p || /^(https?:)?\/\//i.test(p) || p.startsWith('data:')) return null;
  const prefix = `${storage.PUBLIC_PREFIX}/`;
  const rel = (p.startsWith(prefix) ? p.slice(prefix.length) : p).replace(/^\/+/, '');
  return rel || null;
}

async function removeOrthophoto(tenantId, id) {
  const ortho = await Orthophoto.findOne({ where: { id, tenantId } });
  if (!ortho) throw AppError.notFound('Ortofoto não encontrada.');
  const storagePath = storagePathFromFileUrl(ortho.fileUrl);
  await ortho.destroy();
  // A UI promete que "o arquivo é removido" — sem isto, o envio errado saía da
  // lista mas continuava ocupando o volume para sempre. Best-effort: falhar ao
  // apagar o arquivo NÃO pode desfazer nem mascarar a remoção do registro, que
  // é o que o operador realmente pediu.
  if (storagePath) {
    try {
      await storage.deleteFile(storagePath);
    } catch (err) {
      console.warn(`[map] ortofoto ${id} removida, mas o arquivo ${storagePath} não pôde ser apagado:`, err.message);
    }
  }
}

// Contexto do mapa: centro do cemitério (entrada GPS) + ortofoto ativa + bounds.
// Vive no domínio do MAPA para não depender da feature cemeteries.
async function getMapContext(tenantId, cemeteryId) {
  const cemetery = await assertCemetery(tenantId, cemeteryId);
  const lat = cemetery.entranceLatitude != null ? Number(cemetery.entranceLatitude) : null;
  const lng = cemetery.entranceLongitude != null ? Number(cemetery.entranceLongitude) : null;
  // Ortofoto ativa + camadas de quadra/rua/lote (espelha public-map.cemeteryMap).
  // O painel alterna essas camadas sobre a ortofoto; só as com geoPolygon são
  // desenháveis, mas devolvemos todas (o front ignora as sem geometria).
  const [active, blocks, streets, lots] = await Promise.all([
    pickDisplayOrthophoto(tenantId, cemeteryId),
    Block.findAll({ where: { tenantId, cemeteryId }, attributes: ['id', 'code', 'name', 'geoPolygon'] }),
    Street.findAll({ where: { tenantId, cemeteryId }, attributes: ['id', 'code', 'name', 'geoPolygon'] }),
    Lot.findAll({ where: { tenantId, cemeteryId }, attributes: ['id', 'code', 'geoPolygon'] }),
  ]);
  const orthophoto = active ? serializeOrthophoto(active) : null;
  return {
    cemetery: {
      id: cemetery.id,
      name: cemetery.name,
      center: lat != null && lng != null ? { lat, lng } : null,
    },
    orthophoto,
    bounds: orthophoto ? orthophoto.bounds : null,
    layers: { blocks, streets, lots },
  };
}

/**
 * Sepulturas JÁ DEMARCADAS do cemitério — camada de REFERÊNCIA da demarcação.
 *
 * Quem está demarcando precisa VER as covas vizinhas para alinhar e não
 * sobrepor. A listagem normal (/graves) não serve: ela carrega proprietário,
 * sepultados, contagens e paginação — caro demais num cemitério com milhares
 * de covas, e a tela só precisa do contorno.
 *
 * Aqui devolvemos o MÍNIMO (id, código, contorno, âncora) e só do que tem
 * geometria. O recorte por `bbox` (lat/lng mín/máx) limita ao pedaço do mapa
 * que o operador está olhando — usando a âncora latitude/longitude, que é
 * gravada junto com o geoPolygon. Sem bbox, um teto de `limit` protege a tela.
 */
const MAP_GRAVES_DEFAULT_LIMIT = 1500;
const MAP_GRAVES_MAX_LIMIT = 5000;

async function listMapGraves(tenantId, cemeteryId, query = {}) {
  await assertCemetery(tenantId, cemeteryId);
  const { Op } = require('sequelize');

  // detail=1 → camada PRINCIPAL da tela Mapa (todas as covas posicionadas, com
  // situação/quadra/proprietário/sepultados para cor e rótulo). Sem ele, a camada
  // de REFERÊNCIA da demarcação (só contorno).
  if (query.detail === true || query.detail === '1' || query.detail === 'true') {
    return listMapGravesDetailed(tenantId, cemeteryId, query);
  }

  // Gavetas ficam fora: herdam o contorno do bloco (duplicariam o desenho e a
  // contagem "N demarcações" na tela de demarcação).
  const where = { tenantId, cemeteryId, parentGraveId: null, geoPolygon: { [Op.ne]: null } };

  // bbox = "minLat,minLng,maxLat,maxLng"
  const bbox = String(query.bbox || '').split(',').map(Number);
  if (bbox.length === 4 && bbox.every((n) => Number.isFinite(n))) {
    const [minLat, minLng, maxLat, maxLng] = bbox;
    // Covas antigas podem ter contorno sem âncora — nesse caso não dá para
    // recortar, e é melhor mostrar do que esconder (são poucas).
    where[Op.and] = [{
      [Op.or]: [
        { latitude: null },
        { longitude: null },
        {
          latitude: { [Op.between]: [Math.min(minLat, maxLat), Math.max(minLat, maxLat)] },
          longitude: { [Op.between]: [Math.min(minLng, maxLng), Math.max(minLng, maxLng)] },
        },
      ],
    }];
  }

  if (query.excludeId) where.id = { [Op.ne]: query.excludeId };

  const limit = Math.min(
    Number(query.limit) > 0 ? Number(query.limit) : MAP_GRAVES_DEFAULT_LIMIT,
    MAP_GRAVES_MAX_LIMIT
  );

  const rows = await Grave.findAll({
    where,
    attributes: ['id', 'code', 'geoPolygon', 'latitude', 'longitude'],
    order: [['code', 'ASC']],
    limit,
    raw: true,
  });
  return { data: rows, meta: { total: rows.length, limit, truncated: rows.length >= limit } };
}

/**
 * Camada principal da tela MAPA: TODAS as sepulturas posicionadas (contorno OU
 * ponto) do cemitério, no MESMO formato da listagem de /graves (status, lote →
 * rua → quadra, owner.person, occupants) para o front reaproveitar o adapter.
 *
 * Antes a tela usava GET /graves?perPage=500 — mas a paginação corta em 100 e
 * ordena por código: num cemitério com milhares de covas, só as 100 primeiras
 * apareciam e as demarcadas depois disso "sumiam" do Mapa (estavam visíveis na
 * demarcação, que usa esta rota). Gavetas ficam fora: herdam o contorno do bloco.
 *
 * meta.totalRoot = total de sepulturas (sem gavetas) do cemitério — o contador
 * "X de Y sepulturas demarcadas".
 */
async function listMapGravesDetailed(tenantId, cemeteryId, query = {}) {
  const { Op } = require('sequelize');
  const where = {
    tenantId,
    cemeteryId,
    parentGraveId: null,
    [Op.or]: [
      { geoPolygon: { [Op.ne]: null } },
      { [Op.and]: [{ latitude: { [Op.ne]: null } }, { longitude: { [Op.ne]: null } }] },
    ],
  };
  const limit = Math.min(
    Number(query.limit) > 0 ? Number(query.limit) : MAP_GRAVES_MAX_LIMIT,
    MAP_GRAVES_MAX_LIMIT
  );

  const [rows, totalRoot] = await Promise.all([
    Grave.findAll({
      where,
      attributes: ['id', 'code', 'geoPolygon', 'latitude', 'longitude'],
      include: [
        { model: GraveStatus, as: 'status', attributes: ['id', 'slug', 'name', 'color'] },
        {
          model: Lot, as: 'lot', attributes: ['id', 'code'], required: false,
          include: [{
            model: Street, as: 'street', attributes: ['id', 'name'], required: false,
            include: [{ model: Block, as: 'block', attributes: ['id', 'code', 'name'], required: false }],
          }],
        },
      ],
      order: [['code', 'ASC']],
      limit,
    }),
    Grave.count({ where: { tenantId, cemeteryId, parentGraveId: null } }),
  ]);

  const ids = rows.map((g) => g.id);
  const ownerByGrave = {};
  const occupantsByGrave = {};
  if (ids.length) {
    const [concessions, occupants] = await Promise.all([
      Concession.findAll({
        where: { tenantId, graveId: { [Op.in]: ids }, status: 'ativa' },
        attributes: ['id', 'graveId'],
        include: [{ model: Person, as: 'person', attributes: ['id', 'fullName'] }],
      }),
      Deceased.findAll({
        where: { tenantId, currentGraveId: { [Op.in]: ids } },
        attributes: ['id', 'fullName', 'currentGraveId'],
      }),
    ]);
    concessions.forEach((c) => {
      if (!ownerByGrave[c.graveId] && c.person) {
        ownerByGrave[c.graveId] = { concessionId: c.id, person: { id: c.person.id, fullName: c.person.fullName } };
      }
    });
    occupants.forEach((d) => {
      (occupantsByGrave[d.currentGraveId] = occupantsByGrave[d.currentGraveId] || []).push({
        id: d.id, fullName: d.fullName,
      });
    });
  }

  const data = rows.map((g) => {
    const json = g.toJSON();
    json.owner = ownerByGrave[g.id] || null;
    json.occupants = occupantsByGrave[g.id] || [];
    return json;
  });
  return {
    data,
    meta: { total: data.length, totalRoot, limit, truncated: data.length >= limit },
  };
}

// ---- Malha de caminhos (navegação GPS) ----
async function listPaths(tenantId, cemeteryId) {
  await assertCemetery(tenantId, cemeteryId);
  return MapPath.findAll({ where: { tenantId, cemeteryId, isActive: true } });
}

async function createPath(tenantId, cemeteryId, data) {
  await assertCemetery(tenantId, cemeteryId);
  if (!Array.isArray(data.pathCoordinates) || data.pathCoordinates.length < 2) {
    throw AppError.badRequest('pathCoordinates deve ser uma polilinha [[lat,lng], ...] com 2+ pontos.', 'INVALID_PATH');
  }
  return MapPath.create({ tenantId, cemeteryId, name: data.name, pathCoordinates: data.pathCoordinates, notes: data.notes });
}

async function removePath(tenantId, id) {
  const path = await MapPath.findOne({ where: { id, tenantId } });
  if (!path) throw AppError.notFound('Caminho não encontrado.');
  await path.destroy();
}

// ---- Geometria da sepultura (demarcação sobre a ortofoto) ----
//
// CONVENÇÃO DE COORDENADAS (geoPolygon):
//   geoPolygon é um ANEL de vértices [[lat, lng], [lat, lng], ...] (3+ pontos),
//   na MESMA ordem [latitude, longitude] usada em todo o sistema (map_paths,
//   bounds/corners da ortofoto, Leaflet). NÃO é a ordem GeoJSON [lng, lat].
//   O anel não precisa repetir o primeiro ponto no fim (não é GeoJSON estrito).
//   `latitude`/`longitude` guardam o ponto-âncora (centro/pino) da sepultura.
async function setGraveGeometry(tenantId, graveId, { geoPolygon, latitude, longitude }) {
  const grave = await Grave.findOne({ where: { id: graveId, tenantId } });
  if (!grave) throw AppError.notFound('Sepultura não encontrada.');
  if (grave.parentGraveId) {
    throw AppError.badRequest(
      'A gaveta usa a demarcação do bloco de gavetas — demarque o bloco.',
      'DRAWER_USES_BLOCK_GEOMETRY'
    );
  }
  if (geoPolygon && (!Array.isArray(geoPolygon) || geoPolygon.length < 3)) {
    throw AppError.badRequest('geoPolygon deve ser um polígono [[lat,lng], ...] com 3+ pontos.', 'INVALID_POLYGON');
  }
  const patch = {};
  if (geoPolygon !== undefined) patch.geoPolygon = geoPolygon;
  if (latitude !== undefined) patch.latitude = latitude;
  if (longitude !== undefined) patch.longitude = longitude;
  return grave.update(patch);
}

module.exports = {
  listOrthophotos, uploadOrthophoto, updateOrthophoto, removeOrthophoto, getMapContext,
  listMapGraves, listPaths, createPath, removePath, setGraveGeometry,
};
