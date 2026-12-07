'use strict';

/**
 * Configurações da PLATAFORMA (não pertencem a nenhuma cidade) — hoje só a
 * landing institucional eternizagestao.com.br (banner, foto do rodapé, frases
 * do título e canais de contato), editada pelo super_admin em /admin.
 *
 * Uma linha por chave (`key` único, ex.: 'landing') com o conteúdo em JSONB:
 * novos campos da landing não exigem migration.
 *
 * Idempotente: só cria a tabela se ainda não existir.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    const names = tables.map((t) => (typeof t === 'string' ? t : t.tableName));
    if (names.includes('platform_settings')) return;

    await queryInterface.createTable('platform_settings', {
      id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true },
      key: { type: Sequelize.STRING(60), allowNull: false, unique: true },
      value: { type: Sequelize.JSONB, allowNull: false, defaultValue: {} },
      created_at: { type: Sequelize.DATE, allowNull: false },
      updated_at: { type: Sequelize.DATE, allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('platform_settings');
  },
};
