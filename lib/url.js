/**
 * lib/url.js — URL publique de l'app, en un seul endroit.
 *
 * Les liens des e-mails viennent de BASE_URL, jamais de l'en-tête Host de la requête :
 * un Host forgé mettrait le domaine d'un attaquant dans un lien de connexion.
 */
'use strict';

const PORT = parseInt(process.env.PORT || '7800', 10);
const BASE_URL = String(process.env.BASE_URL || ('http://localhost:' + PORT)).replace(/\/+$/, '');

module.exports = { BASE_URL };
