/** Foreword's picture: a letter crossing the hills at dusk. Drawn here so the app loads no images. */
export const Dusk = ({ wide }: { wide?: boolean }) => <svg className="dusk" viewBox={wide ? '0 0 1200 800' : '0 0 260 420'} preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3d0c1b" /><stop offset=".42" stopColor="#8a1c37" /><stop offset=".72" stopColor="#dc5a4a" /><stop offset="1" stopColor="#f7b267" /></linearGradient>
    <linearGradient id="trail" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="1" stopColor="#fff" stopOpacity=".85" /></linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#sky)" />
  {wide ? <>
    <circle cx="600" cy="640" r="92" fill="#ffe0a3" />
    <path d="M0 640c160-90 300-70 460-10s300 40 420-20 230-60 320-20v210H0Z" fill="#b13a49" />
    <path d="M0 700c190-70 330-20 520 0s360-80 680-20v120H0Z" fill="#7a1b33" />
    <path d="M0 752c260-60 480 10 700-10s360-30 500 0v58H0Z" fill="#43101f" />
    <path d="M40 560C220 570 330 420 505 392" fill="none" stroke="url(#trail)" strokeWidth="4" strokeDasharray="2 14" strokeLinecap="round" />
    <Letter x={525} y={340} s={2.2} />
  </> : <>
    <circle cx="186" cy="316" r="27" fill="#ffe0a3" />
    <path d="M0 326c40-26 78-20 118-4s92 8 142-14v112H0Z" fill="#b13a49" />
    <path d="M0 362c54-24 96-4 142 2s84-24 118-14v70H0Z" fill="#7a1b33" />
    <path d="M0 392c70-20 118 6 176-2s60-8 84-4v34H0Z" fill="#43101f" />
    <path d="M14 274c62 4 92-46 138-56" fill="none" stroke="url(#trail)" strokeWidth="2" strokeDasharray="1 7" strokeLinecap="round" />
    <Letter x={158} y={194} s={1} />
  </>}
</svg>
const Letter = ({ x, y, s }: { x: number; y: number; s: number }) => <g transform={`translate(${x} ${y}) rotate(-14) scale(${s})`}>
  <rect width="50" height="34" rx="3" fill="#fff" /><path d="m2 3 23 17L48 3" fill="none" stroke="#c22f4c" strokeWidth="2" strokeLinejoin="round" />
  <path d="M3 32h7M17 32h7M31 32h7" stroke="#c22f4c" strokeWidth="3" /><path d="M10 32h7M24 32h7M38 32h8" stroke="#2b6fd0" strokeWidth="3" />
</g>
export const Mark = () => <svg className="mark" viewBox="0 0 34 26" aria-hidden="true"><rect x="1" y="1" width="32" height="24" rx="4" fill="#fff" /><path d="M2 4 17 15 32 4" fill="none" stroke="#c22f4c" strokeWidth="2.6" strokeLinejoin="round" /><path d="M4 23h5M14 23h5M24 23h5" stroke="#c22f4c" strokeWidth="2.4" /><path d="M9 23h5M19 23h5" stroke="#2b6fd0" strokeWidth="2.4" /></svg>
