export const PALETTES = [
  {
    id: 'obsidian',
    name: 'Warm Obsidian',
    dayName: 'Morning Paper',
    vibe: 'Espresso charcoal & burnt ember',
    darkSwatches: ['#12100E', '#1B1815', '#2E241E', '#D96B38', '#F2ECE1'],
    lightSwatches: ['#F6F2EB', '#EFE9DF', '#F4E2D6', '#C75927', '#1D1916'],
  },
  {
    id: 'forest',
    name: 'Deep Forest',
    dayName: 'Moss & Linen',
    vibe: 'Pine dusk & botanical sage',
    darkSwatches: ['#0E1411', '#151E19', '#203126', '#7EB38A', '#E8F0EA'],
    lightSwatches: ['#F1F5F1', '#E6EDE7', '#DAE8DD', '#3B7A52', '#152119'],
  },
  {
    id: 'plum',
    name: 'Midnight Plum',
    dayName: 'Orchid Parchment',
    vibe: 'Velvet fig & muted rose',
    darkSwatches: ['#131016', '#1C1721', '#302235', '#C782A8', '#F0EAF5'],
    lightSwatches: ['#F5F1F7', '#ECE5F0', '#EEDCE8', '#9A4D79', '#201726'],
  },
  {
    id: 'oxblood',
    name: 'Oxblood Espresso',
    dayName: 'Rosewood Clay',
    vibe: 'Roasted cacao & warm terracotta',
    darkSwatches: ['#140E0F', '#1E1516', '#361F22', '#C95B55', '#F4EAE8'],
    lightSwatches: ['#F7F1F0', '#EFE5E4', '#F2DCDA', '#9E3A36', '#241617'],
  },
  {
    id: 'slate',
    name: 'Slate Dusk',
    dayName: 'Mist & Chalk',
    vibe: 'Architectural slate & steel sky',
    darkSwatches: ['#101317', '#171C22', '#222E3B', '#7FA2C7', '#E8EEF5'],
    lightSwatches: ['#F1F4F7', '#E5EBF1', '#DCE6F1', '#3F6A94', '#151E28'],
  },
  {
    id: 'sand',
    name: 'Sand & Clay',
    dayName: 'Warm Sandstone',
    vibe: 'Desert dune & raw ochre',
    darkSwatches: ['#161310', '#201C17', '#352A20', '#C9915A', '#F3EAD9'],
    lightSwatches: ['#F4EFE6', '#EAE1D3', '#EFE0CC', '#A96B36', '#251D14'],
  },
];

export function applyTheme(paletteId, scheme, grain = true) {
  const root = document.documentElement;
  root.setAttribute('data-palette', paletteId || 'obsidian');
  root.setAttribute('data-scheme', scheme || 'dark');
  root.setAttribute('data-grain', grain ? 'on' : 'off');
  try {
    localStorage.setItem('oye_v1_prefs', JSON.stringify({ palette: paletteId, scheme, grain }));
  } catch {}
}

export function exportActiveCssTokens() {
  const cs = getComputedStyle(document.documentElement);
  const keys = [
    '--bg-canvas', '--bg-surface', '--bg-elevated', '--bg-bubble-in',
    '--bg-bubble-out', '--text-primary', '--text-secondary', '--text-muted',
    '--accent', '--warm-highlight', '--border-subtle', '--border-strong',
  ];
  const lines = keys.map((k) => `  ${k}: ${cs.getPropertyValue(k).trim()};`);
  return `:root {\n${lines.join('\n')}\n}`;
}
