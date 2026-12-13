/**
 * db/alibis-seed.js — alibis de départ de l'Agence (publics, source « system »).
 *
 * Assez pour une partie de 8 joueurs sans IA : 8 alibis complets (6 questions préparées, dont la
 * réponse est dans le texte, et 6 imprévues, à improviser) et 4 pitchs pour le duel à l'aveugle.
 * Ajoutés une seule fois (repérés par leur titre) : l'admin ou les joueurs peuvent en créer d'autres.
 */
'use strict';

const P = (question, answer) => ({ kind: 'prepared', question, answer });
const I = question => ({ kind: 'improvised', question, answer: '' });

const FULL = [
  {
    title: 'Le vernissage raté', theme: 'Art',
    story: 'Vendredi soir, vous étiez tous les deux au vernissage de la galerie Lumen, rue des Tanneurs. Vous êtes arrivés à 19 h 40 en tram, '
      + 'ligne 2, parce que la voiture de Camille était au garage. Le peintre exposé s’appelait Oscar Vidal ; ses toiles représentaient des '
      + 'phares sous la pluie. Vous avez bu deux coupes de crémant chacun et mangé des toasts au saumon, mais personne n’a touché aux verrines '
      + 'de betterave. Vers 21 h, une toile est tombée du mur et le cadre s’est fendu ; le galeriste, un grand homme roux en gilet vert, a crié '
      + 'sur son stagiaire. Vous êtes partis à 21 h 30 et avez fini la soirée dans une crêperie, où vous avez partagé une complète et une '
      + 'crêpe au caramel beurre salé.',
    questions: [
      P('À quelle heure êtes-vous arrivés au vernissage ?', '19 h 40'), P('Comment êtes-vous venus ?', 'En tram, ligne 2 (voiture au garage)'),
      P('Que représentaient les toiles ?', 'Des phares sous la pluie'), P('Qu’est-il arrivé vers 21 h ?', 'Une toile est tombée, le cadre s’est fendu'),
      P('Comment était habillé le galeriste ?', 'Grand, roux, gilet vert'), P('Qu’avez-vous mangé à la crêperie ?', 'Une complète et une caramel beurre salé'),
      I('De quelle couleur étaient les murs de la galerie ?'), I('Combien de personnes environ y avait-il ?'), I('Avez-vous acheté quelque chose ?'),
      I('Quel temps faisait-il en sortant ?'), I('Qui a payé à la crêperie ?'), I('Quelle musique passait pendant le vernissage ?'),
    ],
  },
  {
    title: 'La panne d’ascenseur', theme: 'Immeuble',
    story: 'Samedi, vers 18 h 15, vous rentriez des courses et vous êtes restés coincés une heure dans l’ascenseur de l’immeuble, entre le '
      + '4e et le 5e étage. Vous aviez trois sacs : un de légumes, un de bouteilles d’eau et un avec un gâteau d’anniversaire au chocolat pour '
      + 'la voisine du 6e, Mme Ferreira. Le téléphone de secours ne marchait pas, alors vous avez appelé le gardien, M. Bastien, qui était à un '
      + 'match de handball. Le dépanneur est arrivé à 19 h 10, en combinaison orange, avec un apprenti qui s’appelait Yanis. Pour passer le '
      + 'temps, vous avez joué au jeu du portrait et mangé un paquet de biscuits apéritifs. En sortant, vous avez quand même livré le gâteau, '
      + 'légèrement écrasé sur un côté.',
    questions: [
      P('Entre quels étages étiez-vous bloqués ?', 'Entre le 4e et le 5e'), P('Que contenaient vos sacs ?', 'Légumes, bouteilles d’eau, gâteau au chocolat'),
      P('Pour qui était le gâteau ?', 'Mme Ferreira, voisine du 6e'), P('Où était le gardien ?', 'À un match de handball'),
      P('À quelle heure le dépanneur est-il arrivé ?', '19 h 10'), P('Comment s’appelait l’apprenti ?', 'Yanis'),
      I('Combien de batterie restait-il sur vos téléphones ?'), I('Qui a paniqué le premier ?'), I('Faisait-il chaud dans l’ascenseur ?'),
      I('Qu’a dit Mme Ferreira en voyant le gâteau ?'), I('Quel personnage avez-vous fait deviner en premier ?'), I('Qu’avez-vous fait juste après ?'),
    ],
  },
  {
    title: 'Le cours de salsa', theme: 'Danse',
    story: 'Jeudi soir, vous avez pris votre premier cours de salsa à l’école Ritmo, au-dessus d’une pharmacie, place Carnot. Le cours commençait '
      + 'à 20 h et durait une heure trente. La professeure, Lucia, venait de Cali et portait des chaussures dorées. Vous étiez douze élèves ; '
      + 'vous avez changé de partenaire toutes les cinq minutes. Le seul pas que vous avez vraiment réussi s’appelle le « dile que no ». À la '
      + 'pause, vous avez bu de l’eau citronnée dans des gobelets en carton verts. Un des élèves, un monsieur moustachu d’environ soixante ans, '
      + 'dansait mieux que tout le monde. En sortant, vous vous êtes inscrits pour un trimestre et vous avez payé 180 euros chacun.',
    questions: [
      P('Où se trouve l’école de danse ?', 'Au-dessus d’une pharmacie, place Carnot'), P('Comment s’appelait la professeure ?', 'Lucia, de Cali'),
      P('Combien d’élèves étiez-vous ?', 'Douze'), P('Quel pas avez-vous réussi ?', 'Le « dile que no »'),
      P('Qu’avez-vous bu à la pause ?', 'De l’eau citronnée dans des gobelets verts'), P('Combien avez-vous payé ?', '180 euros chacun, pour un trimestre'),
      I('Quelle chanson passait au début ?'), I('Qui de vous deux dansait le mieux ?'), I('Comment étiez-vous habillés ?'),
      I('Avez-vous marché sur le pied de quelqu’un ?'), I('Comment êtes-vous rentrés ?'), I('Avez-vous parlé au monsieur moustachu ?'),
    ],
  },
  {
    title: 'Le quiz du bar', theme: 'Soirée',
    story: 'Mardi, vous avez participé au quiz hebdomadaire du bar Le Comptoir, rue Pasteur, de 20 h 30 à 23 h. Votre équipe s’appelait « Les '
      + 'Cerveaux Lents » et comptait quatre personnes : vous deux, votre collègue Inès et son frère Malik. Vous avez fini troisièmes sur neuf '
      + 'équipes, à deux points des vainqueurs. Vous avez perdu sur la question finale : la capitale de l’Australie (vous avez répondu Sydney '
      + 'au lieu de Canberra). Vous avez partagé une planche mixte et commandé deux pichets de cidre. Le présentateur avait une veste à '
      + 'paillettes et un micro qui grésillait. Le lot de la troisième place était un bon pour une tournée de shots, que vous avez utilisé.',
    questions: [
      P('Comment s’appelait votre équipe ?', 'Les Cerveaux Lents'), P('Qui était dans l’équipe ?', 'Vous deux, Inès et son frère Malik'),
      P('À quelle place avez-vous fini ?', 'Troisièmes sur neuf'), P('Sur quelle question avez-vous perdu ?', 'La capitale de l’Australie : Sydney au lieu de Canberra'),
      P('Qu’avez-vous bu ?', 'Deux pichets de cidre'), P('Qu’avez-vous gagné ?', 'Un bon pour une tournée de shots'),
      I('Quel était le thème de la première manche ?'), I('Qui a trouvé le plus de réponses ?'), I('Comment s’appelait l’équipe gagnante ?'),
      I('À quelle table étiez-vous assis ?'), I('Qui a conduit au retour ?'), I('Y a-t-il eu une dispute dans l’équipe ?'),
    ],
  },
  {
    title: 'Le mariage de Julien', theme: 'Fête',
    story: 'Samedi dernier, vous étiez au mariage de Julien et Sarah, au domaine des Tilleuls, près de Saumur. La cérémonie a eu lieu à 15 h sous '
      + 'une arche de fleurs blanches. Vous étiez assis à la table « Lavande », avec un oncle de Sarah qui racontait ses voyages au Japon. Le '
      + 'repas : velouté de potiron, filet de bœuf, puis une pièce montée de choux. Pendant le discours du témoin, le micro a lâché et il a dû '
      + 'crier. À 1 h du matin, vous avez attrapé ensemble le bouquet, qui a fini coupé en deux. Vous avez dormi sur place dans un gîte '
      + 'avec des volets bleus et repris la route le dimanche vers midi.',
    questions: [
      P('Où avait lieu le mariage ?', 'Au domaine des Tilleuls, près de Saumur'), P('À quelle heure était la cérémonie ?', '15 h, sous une arche de fleurs blanches'),
      P('À quelle table étiez-vous ?', 'La table « Lavande »'), P('Quel était le menu ?', 'Velouté de potiron, filet de bœuf, pièce montée'),
      P('Que s’est-il passé pendant le discours du témoin ?', 'Le micro a lâché, il a dû crier'), P('Où avez-vous dormi ?', 'Dans un gîte aux volets bleus'),
      I('Quel cadeau avez-vous offert ?'), I('Quelle était la première danse ?'), I('Comment était habillée la mariée ?'),
      I('Qui a pleuré pendant la cérémonie ?'), I('À quelle heure vous êtes-vous couchés ?'), I('Qu’a raconté l’oncle sur le Japon ?'),
    ],
  },
  {
    title: 'La randonnée perdue', theme: 'Nature',
    story: 'Dimanche, vous êtes partis à 9 h pour une randonnée de 14 kilomètres dans la forêt de Brocéliande, départ du parking de la Fontaine '
      + 'de Barenton. Vers 11 h, vous avez raté une balise jaune et vous vous êtes perdus pendant presque deux heures. Vous avez croisé un '
      + 'cavalier sur un cheval gris qui vous a remis sur le bon chemin. Le pique-nique : sandwichs jambon-beurre, deux pommes et une tablette '
      + 'de chocolat noir, mangés sur un tronc d’arbre au bord d’un étang. Une chaussure de randonnée a pris l’eau dans un ruisseau. Vous êtes '
      + 'revenus à la voiture à 17 h, épuisés, et vous vous êtes arrêtés acheter du cidre fermier sur la route.',
    questions: [
      P('D’où êtes-vous partis ?', 'Parking de la Fontaine de Barenton'), P('Quelle distance deviez-vous faire ?', '14 kilomètres'),
      P('Pourquoi vous êtes-vous perdus ?', 'Une balise jaune ratée'), P('Qui vous a aidés ?', 'Un cavalier sur un cheval gris'),
      P('Qu’avez-vous mangé ?', 'Jambon-beurre, deux pommes, chocolat noir'), P('Qu’avez-vous acheté au retour ?', 'Du cidre fermier'),
      I('Qui portait le sac à dos ?'), I('Avez-vous vu des animaux ?'), I('Quel temps faisait-il ?'),
      I('À qui appartenait la chaussure trempée ?'), I('Avez-vous pris des photos ?'), I('Qui conduisait ?'),
    ],
  },
  {
    title: 'L’escape game', theme: 'Jeu',
    story: 'Mercredi soir, vous avez fait l’escape game « Le Laboratoire du Docteur K. » chez Enigma Room, à 19 h. Le maître du jeu s’appelait '
      + 'Théo et portait une blouse blanche. Vous étiez cinq, avec trois collègues du bureau. Le premier cadenas s’ouvrait avec le code 4712, '
      + 'caché derrière un tableau périodique. Vous avez demandé deux indices, dont un pour une lampe UV cachée dans une fausse boîte de '
      + 'céréales. Vous êtes sortis en 58 minutes et 30 secondes, deux minutes avant la fin. La photo de groupe vous montre avec des lunettes '
      + 'de protection et une pancarte « Évadés ». Ensuite, vous êtes allés manger des burgers juste à côté.',
    questions: [
      P('Comment s’appelait la salle ?', 'Le Laboratoire du Docteur K.'), P('Comment s’appelait le maître du jeu ?', 'Théo, en blouse blanche'),
      P('Combien étiez-vous ?', 'Cinq'), P('Quel était le code du premier cadenas ?', '4712'),
      P('Où était cachée la lampe UV ?', 'Dans une fausse boîte de céréales'), P('En combien de temps êtes-vous sortis ?', '58 min 30 s'),
      I('Qui a trouvé le plus d’énigmes ?'), I('Quel était le dernier mécanisme ?'), I('Comment s’appelaient les collègues ?'),
      I('Qu’avez-vous commandé comme burger ?'), I('Quelqu’un a-t-il eu peur ?'), I('Combien coûtait la partie ?'),
    ],
  },
  {
    title: 'Le dîner chez les voisins', theme: 'Dîner',
    story: 'Vendredi, vous étiez invités à dîner chez vos voisins, Hélène et Marc, au 12 rue des Lilas, à 20 h. Vous avez apporté une bouteille de '
      + 'Saint-Émilion 2018 et des macarons. En entrée, il y avait une salade de chèvre chaud ; en plat, un tajine d’agneau aux pruneaux. Leur '
      + 'chat, un siamois appelé Gribouille, a renversé un verre d’eau sur la nappe. Après le dessert, vous avez joué au Trivial Pursuit et '
      + 'Marc a triché en regardant les réponses. Vers minuit, l’alarme d’une voiture s’est déclenchée dans la rue pendant dix minutes. Vous '
      + 'êtes rentrés à 0 h 45, en traversant simplement la rue.',
    questions: [
      P('Quelle est l’adresse des voisins ?', '12 rue des Lilas'), P('Qu’avez-vous apporté ?', 'Un Saint-Émilion 2018 et des macarons'),
      P('Quel était le plat principal ?', 'Un tajine d’agneau aux pruneaux'), P('Comment s’appelle leur chat ?', 'Gribouille, un siamois'),
      P('À quel jeu avez-vous joué ?', 'Au Trivial Pursuit (Marc a triché)'), P('Que s’est-il passé vers minuit ?', 'Une alarme de voiture pendant dix minutes'),
      I('Quel était le dessert ?'), I('De quelle couleur était la nappe ?'), I('Qui a gagné au Trivial Pursuit ?'),
      I('De quoi avez-vous parlé à table ?'), I('Y avait-il d’autres invités ?'), I('Qui a fait la vaisselle ?'),
    ],
  },
];

