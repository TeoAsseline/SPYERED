/**
 * db/packs-seed.js — packs de personnages de l'Agence pour Opération Dossier Croisé.
 *
 * Personnages entièrement fictifs (aucun lien avec les vrais joueurs) : chaque joueur en incarne un.
 * Dans un pack, les critères se recoupent en partie (deux fiches partagent une tenue, une habitude…)
 * pour que la déduction demande plusieurs indices, mais deux fiches ne sont jamais identiques.
 * Insérés si absents (par titre), jamais écrasés.
 */
'use strict';

// [nom de code, couverture, tenue du soir, physique, personnalité, habitudes]
const PACKS = [
  {
    title: 'Gala au casino', theme: 'Casino',
    characters: [
      ['Valet de Pique', 'Croupier de la table de roulette', 'Smoking noir et nœud papillon', 'Moustache fine', 'Calme et méthodique', 'Compte tout ce qu’il voit'],
      ['Dame de Cœur', 'Héritière d’une maison de champagne', 'Robe rouge longue', 'Cheveux relevés en chignon', 'Charmeuse', 'Commande toujours une coupe'],
      ['Joker', 'Magicien engagé pour la soirée', 'Gilet à paillettes', 'Moustache fine', 'Blagueur', 'Fait tourner une pièce entre ses doigts'],
      ['As de Trèfle', 'Joueur de poker professionnel', 'Smoking noir et nœud papillon', 'Lunettes teintées', 'Impassible', 'Fait tourner une pièce entre ses doigts'],
      ['Roi de Carreau', 'Propriétaire d’une écurie de courses', 'Costume blanc', 'Grand et costaud', 'Vantard', 'Commande toujours une coupe'],
      ['Dix de Pique', 'Photographe de mode', 'Robe rouge longue', 'Lunettes teintées', 'Curieuse', 'Prend des photos discrètement'],
      ['Valet de Cœur', 'Chef du service de sécurité', 'Costume blanc', 'Cheveux relevés en chignon', 'Méfiant', 'Compte tout ce qu’il voit'],
      ['Reine de Trèfle', 'Diplomate en vacances', 'Gilet à paillettes', 'Grand et costaud', 'Calme et méthodique', 'Prend des photos discrètement'],
    ],
  },
  {
    title: 'Croisière en Méditerranée', theme: 'Croisière',
    characters: [
      ['Albatros', 'Commandant en second', 'Uniforme blanc à boutons dorés', 'Barbe poivre et sel', 'Autoritaire', 'Vérifie sa montre sans arrêt'],
      ['Corail', 'Chanteuse du bar du pont', 'Robe à sequins bleus', 'Tatouage d’ancre au poignet', 'Rêveuse', 'Fredonne en permanence'],
      ['Mistral', 'Plongeur sous-marin', 'Chemise hawaïenne', 'Bronzé, cheveux décolorés', 'Rêveuse', 'Raconte ses voyages'],
      ['Sirène', 'Romancière en quête d’inspiration', 'Robe à sequins bleus', 'Barbe poivre et sel', 'Observatrice', 'Note tout dans un carnet'],
      ['Phare', 'Médecin de bord', 'Uniforme blanc à boutons dorés', 'Lunettes rondes', 'Observatrice', 'Fredonne en permanence'],
      ['Écume', 'Influenceur voyage', 'Chemise hawaïenne', 'Lunettes rondes', 'Bavard', 'Vérifie sa montre sans arrêt'],
      ['Tramontane', 'Héritier d’un armateur', 'Blazer marine et foulard', 'Tatouage d’ancre au poignet', 'Autoritaire', 'Raconte ses voyages'],
      ['Mouette', 'Photographe de l’agence de croisière', 'Blazer marine et foulard', 'Bronzé, cheveux décolorés', 'Bavard', 'Note tout dans un carnet'],
    ],
  },
  {
    title: 'Soirée au manoir', theme: 'Polar',
    characters: [
      ['Colonel', 'Ancien militaire, ami de la famille', 'Veste en tweed', 'Cicatrice au menton', 'Rigide', 'Fume la pipe sur la terrasse'],
      ['Comtesse', 'Propriétaire du manoir', 'Robe de velours vert', 'Collier de perles', 'Hautaine', 'Joue du piano après le dîner'],
      ['Notaire', 'Chargé de lire le testament', 'Costume trois-pièces gris', 'Cicatrice au menton', 'Nerveux', 'Joue du piano après le dîner'],
      ['Jardinier', 'S’occupe des serres depuis vingt ans', 'Veste en tweed', 'Mains abîmées', 'Discret', 'Disparaît souvent dehors'],
      ['Cuisinière', 'Prépare le dîner de la soirée', 'Tablier brodé', 'Collier de perles', 'Discret', 'Goûte tous les plats'],
      ['Neveu', 'Héritier criblé de dettes', 'Costume trois-pièces gris', 'Mains abîmées', 'Hautaine', 'Fume la pipe sur la terrasse'],
      ['Médium', 'Invitée pour une séance de spiritisme', 'Robe de velours vert', 'Bagues à tous les doigts', 'Nerveux', 'Disparaît souvent dehors'],
      ['Détective', 'Ancien inspecteur à la retraite', 'Tablier brodé', 'Bagues à tous les doigts', 'Rigide', 'Goûte tous les plats'],
    ],
  },
];

function seedPacks(db) {
  const exists = db.prepare("SELECT 1 FROM character_packs WHERE title = ? AND source = 'system'");
  const pack = db.prepare("INSERT INTO character_packs (title, theme, author_user_id, source, created_at) VALUES (?, ?, NULL, 'system', ?)");
  const ch = db.prepare(`INSERT INTO characters (pack_id, position, code_name, cover, outfit, physical, personality, habits, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const now = Date.now();
  db.transaction(() => {
    for (const p of PACKS) {
      if (exists.get(p.title)) continue;
      const id = pack.run(p.title, p.theme, now).lastInsertRowid;
      p.characters.forEach((c, i) => ch.run(id, i + 1, ...c, now));
    }
  })();
}

module.exports = { seedPacks, PACKS };
