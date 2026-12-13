/**
 * scripts/logo.js — source unique du logo SPYERED, « L'Œil du Chat Espion ».
 *
 * Deux oreilles de chat pointues tracées en blanc fin encadrent un œil unique en fente
 * verticale rouge : le regard de Spy et le viseur laser d'une caméra cachée (les quatre
 * graduations autour de l'œil).
 *
 * Toutes les formes tiennent dans un cercle de rayon 175 autour du centre (256, 256) :
 * elles restent visibles quand Android découpe l'icône (zone sûre « maskable » = rayon 205).
 */
'use strict';

const COLORS = {
  black: '#09090B',
  white: '#FAFAFA',
  red:   '#E11D48',
};

/**
 * @param {object} opts
 * @param {'rounded'|'square'|'none'} [opts.background='rounded']
 * @param {boolean} [opts.glow=true]  halo rouge autour de l'œil
 * @param {boolean} [opts.small=false] petites tailles (favicon) : trait épais, sans graduations
 */
function logoSvg({ background = 'rounded', glow = true, small = false } = {}) {
  const bg = background === 'none' ? ''
    : background === 'square' ? `<rect width="512" height="512" fill="${COLORS.black}"/>`
    : `<rect width="512" height="512" rx="112" fill="${COLORS.black}"/>`;

  const eye = 'M256 226 C275 258 275 318 256 350 C237 318 237 258 256 226 Z';

  const halo = glow ? `
  <defs>
    <filter id="spy-glow" x="-100%" y="-50%" width="300%" height="200%">
      <feGaussianBlur stdDeviation="14"/>
    </filter>
  </defs>
  <path d="${eye}" fill="${COLORS.red}" opacity="0.55" filter="url(#spy-glow)"/>` : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="SPYERED">
  <title>SPYERED</title>
  ${bg}${halo}
  <path d="M204 396 C152 372 126 306 140 228 L166 112 L228 184 Q256 174 284 184 L346 112 L372 228 C386 306 360 372 308 396"
        fill="none" stroke="${COLORS.white}" stroke-width="${small ? 24 : 10}" stroke-linecap="round" stroke-linejoin="round"/>
  ${small ? '' : `<g stroke="${COLORS.red}" stroke-width="6" stroke-linecap="round" opacity="0.8">
    <line x1="256" y1="198" x2="256" y2="212"/>
    <line x1="256" y1="364" x2="256" y2="378"/>
    <line x1="200" y1="288" x2="214" y2="288"/>
    <line x1="298" y1="288" x2="312" y2="288"/>
  </g>`}
  <path d="${eye}" fill="${COLORS.red}"${small ? ' transform="translate(256 288) scale(1.35) translate(-256 -288)"' : ''}/>
  ${small ? '' : `<circle cx="251" cy="270" r="4.5" fill="${COLORS.white}" opacity="0.9"/>`}
</svg>
`;
}

module.exports = { logoSvg, COLORS };
