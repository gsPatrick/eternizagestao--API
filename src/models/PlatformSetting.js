'use strict';

// Configuração da PLATAFORMA (fora de qualquer cidade), por chave — ex.: 'landing'.
module.exports = (sequelize, DataTypes) => {
  const PlatformSetting = sequelize.define(
    'PlatformSetting',
    {
      id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
      key: { type: DataTypes.STRING(60), allowNull: false, unique: true },
      value: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    },
    { tableName: 'platform_settings', underscored: true, timestamps: true }
  );
  return PlatformSetting;
};
