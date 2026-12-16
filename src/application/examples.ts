import intro from '../../public/examples/intro-preparedness.json';
import southeast from '../../public/examples/southeast-finland.json';
import southeastHubs from '../../public/examples/southeast-finland-hubs.json';
import nepal from '../../public/examples/nepal-earthquake.json';
import nepalIntro from '../../public/examples/nepal-earthquake-intro.json';
import mozambique from '../../public/examples/mozambique-cyclone.json';
import mozambiqueIntro from '../../public/examples/mozambique-cyclone-intro.json';

/** Bundled fictional scenarios. The first one is loaded on a first visit. */
export const EXAMPLES = [
  { key: 'intro', name: 'Introductory preparedness exercise', description: 'Quick to read: three sites around Lahti (a shelter, a distribution point, a clinic), a small fleet, 20 min loading and 15 min unloading.', data: intro },
  { key: 'southeast', name: 'Southeast Finland regional exercise', description: 'Fictional prolonged outage in severe winter weather. Larger regional network from Lahti to Porvoo, Mikkeli and Imatra: 20 sites including distribution points, temporary clinics and reception shelters, mixed fleet, 30 min loading and 20 min unloading, clinics first, planned on the road network.', data: southeast },
  { key: 'southeast-hubs', name: 'Southeast Finland with hubs', description: 'The regional exercise with pre-stocked hubs at Kouvola and Lappeenranta (light trucks and vans based there, 40 % of every item in stock at each hub) and the same total fleet as the regional exercise without hubs. Try the case study bridges to see whether hubs help.', data: southeastHubs },
  { key: 'nepal', name: 'Nepal earthquake (fictional)', description: 'Fictional Himalayan earthquake around Kathmandu: 37 towns and temporary clinics, landslide and bridge damage, 8 candidate hubs. Roads from OpenStreetMap (class speeds only).', data: nepal },
  { key: 'nepal-intro', name: 'Nepal earthquake, introductory variant', description: 'The Nepal case with 12 sites, 4 candidate hubs and 13 vehicles. Optimizes in a few seconds.', data: nepalIntro },
  { key: 'mozambique', name: 'Mozambique cyclone and flooding (fictional)', description: 'Fictional cyclone and flooding around Beira: 33 sites from Beira to Chimoio, flooded floodplains and river crossings, 8 candidate hubs. Roads from OpenStreetMap (class speeds only).', data: mozambique },
  { key: 'mozambique-intro', name: 'Mozambique cyclone, introductory variant', description: 'The Mozambique case with 12 sites, 4 candidate hubs and 16 vehicles.', data: mozambiqueIntro },
] as const;
export type ExampleKey = (typeof EXAMPLES)[number]['key'];

/** Where the published documents live; the app only links to them. */
export const DOCS_BASE = 'https://github.com/PetukkaS/reliefflow/blob/main/';
export type GuidedView = 'compare' | 'optimize';
/** Gallery cards (SPEC 5.17): which examples are flagship case studies, their road package, case-study document and guided experiment. */
export const GALLERY: readonly { key: ExampleKey; title: string; road: string; doc: string; view: GuidedView; guide: string; flagship: boolean }[] = [
  { key: 'southeast', title: 'Case A: Southeast Finland', road: 'Southeast Finland road graph', doc: 'docs/case-studies/finland.md', view: 'compare', guide: 'Comparison: run the hub experiment to compare a central depot with hubs under two allocation rules. Then open Optimization to let the optimizer propose hub sets.', flagship: true },
  { key: 'nepal', title: 'Case B: Nepal earthquake', road: 'Central Nepal road graph', doc: 'docs/case-studies/nepal.md', view: 'optimize', guide: 'Optimization: press Optimize, then Evaluate robustness to rank the shortlist under the same random landslides and bridge failures.', flagship: true },
  { key: 'mozambique', title: 'Case C: Mozambique cyclone', road: 'Beira corridor road graph', doc: 'docs/case-studies/mozambique.md', view: 'optimize', guide: 'Optimization: press Optimize, then Evaluate robustness. Sites with no road in the bundled data are reported as unreachable.', flagship: true },
  { key: 'nepal-intro', title: 'Nepal, introductory', road: 'Central Nepal road graph', doc: 'docs/case-studies/nepal.md', view: 'optimize', guide: 'Optimization: a small version that runs in a few seconds.', flagship: false },
  { key: 'mozambique-intro', title: 'Mozambique, introductory', road: 'Beira corridor road graph', doc: 'docs/case-studies/mozambique.md', view: 'optimize', guide: 'Optimization: a small version that runs in a few seconds.', flagship: false },
];
