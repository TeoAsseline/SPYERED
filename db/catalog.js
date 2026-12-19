/**
 * db/catalog.js — ce que l'admin peut configurer sans toucher au code, et les valeurs de départ.
 *
 * - RULES : les réglages de chaque jeu (type, bornes, valeur par défaut). L'admin génère son
 *   formulaire à partir de ces descriptions, et le serveur valide avec les mêmes.
 * - EFFECTS : les briques moteur des pouvoirs. Un pouvoir créé dans l'admin = une brique + des
 *   paramètres ; le moteur du jeu (étape 7) n'exécute que ces briques.
 * - QUEST_KINDS, REWARDS, PENALTIES : idem pour les quêtes flash.
 * - Valeurs de départ (pouvoirs, quêtes, mots pièges, prompts IA) : insérées si absentes, jamais
 *   écrasées (l'admin peut les avoir modifiées).
 *
 * Description d'un champ : { key, label, type: 'bool' | 'int' | 'select' | 'text', default,
 *   min, max, unit, options: [[valeur, libellé]], help }.
 */
'use strict';

// ── Réglages par jeu ─────────────────────────────────────────────
const RULES = {
  foulard: [
    { key: 'modes', label: 'Modes d’élimination', type: 'select', default: 'both',
      options: [['both', 'Poison et mot de passe'], ['poison', 'Poison seulement'], ['password', 'Mot de passe seulement']],
      help: 'Chaque agent reçoit l’un des modes autorisés, tiré au hasard.' },
    { key: 'victimConfirms', label: 'La victime confirme son élimination', type: 'bool', default: true },
    { key: 'autoConfirmMin', label: 'Confirmation automatique après', type: 'int', default: 10, min: 0, max: 120, unit: 'min',
      help: '0 : jamais. Sinon, sans réponse de la victime, l’élimination est validée.' },
    { key: 'truces', label: 'Plages de trêve', type: 'bool', default: true,
      help: 'Le Directeur peut définir des créneaux sans élimination (ex. 23 h 50 – 0 h 15).' },
    { key: 'directorHints', label: 'Le Directeur peut envoyer des indices', type: 'bool', default: true },
    { key: 'fakeHints', label: 'Indices faux autorisés', type: 'bool', default: true },
    { key: 'finalists', label: 'Survivants à la fin', type: 'int', default: 2, min: 1, max: 5 },
  ],
  alibi: [
    { key: 'readingSec', label: 'Temps de lecture de l’alibi', type: 'int', default: 120, min: 30, max: 600, unit: 's' },
    { key: 'questionsPerPhase', label: 'Questions par phase', type: 'int', default: 10, min: 4, max: 20 },
    { key: 'phase1Prepared', label: 'Phase 1 : questions préparées', type: 'int', default: 6, min: 0, max: 20,
      help: 'Le reste de la phase est en questions imprévues.' },
    { key: 'phase2Prepared', label: 'Phase 2 : questions préparées', type: 'int', default: 4, min: 0, max: 20 },
    { key: 'phase3', label: 'Phase 3 : duel à l’aveugle', type: 'bool', default: true },
    { key: 'phase3Pitch', label: 'Phase 3 : pitch de deux lignes', type: 'bool', default: true,
      help: 'Sinon, aucune information avant le duel.' },
    { key: 'answerSec', label: 'Temps de réponse par question', type: 'int', default: 0, min: 0, max: 300, unit: 's',
      help: '0 : pas de limite.' },
    { key: 'aiAlibis', label: 'Génération d’alibis par l’IA', type: 'bool', default: true },
  ],
  dossier: [
    { key: 'durationMin', label: 'Durée par défaut', type: 'int', default: 120, min: 30, max: 480, unit: 'min' },
    { key: 'knownAtStart', label: 'Critères de la cible connus au départ', type: 'int', default: 2, min: 0, max: 4,
      help: 'Les autres critères arrivent par les indices, les quêtes et les pouvoirs.' },
    { key: 'hintEveryMin', label: 'Un indice toutes les', type: 'int', default: 15, min: 5, max: 120, unit: 'min' },
    { key: 'quests', label: 'Quêtes flash', type: 'bool', default: true },
    { key: 'questEveryMin', label: 'Une quête toutes les', type: 'int', default: 20, min: 5, max: 120, unit: 'min' },
    { key: 'powers', label: 'Pouvoirs spéciaux', type: 'bool', default: true },
    { key: 'powersPerPlayer', label: 'Pouvoirs par joueur', type: 'int', default: 1, min: 0, max: 3 },
    { key: 'wrongGuessCooldownMin', label: 'Attente après une erreur de cible', type: 'int', default: 5, min: 0, max: 60, unit: 'min' },
    { key: 'autoConfirmMin', label: 'Élimination confirmée d’office après', type: 'int', default: 10, min: 0, max: 60, unit: 'min',
      help: 'Si la cible ne répond pas. 0 : jamais. Une contestation annule la déclaration (pas d’arbitre : l’hôte joue).' },
    { key: 'finalists', label: 'Survivants à la fin', type: 'int', default: 2, min: 1, max: 4 },
    { key: 'aiPacks', label: 'Génération de packs par l’IA', type: 'bool', default: true },
  ],
  solo: [
    { key: 'timerMin', label: 'Compte à rebours', type: 'int', default: 15, min: 5, max: 60, unit: 'min' },
    { key: 'maxErrors', label: 'Erreurs autorisées (jauge de couverture)', type: 'int', default: 3, min: 1, max: 5 },
    { key: 'actions', label: 'Capital d’actions', type: 'int', default: 8, min: 3, max: 20 },
    { key: 'challenges', label: 'Mini-défis (morpion, décryptage)', type: 'bool', default: true },
    { key: 'duelReplies', label: 'Répliques du duel final', type: 'int', default: 3, min: 1, max: 6 },
    { key: 'replySec', label: 'Temps par réplique', type: 'int', default: 30, min: 10, max: 120, unit: 's' },
  ],
};

