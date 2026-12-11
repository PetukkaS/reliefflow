import flood from '../../public/examples/flood-relief.json';
import southeast from '../../public/examples/southeast-finland.json';

/** Bundled fictional scenarios. The first one is loaded on a first visit. */
export const EXAMPLES = [
  { key: 'flood', name: 'Small flood exercise', description: 'Quick to read: a few sites around Lahti, a small fleet, 20 min loading and 15 min unloading.', data: flood },
  { key: 'southeast', name: 'Southeast Finland regional exercise', description: 'Larger regional network from Lahti to Porvoo, Mikkeli and Imatra: 20 sites including distribution points, temporary clinics and reception shelters, mixed fleet, 30 min loading and 20 min unloading, clinics first, planned on the road network.', data: southeast },
] as const;
export type ExampleKey = (typeof EXAMPLES)[number]['key'];