// Pitchs du duel à l'aveugle : deux lignes, et des questions d'improvisation pure.
const BLIND = [
  { title: 'Le cambriolage du musée', theme: 'Polar', story: 'Cette nuit, un tableau a disparu du musée municipal. Vous affirmez avoir passé la soirée ensemble… loin de là.',
    questions: ['Où étiez-vous à 23 h ?', 'Qui vous a vus ?', 'Qu’avez-vous mangé ?', 'Comment étiez-vous habillés ?', 'Quel moyen de transport avez-vous pris ?',
      'Quelle heure était-il quand vous vous êtes quittés ?', 'De quoi avez-vous parlé ?', 'Avez-vous dépensé de l’argent ?', 'Quel temps faisait-il ?', 'Que faisiez-vous à minuit pile ?'] },
  { title: 'La fondue disparue', theme: 'Montagne', story: 'Au chalet, la fondue du dîner a disparu pendant votre absence. Vous dites avoir fait une balade en raquettes à deux.',
    questions: ['Combien de temps a duré la balade ?', 'Qui marchait devant ?', 'Avez-vous croisé quelqu’un ?', 'Qu’avez-vous vu de remarquable ?', 'Avez-vous eu froid ?',
      'Quel chemin avez-vous pris ?', 'Avez-vous pris des photos ?', 'Qui a eu l’idée de sortir ?', 'Avez-vous bu quelque chose ?', 'À quelle heure êtes-vous rentrés ?'] },
  { title: 'Le karaoké fantôme', theme: 'Soirée', story: 'Quelqu’un a chanté faux toute la nuit dans le karaoké fermé de l’hôtel. Vous jurez avoir dormi… ou presque.',
    questions: ['À quelle heure vous êtes-vous couchés ?', 'Dans quelle chambre étiez-vous ?', 'Qu’avez-vous entendu ?', 'Êtes-vous sortis de la chambre ?', 'Qui ronfle ?',
      'Qu’avez-vous regardé à la télé ?', 'Avez-vous commandé au room service ?', 'Quelle chanson détestez-vous ?', 'Qui avait la clé ?', 'À quelle heure vous êtes-vous levés ?'] },
  { title: 'Le gâteau du concours', theme: 'Cuisine', story: 'Le gâteau gagnant du concours du village a été dévoré avant la remise du prix. Vous étiez, dites-vous, au marché.',
    questions: ['Qu’avez-vous acheté au marché ?', 'Combien avez-vous dépensé ?', 'Quel stand avez-vous préféré ?', 'Qui portait le panier ?', 'Avez-vous goûté quelque chose ?',
      'À quelle heure êtes-vous arrivés ?', 'Avez-vous croisé le boulanger ?', 'Pourquoi êtes-vous partis ?', 'Quelle musique jouait sur la place ?', 'Où avez-vous garé la voiture ?'] },
];

function seedAlibis(db) {
  const now = Date.now();
  const exists = db.prepare("SELECT 1 FROM alibis WHERE source = 'system' AND title = ?");
  const insert = db.prepare(`INSERT INTO alibis (author_user_id, kind, title, theme, story, source, visibility, created_at, updated_at)
    VALUES (NULL, ?, ?, ?, ?, 'system', 'public', ?, ?)`);
  const question = db.prepare('INSERT INTO alibi_questions (alibi_id, position, kind, question, expected_answer) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const a of FULL) {
      if (exists.get(a.title)) continue;
      const id = insert.run('full', a.title, a.theme, a.story, now, now).lastInsertRowid;
      a.questions.forEach((q, i) => question.run(id, i + 1, q.kind, q.question, q.answer));
    }
    for (const a of BLIND) {
      if (exists.get(a.title)) continue;
      const id = insert.run('blind', a.title, a.theme, a.story, now, now).lastInsertRowid;
      a.questions.forEach((q, i) => question.run(id, i + 1, 'improvised', q, ''));
    }
  })();
}

module.exports = { seedAlibis, FULL, BLIND };