// ── Briques des pouvoirs ─────────────────────────────────────────
const EFFECTS = [
  { code: 'fake_hint', label: 'Faux indice', kinds: ['active'],
    description: 'Envoie à un joueur choisi une notification avec un trait inventé. Il ne sait pas si c’est vrai.',
    params: [{ key: 'traits', label: 'Traits inventés envoyés', type: 'int', default: 1, min: 1, max: 3 }] },
  { code: 'force_reveal', label: 'Révélation forcée', kinds: ['active'],
    description: 'Le joueur ciblé doit révéler l’un de ses traits à son chasseur.',
    params: [{ key: 'chooser', label: 'Qui choisit le trait', type: 'select', default: 'target',
      options: [['target', 'Le joueur ciblé'], ['random', 'Au hasard']] }] },
  { code: 'counter_intel', label: 'Contre-espionnage', kinds: ['passive'],
    description: 'Si quelqu’un se trompe en te désignant comme cible, tu reçois un indice sur lui.',
    params: [{ key: 'hints', label: 'Indices reçus', type: 'int', default: 1, min: 1, max: 3 }] },
  { code: 'extra_hint', label: 'Indice supplémentaire', kinds: ['active'],
    description: 'Révèle un vrai trait de ta cible, à toi seul.',
    params: [{ key: 'hints', label: 'Indices révélés', type: 'int', default: 1, min: 1, max: 2 }] },
  { code: 'hunter_trace', label: 'Contre-filature', kinds: ['active', 'passive'],
    description: 'Révèle un trait de la personne qui te chasse.',
    params: [{ key: 'hints', label: 'Traits révélés', type: 'int', default: 1, min: 1, max: 2 }] },
  { code: 'shield', label: 'Bouclier', kinds: ['active'],
    description: 'Pendant un temps, une désignation correcte contre toi est refusée (le chasseur subit l’attente).',
    params: [{ key: 'durationMin', label: 'Durée', type: 'int', default: 10, min: 1, max: 60, unit: 'min' }] },
  { code: 'double_trap', label: 'Mot de secours', kinds: ['active'],
    description: 'Donne un second mot piège alternatif lorsque ta cible est identifiée.',
    params: [] },
  { code: 'eavesdrop', label: 'Oreille indiscrète', kinds: ['active'],
    description: 'Intercepte la prochaine info ou erreur de désignation d’un agent choisi.',
    params: [] },
];

