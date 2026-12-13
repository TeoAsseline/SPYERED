/**
 * lib/mailer.js — envoi des e-mails transactionnels (vérification, connexion, réinitialisation…).
 *
 * Sans SMTP configuré, rien n'est envoyé : hors production, le lien est écrit dans la
 * console et renvoyé à l'interface (devLink), ce qui permet de développer sans serveur
 * de courrier. En production, un lien n'apparaît jamais ni dans les journaux ni dans une réponse.
 */
'use strict';

const SMTP_READY = !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
const FROM = process.env.SMTP_FROM || 'SPYERED <noreply@spyered.teoasseline.fr>';
const PROD = process.env.NODE_ENV === 'production';

let transporter = null;

/** Adresse masquée pour les journaux : « t***@exemple.fr ». */
const maskEmail = to => String(to).replace(/^(.).*(@.*)$/, '$1***$2');

function getTransporter() {
  if (!SMTP_READY) return null;
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Gabarit HTML commun : charte SPYERED (noir, anthracite, rouge), styles en ligne pour les messageries. */
function template({ title, intro, button, link, footer }) {
  return `<!DOCTYPE html>
<html lang="fr"><body style="margin:0;padding:24px;background:#09090B;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#FAFAFA">
  <div style="max-width:520px;margin:0 auto;background:#141418;border:1px solid #27272A;border-top:3px solid #E11D48;border-radius:16px;padding:32px">
    <p style="margin:0 0 6px;font:700 12px/1 Consolas,Menlo,monospace;letter-spacing:4px;color:#E11D48">AGENCE SPYERED</p>
    <p style="margin:0 0 22px;font:800 22px/1 Consolas,Menlo,monospace;letter-spacing:6px">SPYE<span style="color:#E11D48">RED</span></p>
    <h1 style="margin:0 0 14px;font-size:21px;color:#FAFAFA">${esc(title)}</h1>
    <p style="margin:0 0 24px;color:#A1A1AA;line-height:1.55">${esc(intro)}</p>
    <p style="margin:0 0 24px">
      <a href="${esc(link)}" style="display:inline-block;padding:14px 26px;border-radius:10px;background:#E11D48;color:#FAFAFA;font:700 14px/1 Consolas,Menlo,monospace;letter-spacing:1px;text-transform:uppercase;text-decoration:none">${esc(button)}</a>
    </p>
    <p style="margin:0 0 8px;color:#71717A;font-size:13px">Si le bouton ne fonctionne pas, copie ce lien :</p>
    <p style="margin:0 0 24px;color:#F43F5E;font-size:13px;word-break:break-all">${esc(link)}</p>
    <p style="margin:0;color:#71717A;font-size:13px;line-height:1.5">${esc(footer)}</p>
  </div>
</body></html>`;
}

const MAILS = {
  verify: link => ({
    subject: 'Confirme ton adresse e-mail — SPYERED',
    title: 'Confirme ton adresse',
    intro: 'Bienvenue à l’Agence ! Spy t’attend pour ton premier briefing. Clique pour activer ton compte.',
    button: 'Activer mon compte',
    footer: 'Ce lien expire dans 24 heures. Si tu n’es pas à l’origine de cette inscription, ignore ce message.',
  }),
  magic: link => ({
    subject: 'Ton lien de connexion — SPYERED',
    title: 'Connexion à SPYERED',
    intro: 'Clique sur le bouton pour te connecter. Aucun mot de passe à saisir.',
    button: 'Me connecter',
    footer: 'Ce lien expire dans 15 minutes et ne fonctionne qu’une seule fois. Si tu n’as rien demandé, ignore ce message.',
  }),
  reset: link => ({
    subject: 'Réinitialise ton mot de passe — SPYERED',
    title: 'Nouveau mot de passe',
    intro: 'Tu as demandé à réinitialiser ton mot de passe. Clique pour en choisir un nouveau.',
    button: 'Choisir un mot de passe',
    footer: 'Ce lien expire dans 30 minutes et ne fonctionne qu’une seule fois. Si tu n’as rien demandé, ignore ce message : ton mot de passe actuel reste valable.',
  }),
  // Inscription avec une adresse déjà inscrite : l'écran dit toujours « vérifie tes mails »,
  // et c'est ce message-ci qui part. Personne ne peut tester qui est inscrit.
  exists: link => ({
    subject: 'Tu as déjà un compte — SPYERED',
    title: 'Tu as déjà un compte',
    intro: 'Quelqu’un (sans doute toi) a voulu créer un compte SPYERED avec cette adresse, mais elle en a déjà un. Connecte-toi, ou demande un lien de connexion si tu as oublié ton mot de passe.',
    button: 'Me connecter',
    footer: 'Si tu n’es pas à l’origine de cette demande, ignore ce message : rien n’a changé sur ton compte.',
  }),
  email: link => ({
    subject: 'Confirme ta nouvelle adresse — SPYERED',
    title: 'Confirme ta nouvelle adresse',
    intro: 'Tu as demandé à utiliser cette adresse pour ton compte SPYERED. Clique pour confirmer le changement.',
    button: 'Confirmer cette adresse',
    footer: 'Ce lien expire dans 30 minutes. Si tu n’as rien demandé, ignore ce message.',
  }),
  'email-notice': link => ({
    subject: 'Changement d’adresse demandé — SPYERED',
    title: 'Changement d’adresse demandé',
    intro: 'Un changement d’adresse e-mail vient d’être demandé sur ton compte SPYERED. Il ne prendra effet qu’une fois la nouvelle adresse confirmée. Si ce n’est pas toi, connecte-toi et change ton mot de passe.',
    button: 'Ouvrir SPYERED',
    footer: 'Message envoyé à ton adresse actuelle, par sécurité.',
  }),
};

/**
 * Envoie un e-mail transactionnel.
 * @param {keyof MAILS} kind
 * @returns {Promise<{sent: boolean, devLink?: string, error?: string}>}
 *   `devLink` n'est renvoyé que si aucun SMTP n'est configuré.
 */
async function sendMail(kind, to, link) {
  const m = MAILS[kind](link);
  const html = template({ ...m, link });
  const text = m.title + '\n\n' + m.intro + '\n\n' + link + '\n\n' + m.footer;
  const tx = getTransporter();

  if (!tx) {
    // Un lien de connexion vaut un mot de passe : jamais dans les journaux de production.
    if (PROD) {
      console.error('  ⚠️  [' + kind + '] SMTP non configuré : aucun e-mail envoyé à ' + maskEmail(to));
      return { sent: false, devLink: link };
    }
    console.log('\n  ✉️  [' + kind + '] SMTP non configuré — lien pour ' + to + ' :\n     ' + link + '\n');
    return { sent: false, devLink: link };
  }

  try {
    await tx.sendMail({ from: FROM, to, subject: m.subject, html, text });
    console.log('  ✉️  [' + kind + '] envoyé à ' + (PROD ? maskEmail(to) : to));
    return { sent: true };
  } catch (err) {
    console.error('  ❌ [' + kind + '] échec SMTP pour ' + (PROD ? maskEmail(to) : to) + ' :', err.message);
    return { sent: false, error: "L'e-mail n'a pas pu être envoyé. Réessaie dans un instant." };
  }
}

module.exports = { sendMail, SMTP_READY, maskEmail };
