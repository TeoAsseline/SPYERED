/**
 * game/modules/index.js — registre des modules de jeu branchés sur le moteur (game/engine.js).
 *
 * Un jeu sans module peut être créé et son salon rempli, mais pas lancé. Les modules arrivent :
 *   foulard (étape 5), alibi (étape 6), dossier (étape 7).
 * L'interface attendue est décrite en tête de game/engine.js.
 */
'use strict';

module.exports = {
  foulard: require('./foulard'),
  alibi: require('./alibi'),
  dossier: require('./dossier'),
};
