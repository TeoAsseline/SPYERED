/**
 * ecosystem.config.js — configuration pm2 pour le VPS.
 *
 *   pm2 start ecosystem.config.js
 *   pm2 logs spyered
 *   pm2 save
 *
 * Les variables sensibles restent dans .env (lu par dotenv au démarrage) :
 * ce fichier ne contient que ce qui peut être commité.
 */
'use strict';

module.exports = {
  apps: [{
    name: 'spyered',
    script: 'server.js',
    cwd: __dirname,
    instances: 1,          // socket.io et l'horloge des parties en mémoire : une seule instance, pas de cluster
    exec_mode: 'fork',
    autorestart: true,
    max_memory_restart: '400M',
    kill_timeout: 12000,   // server.js ferme proprement (sockets, base) en 10 s au plus
    env: {
      NODE_ENV: 'production',
    },
    error_file: 'logs/error.log',
    out_file: 'logs/out.log',
    merge_logs: true,
    time: true,
  }],
};
