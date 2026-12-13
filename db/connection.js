/**
 * db/connection.js — la connexion SQLite partagée par toute l'app (ouverte au premier require).
 * Les tests de schéma utilisent directement database.open() sur une base temporaire.
 */
'use strict';

const database = require('./database');

const { db, applied, path } = database.open();

module.exports = { db, applied, path };