// ── Quêtes flash ─────────────────────────────────────────────────
const QUEST_KINDS = [
  { code: 'photo', label: 'Photo', validations: ['vote', 'honor'],
    description: 'Prendre une photo dans le temps imparti. Un autre joueur valide ; la photo est effacée en fin de partie.',
    params: [{ key: 'instruction', label: 'Consigne affichée', type: 'text', default: '' }] },
  { code: 'tictactoe', label: 'Morpion contre Spy', validations: ['auto'],
    description: 'Gagner une partie de morpion contre le bot Spy.',
    params: [{ key: 'difficulty', label: 'Niveau de Spy', type: 'select', default: 'normal',
      options: [['easy', 'Distrait'], ['normal', 'Rusé'], ['hard', 'Imbattable ou presque']] }] },
  { code: 'decrypt', label: 'Décryptage', validations: ['auto'],
    description: 'Casser un code secret (chiffres bien ou mal placés).',
    params: [
      { key: 'length', label: 'Longueur du code', type: 'int', default: 4, min: 3, max: 6 },
      { key: 'attempts', label: 'Essais', type: 'int', default: 8, min: 3, max: 15 },
    ] },
  { code: 'free', label: 'Défi libre', validations: ['vote', 'honor'],
    description: 'Une consigne en vrai, validée par un autre joueur ou sur l’honneur.',
    params: [{ key: 'instruction', label: 'Consigne affichée', type: 'text', default: '' }] },
];

const VALIDATIONS = [['vote', 'Vote d’un autre joueur'], ['auto', 'Automatique (mini-jeu)'], ['honor', 'Sur l’honneur']];
const REWARDS = [['none', 'Aucune'], ['hint', 'Un indice sur sa cible'], ['unlock_power', 'Débloque son pouvoir'], ['cooldown_reset', 'Remet ses attentes à zéro']];
const PENALTIES = [['none', 'Aucune'], ['reveal_trait_to_hunter', 'Un de ses traits révélé à son chasseur']];

// Jeux qui utilisent pouvoirs et quêtes (les autres n'ont pas de moteur pour eux).
const POWER_GAMES = ['dossier'];
const QUEST_GAMES = ['dossier'];

// ── Valeurs de départ ────────────────────────────────────────────
const DEFAULT_POWERS = [
  { slug: 'brouilleur', name: 'Le Brouilleur', kind: 'active', effect: 'fake_hint', cooldown: 1800, unlock: 'start',
    description: 'Envoie une fausse notification avec un trait inventé à un joueur au choix.', params: { traits: 1 } },
  { slug: 'scanner', name: 'Le Scanner', kind: 'active', effect: 'force_reveal', cooldown: 2700, unlock: 'quest',
    description: 'Force un joueur à révéler l’un de ses traits secrets à son chasseur.', params: { chooser: 'target' } },
  { slug: 'contre-espionnage', name: 'Contre-Espionnage', kind: 'passive', effect: 'counter_intel', cooldown: 0, unlock: 'start',
    description: 'Si quelqu’un se trompe en te visant, tu reçois un indice sur lui.', params: { hints: 1 } },
  { slug: 'bouclier', name: 'Le Bouclier', kind: 'active', effect: 'shield', cooldown: 2700, unlock: 'quest',
    description: 'Pendant 5 min, bloque même une désignation correcte contre toi et te prévient.', params: { durationMin: 5 } },
  { slug: 'indice-supp', name: 'Indice supplémentaire', kind: 'active', effect: 'extra_hint', cooldown: 1800, unlock: 'start',
    description: 'Révèle immédiatement un vrai critère de ta cible.', params: { hints: 1 } },
  { slug: 'mot-secours', name: 'Mot de secours', kind: 'active', effect: 'double_trap', cooldown: 3600, unlock: 'start',
    description: 'Une fois ta cible identifiée, te donne un 2e mot piège alternatif.', params: {} },
  { slug: 'oreille-discrete', name: 'Oreille indiscrète', kind: 'active', effect: 'eavesdrop', cooldown: 2400, unlock: 'start',
    description: 'Espionne un agent : tu reçois une copie de sa prochaine info ou erreur.', params: {} },
];

const DEFAULT_QUESTS = [
  { slug: 'photo-verre', title: 'Photo du verre', kind: 'photo', duration: 300, validation: 'vote', reward: 'hint',
    description: 'Prends une photo de ton verre en moins de 5 minutes.', params: { instruction: 'Ton verre, en entier, sur la photo.' } },
  { slug: 'morpion-spy', title: 'Morpion contre Spy', kind: 'tictactoe', duration: 180, validation: 'auto', reward: 'unlock_power',
    description: 'Bats Spy au morpion.', params: { difficulty: 'normal' } },
  { slug: 'decryptage', title: 'Décryptage express', kind: 'decrypt', duration: 240, validation: 'auto', reward: 'hint', enabled: 0,
    description: 'Casse le code à 4 chiffres avant la fin du chrono.', params: { length: 4, attempts: 8 } },
  { slug: 'trinquer', title: 'Trinquer en douce', kind: 'free', duration: 300, validation: 'vote', reward: 'cooldown_reset',
    description: 'Trinque avec trois agents différents sans qu’ils sachent pourquoi.', params: { instruction: 'Un autre joueur confirme.' } },
];

