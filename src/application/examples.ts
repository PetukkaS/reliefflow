import flood from '../../public/examples/flood-relief.json';
import southeast from '../../public/examples/southeast-finland.json';
import southeastHubs from '../../public/examples/southeast-finland-hubs.json';

/** Bundled fictional scenarios. The first one is loaded on a first visit. */
export const EXAMPLES = [
  { key: 'flood', name: 'Small flood exercise', description: 'Quick to read: a few sites around Lahti, a small fleet, 20 min loading and 15 min unloading.', data: flood },
  { key: 'southeast', name: 'Southeast Finland regional exercise', description: 'Larger regional network from Lahti to Porvoo, Mikkeli and Imatra: 20 sites including distribution points, temporary clinics and reception shelters, mixed fleet, 30 min loading and 20 min unloading, clinics first, planned on the road network.', data: southeast },
  { key: 'southeast-hubs', name: 'Southeast Finland with hubs', description: 'The regional exercise with pre-stocked hubs at Kouvola and Lappeenranta (light trucks and vans based there, 40 % of every item in stock at each hub) and the same total fleet as the regional exercise without hubs. Try the case study bridges to see whether hubs help.', data: southeastHubs },
] as const;
export type ExampleKey = (typeof EXAMPLES)[number]['key'];
