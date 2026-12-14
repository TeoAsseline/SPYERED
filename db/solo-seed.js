/**
 * db/solo-seed.js — enquêtes solo de l'Agence (jouables sans IA). Suspects entièrement fictifs.
 * Chaque suspect innocent partage plusieurs critères avec le coupable mais jamais les 5.
 * Insérées si absentes (par titre), jamais écrasées.
 */
'use strict';

const S = (code_name, cover, outfit, physical, personality, habits) => ({ code_name, cover, outfit, physical, personality, habits });
const R = (good, ...texts) => texts.map((text, i) => ({ text, good: i === good }));

const CASES = [
  {
    title: 'Le vol du diamant bleu', theme: 'Casino',
    culprit: 3,
    suspects: [
      S('Corbeau', 'Croupier de nuit', 'Smoking noir', 'Moustache fine', 'Calme', 'Fait tourner une pièce'),
      S('Pivert', 'Croupier de nuit', 'Costume blanc', 'Lunettes teintées', 'Calme', 'Fait tourner une pièce'),
      S('Héron', 'Joueur professionnel', 'Smoking noir', 'Lunettes teintées', 'Bavard', 'Commande du champagne'),
      S('Faucon', 'Croupier de nuit', 'Smoking noir', 'Lunettes teintées', 'Calme', 'Fait tourner une pièce'),
      S('Martin', 'Joueur professionnel', 'Smoking noir', 'Moustache fine', 'Calme', 'Commande du champagne'),
      S('Grive', 'Croupier de nuit', 'Smoking noir', 'Lunettes teintées', 'Bavard', 'Fait tourner une pièce'),
    ],
    trap_word: 'trèfle',
    slip: '« Bon… je ne joue jamais sans mon porte-bonheur, un petit trèfle en argent. » Il vient de se trahir.',
    duel: [
      { prompt: 'Le croupier vous dévisage : « Vous n’êtes pas un habitué. Qu’est-ce qui vous amène à ma table ? »',
        replies: R(1, 'Je cherche celui qui a volé le diamant.', 'Un ami m’a dit que vous portiez chance aux joueurs.', 'Rien, je passais.') },
      { prompt: '« La chance… on dit que ça se mérite. Vous croyez aux porte-bonheur, vous ? »',
        replies: R(2, 'Non, c’est pour les naïfs.', 'Je crois surtout aux caméras de surveillance.', 'J’en ai toujours un sur moi. Et vous ?') },
      { prompt: 'Il sourit enfin : « Tout le monde a le sien. Devinez le mien. »',
        replies: R(0, 'Quelque chose de vert, qui porte bonheur à quatre feuilles ?', 'Un diamant bleu, peut-être ?', 'Je n’ai pas le temps de jouer aux devinettes.') },
    ],
  },
  {
    title: 'Sabotage au festival', theme: 'Musique',
    culprit: 0,
    suspects: [
      S('Basse', 'Technicienne son', 'Veste en jean cloutée', 'Cheveux rasés sur un côté', 'Nerveuse', 'Mâche un chewing-gum'),
      S('Cymbale', 'Technicienne son', 'Veste en jean cloutée', 'Cheveux rasés sur un côté', 'Joviale', 'Mâche un chewing-gum'),
      S('Larsen', 'Agent de sécurité', 'Veste en jean cloutée', 'Cheveux rasés sur un côté', 'Nerveuse', 'Vérifie son téléphone'),
      S('Tempo', 'Technicienne son', 'T-shirt du festival', 'Cheveux rasés sur un côté', 'Nerveuse', 'Mâche un chewing-gum'),
      S('Écho', 'Technicienne son', 'Veste en jean cloutée', 'Tatouage de note de musique', 'Nerveuse', 'Vérifie son téléphone'),
      S('Riff', 'Agent de sécurité', 'T-shirt du festival', 'Tatouage de note de musique', 'Joviale', 'Mâche un chewing-gum'),
    ],
    trap_word: 'micro',
    slip: '« De toute façon, sans le micro de la scène B, le concert ne pouvait pas commencer. » Elle vient de se trahir.',
    duel: [
      { prompt: 'La technicienne range ses câbles : « Accès réservé à l’équipe. Vous êtes qui ? »',
        replies: R(0, 'Le nouveau stagiaire, on m’a dit de vous aider.', 'Un enquêteur. Où étiez-vous pendant la coupure ?', 'Personne. Je me suis perdu.') },
      { prompt: '« Un stagiaire, génial… Tu sais au moins ce qui a planté ce soir ? »',
        replies: R(2, 'Quelqu’un a saboté la scène, non ?', 'Aucune idée, je ne connais rien au son.', 'On dit que c’était le matériel de la scène B.') },
      { prompt: '« Le matériel… Ouais. Et tu sais ce qui manquait exactement ? »',
        replies: R(1, 'C’est vous qui allez me le dire, au poste.', 'Je ne sais pas, mais tout le monde a dû chanter sans rien.', 'Le batteur, je crois.') },
    ],
  },
  {
    title: 'L’héritage du manoir Delorme', theme: 'Polar',
    culprit: 5,
    suspects: [
      S('Rubis', 'Nièce de la défunte', 'Robe de velours bordeaux', 'Chignon strict', 'Hautaine', 'Joue du piano'),
      S('Saphir', 'Avocat de la famille', 'Robe de velours bordeaux', 'Bagues à tous les doigts', 'Hautaine', 'Fume sur la terrasse'),
      S('Onyx', 'Nièce de la défunte', 'Tailleur gris', 'Bagues à tous les doigts', 'Hautaine', 'Joue du piano'),
      S('Topaze', 'Nièce de la défunte', 'Robe de velours bordeaux', 'Bagues à tous les doigts', 'Rêveuse', 'Joue du piano'),
      S('Jade', 'Gouvernante', 'Robe de velours bordeaux', 'Bagues à tous les doigts', 'Hautaine', 'Joue du piano'),
      S('Opale', 'Nièce de la défunte', 'Robe de velours bordeaux', 'Bagues à tous les doigts', 'Hautaine', 'Joue du piano'),
    ],
    trap_word: 'testament',
    slip: '« Ma tante l’avait promis : le testament devait tout me laisser ! » Elle vient de se trahir.',
    duel: [
      { prompt: 'Elle referme le piano : « Encore un notaire ? Je vous ai déjà tout dit. »',
        replies: R(2, 'Je ne suis pas notaire, je suis de la police.', 'Vous n’avez rien dit du tout.', 'Pardon, je voulais juste écouter jouer. Vous avez du talent.') },
      { prompt: '« Ma tante adorait m’écouter. Elle disait que je méritais mieux que ce manoir. »',
        replies: R(0, 'Elle devait beaucoup tenir à vous… Elle vous l’avait promis ?', 'Elle disait sûrement ça à tout le monde.', 'Mieux que ce manoir ? Il vaut une fortune.') },
      { prompt: '« Promis, oui. Et voilà que tout le monde se dispute l’héritage. »',
        replies: R(1, 'Vous l’avez tuée pour l’argent.', 'C’est injuste. Elle avait sûrement tout prévu sur papier ?', 'Les héritages, ça ne m’intéresse pas.') },
    ],
  },
];

function seedSoloCases(db) {
  const exists = db.prepare("SELECT 1 FROM solo_cases WHERE title = ? AND source = 'system'");
  const insert = db.prepare(`INSERT INTO solo_cases (title, theme, schema_version, case_json, source, created_by, created_at)
    VALUES (?, ?, 1, ?, 'system', NULL, ?)`);
  const now = Date.now();
  db.transaction(() => {
    for (const c of CASES) {
      if (exists.get(c.title)) continue;
      const { title, theme, ...body } = c;
      insert.run(title, theme, JSON.stringify(body), now);
    }
  })();
}

module.exports = { seedSoloCases, CASES };