// Mots naturels en soirée : [mot, difficulté 1 facile à placer … 3 difficile].
const DEFAULT_TRAP_WORDS = [
  ['franchement', 1], ['carrément', 1], ['grave', 1], ['trop bien', 1], ['génial', 1], ['délicieux', 1], ['bizarre', 1],
  ['vacances', 1], ['week-end', 1], ['demain', 1], ['travail', 1], ['musique', 1], ['photo', 1], ['soirée', 1],
  ['anniversaire', 1], ['chaussures', 1], ['fatigué', 1], ['incroyable', 1], ['sérieusement', 1], ['dimanche', 1],
  ['pizza', 2], ['fromage', 2], ['météo', 2], ['parapluie', 2], ['ascenseur', 2], ['chaussettes', 2], ['vélo', 2],
  ['plage', 2], ['montagne', 2], ['Netflix', 2], ['chocolat', 2], ['embouteillage', 2], ['pyjama', 2], ['voisin', 2],
  ['karaoké', 2], ['barbecue', 2], ['réveil', 2], ['lunettes', 2], ['dentiste', 2], ['bouchon', 2], ['glaçons', 2],
  ['cacahuètes', 2], ['moustique', 2], ['coiffeur', 2], ['permis', 2], ['facture', 2],
  ['kangourou', 3], ['pingouin', 3], ['saucisson', 3], ['trampoline', 3], ['Bretagne', 3], ['astronaute', 3],
  ['crocodile', 3], ['lasagnes', 3], ['ukulélé', 3], ['brocoli', 3], ['tournevis', 3], ['éléphant', 3],
  ['Tour Eiffel', 3], ['pétanque', 3],
];

// Prompts système de l'IA : la sortie est toujours du JSON strict, validé par le serveur.
const DEFAULT_PROMPTS = {
  alibi: 'Tu es Spy, chat noir et scénariste de l’Agence SPYERED. Écris un alibi pour un duo de suspects lors d’une soirée '
    + 'entre amis. L’histoire doit être crédible, précise (horaires, lieux, objets, personnes croisées) et tenir en 150 à 250 mots. '
    + 'Ajoute 12 questions d’interrogatoire : 6 « preparee » (réponse dans le texte) et 6 « imprevue » (détail absent du texte, à improviser). '
    + 'Réponds uniquement en JSON : {"title": "", "theme": "", "story": "", "questions": [{"type": "preparee|imprevue", "question": "", "answer": ""}]}.',
  alibi_blind: 'Tu es Spy, scénariste de l’Agence SPYERED. Écris un pitch de deux lignes pour un duel d’alibi à l’aveugle, puis 10 questions '
    + 'd’improvisation pour l’interroger. Réponds uniquement en JSON : {"title": "", "theme": "", "pitch": "", "questions": [""]}.',
  character_pack: 'Tu es Spy, chef des opérations de l’Agence SPYERED. Crée des personnages entièrement fictifs (aucun lien avec de vraies '
    + 'personnes) pour une soirée de déduction. Chaque fiche a 5 critères courts et observables : couverture, tenue du soir, physique, '
    + 'personnalité, habitudes. Les fiches doivent se recouper partiellement pour rendre la déduction intéressante, sans doublon exact. '
    + 'Réponds uniquement en JSON : {"title": "", "theme": "", "characters": [{"code_name": "", "cover": "", "outfit": "", "physical": "", "personality": "", "habits": ""}]}.',
  extra_characters: 'Tu es Spy. Complète un pack de personnages fictifs existant en gardant son thème et son ton. Les nouvelles fiches suivent '
    + 'le même format et ne doivent dupliquer aucune fiche existante. Réponds uniquement en JSON : {"characters": [{"code_name": "", "cover": "", "outfit": "", "physical": "", "personality": "", "habits": ""}]}.',
  solo_case: 'Tu es Spy. Crée une enquête solo : exactement 6 suspects fictifs (aucun lien avec de vraies personnes) avec 5 critères courts '
    + 'chacun (cover : couverture, outfit : tenue, physical : physique, personality : personnalité, habits : habitudes). Le coupable (index 0 à 5) '
    + 'a un dossier unique : chaque innocent partage 2 à 4 de ses critères mais jamais les 5. Ajoute un mot piège naturel, 3 échanges de duel '
    + 'où « prompt » est la réplique du suspect et « replies » 3 réponses possibles de l’agent dont une seule bonne (celle qui met le suspect '
    + 'en confiance et l’amène vers le mot piège), et « slip » : la phrase où le suspect prononce le mot piège. Réponds uniquement en JSON : '
    + '{"title": "", "theme": "", "suspects": [{"code_name": "", "cover": "", "outfit": "", "physical": "", "personality": "", "habits": ""}], '
    + '"culprit": 0, "trap_word": "", "slip": "", "duel": [{"prompt": "", "replies": [{"text": "", "good": true}]}]}.',
  trap_words: 'Tu es Spy. Propose des mots ou courtes expressions françaises qu’on peut faire dire naturellement à quelqu’un pendant une '
    + 'soirée, sans éveiller les soupçons. Varie la difficulté de 1 (très courant) à 3 (insolite). Réponds uniquement en JSON : '
    + '{"words": [{"word": "", "difficulty": 1}]}.',
  hint: 'Tu es Spy, informateur de l’Agence SPYERED. À partir d’un trait d’un personnage, formule un indice court, mystérieux mais exact, '
    + 'en une phrase. Réponds uniquement en JSON : {"hint": ""}.',
};

