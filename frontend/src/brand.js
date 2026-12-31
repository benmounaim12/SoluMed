// Identité affichée avant la connexion (après connexion : raison sociale des paramètres)
// Une même application sert plusieurs sociétés : la marque est choisie à la construction (VITE_MARQUE)
const MARQUES = {
  solumed: { nom: 'Solution Med', sous: 'Location d\'engins BTP · Tout-venant', ville: 'Fès',
    accroche: 'Location d\'engins BTP et livraison de tout-venant. Connecte-toi pour continuer.' },
  ghantrav: { nom: 'Ghandouri Trav', sous: 'Location d\'engins · Transport · Tout-venant', ville: 'Tanger',
    accroche: 'Location d\'engins, transport et livraison de tout-venant. Connecte-toi pour continuer.' },
};
export const marque = MARQUES[import.meta.env.VITE_MARQUE] ? import.meta.env.VITE_MARQUE : 'solumed';
export const brand = { ...MARQUES[marque], logo: null };
