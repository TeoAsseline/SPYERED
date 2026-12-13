/**
 * scripts/logo.js — source unique du logo SPYERED, « L'Œil du Chat Espion ».
 *
 * Une tête de chat aux oreilles pointues, tracée en blanc fin, encadre un œil de chat
 * rouge (amande horizontale, pupille fendue verticale) : le regard de Spy. Autour de
 * l'œil, un anneau de visée sobre en quatre arcs : le viseur d'une caméra cachée.
 *
 * Toutes les formes tiennent dans un cercle de rayon 180 autour du centre (256, 256) :
 * elles restent visibles quand Android découpe l'icône (zone sûre « maskable » = rayon 205).
 */
'use strict';

const COLORS = {
  black: '#09090B',
  white: '#FAFAFA',
  red:   '#E11D48',
};

const CY = 288;                                       // centre vertical de l'œil

const HEAD = 'M204 400 C150 376 124 308 138 228 L164 110 L228 182 Q256 172 284 182 L348 110 L374 228 C388 308 362 376 308 400';
const EYE = `M196 ${CY} Q256 ${CY - 50} 316 ${CY} Q256 ${CY + 50} 196 ${CY} Z`;
const PUPIL = `M256 ${CY - 33} C265 ${CY - 15} 265 ${CY + 15} 256 ${CY + 33} C247 ${CY + 15} 247 ${CY - 15} 256 ${CY - 33} Z`;

/** Arc de cercle autour de l'œil, de a0 à a1 degrés. */
function arc(r, a0, a1) {
  const pt = a => [256 + r * Math.cos(a * Math.PI / 180), CY + r * Math.sin(a * Math.PI / 180)]
    .map(v => +v.toFixed(1));
  const [x0, y0] = pt(a0);
  const [x1, y1] = pt(a1);
  return `M${x0} ${y0} A${r} ${r} 0 0 1 ${x1} ${y1}`;
}

/** Anneau de visée : quatre arcs, et une graduation courte dans chaque ouverture. */
function scope() {
  const r = 84;
  const arcs = [[-65, -25], [25, 65], [115, 155], [205, 245]].map(([a, b]) => arc(r, a, b)).join(' ');
  const ticks = `M256 ${CY - r - 8} V${CY - r + 8} M256 ${CY + r - 8} V${CY + r + 8} `
    + `M${256 - r - 8} ${CY} H${256 - r + 8} M${256 + r - 8} ${CY} H${256 + r + 8}`;
  return `<path d="${arcs} ${ticks}" fill="none" stroke="${COLORS.red}" stroke-width="3.5" stroke-linecap="round" opacity="0.75"/>`;
}

/**
 * @param {object} opts
 * @param {'rounded'|'square'|'none'} [opts.background='rounded']
 * @param {boolean} [opts.glow=true]   halo rouge discret autour de l'œil
 * @param {boolean} [opts.small=false] petites tailles (favicon) : trait épais, œil agrandi, sans viseur
 */
function logoSvg({ background = 'rounded', glow = true, small = false } = {}) {
  const bg = background === 'none' ? ''
    : background === 'square' ? `<rect width="512" height="512" fill="${COLORS.black}"/>`
    : `<rect width="512" height="512" rx="112" fill="${COLORS.black}"/>`;

  const halo = glow ? `
  <defs>
    <filter id="spy-glow" x="-50%" y="-100%" width="200%" height="300%">
      <feGaussianBlur stdDeviation="10"/>
    </filter>
  </defs>
  <path d="${EYE}" fill="${COLORS.red}" opacity="0.35" filter="url(#spy-glow)"/>` : '';

  const eyeScale = small ? ` transform="translate(256 ${CY}) scale(1.3) translate(-256 -${CY})"` : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="SPYERED">
  <title>SPYERED</title>
  ${bg}${halo}
  <path d="${HEAD}" fill="none" stroke="${COLORS.white}" stroke-width="${small ? 24 : 9}" stroke-linecap="round" stroke-linejoin="round"/>
  ${small ? '' : scope()}
  <g${eyeScale}>
    <path d="${EYE}" fill="${COLORS.red}"/>
    <path d="${PUPIL}" fill="${COLORS.black}"/>
    ${small ? '' : `<circle cx="273" cy="${CY - 12}" r="4.5" fill="${COLORS.white}"/>`}
  </g>
</svg>
`;
}

module.exports = { logoSvg, COLORS };