/** Réglages par défaut d'un jeu. */
function defaultsOf(game) {
  return Object.fromEntries((RULES[game] || []).map(f => [f.key, f.default]));
}

/**
 * Valide des valeurs contre une liste de champs. Renvoie { value } ou { error }.
 * Les clés inconnues sont ignorées ; les clés absentes prennent la valeur par défaut.
 */
function validateFields(fields, input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const f of fields) {
    const v = src[f.key] === undefined ? f.default : src[f.key];
    if (f.type === 'bool') {
      if (typeof v !== 'boolean') return { error: f.label + ' : oui ou non attendu.' };
      out[f.key] = v;
    } else if (f.type === 'int') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < f.min || n > f.max) return { error: f.label + ' : entre ' + f.min + ' et ' + f.max + '.' };
      out[f.key] = n;
    } else if (f.type === 'select') {
      if (!f.options.some(([o]) => o === v)) return { error: f.label + ' : valeur inconnue.' };
      out[f.key] = v;
    } else {
      const s = String(v ?? '').trim();
      if (s.length > 300) return { error: f.label + ' : 300 caractères au plus.' };
      out[f.key] = s;
    }
  }
  return { value: out };
}

/** Insère les valeurs de départ manquantes (pouvoirs, quêtes, mots pièges, prompts). */
function seedCatalog(db) {
  const now = Date.now();
  const power = db.prepare(`INSERT OR IGNORE INTO powers
    (game_code, slug, name, description, kind, effect, params_json, cooldown_sec, unlock, created_at, updated_at)
    VALUES ('dossier', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const quest = db.prepare(`INSERT OR IGNORE INTO quests
    (game_code, slug, title, description, kind, duration_sec, validation, reward, params_json, enabled, created_at, updated_at)
    VALUES ('dossier', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const word = db.prepare(`INSERT OR IGNORE INTO trap_words (word, theme, difficulty, source, created_at)
    VALUES (?, 'soirée', ?, 'system', ?)`);
  const prompt = db.prepare(`INSERT OR IGNORE INTO ai_prompts (purpose, system_prompt, temperature, updated_at) VALUES (?, ?, ?, ?)`);
  const config = db.prepare(`UPDATE game_types SET config_json = ? WHERE code = ? AND config_json = '{}'`);
  db.transaction(() => {
    for (const p of DEFAULT_POWERS) power.run(p.slug, p.name, p.description, p.kind, p.effect, JSON.stringify(p.params), p.cooldown, p.unlock, now, now);
    for (const q of DEFAULT_QUESTS) quest.run(q.slug, q.title, q.description, q.kind, q.duration, q.validation, q.reward, JSON.stringify(q.params), q.enabled ?? 1, now, now);
    for (const [w, d] of DEFAULT_TRAP_WORDS) word.run(w, d, now);
    for (const [purpose, text] of Object.entries(DEFAULT_PROMPTS)) prompt.run(purpose, text, purpose === 'hint' ? 0.7 : 0.9, now);
    for (const game of Object.keys(RULES)) config.run(JSON.stringify(defaultsOf(game)), game);
  })();
  require('./alibis-seed').seedAlibis(db);
  require('./packs-seed').seedPacks(db);
  require('./solo-seed').seedSoloCases(db);
}

module.exports = {
  RULES, EFFECTS, QUEST_KINDS, VALIDATIONS, REWARDS, PENALTIES, POWER_GAMES, QUEST_GAMES,
  DEFAULT_PROMPTS, defaultsOf, validateFields, seedCatalog,
};
