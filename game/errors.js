/**
 * game/errors.js — refus d'une opération de jeu (message montré au joueur, statut HTTP).
 * Séparé du moteur : les modules de jeu l'importent sans dépendance circulaire.
 */
'use strict';

class EngineError extends Error {
  constructor(message, status = 400, code = 'refused') { super(message); this.status = status; this.code = code; }
}

module.exports = { EngineError };
