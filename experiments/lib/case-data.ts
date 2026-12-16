/**
 * Source data of the two international case studies. Place positions are approximate (to about a kilometre) and the
 * populations are rounded orders of magnitude chosen for the exercise. Everything about the damage, the demand, the
 * fleet and the costs is fictional. No real incident data is used.
 */
export type Kind = 'distribution' | 'shelter' | 'clinic';
export interface Place { id: string; name: string; lat: number; lon: number; kind: Kind; pop: number }
export interface Item { id: string; name: string; unit: string; massKg: number; volumeM3: number; palletSlots: number; priority: 1 | 2 | 3 }
export interface Vehicle { id: string; name: string; count: number; payloadKg: number; cargoVolumeM3: number; palletSlots: number; averageSpeedKmh: number; maxSpeedKmh: number }
export interface Candidate { id: string; name: string; lat: number; lon: number; cost: number; massKg: number }
export interface Spot { id: string; name: string; lat: number; lon: number }

export interface CaseData {
  key: string; scenarioId: string; title: string; roadNetwork: 'central-nepal' | 'beira-corridor';
  depot: { id: string; name: string; lat: number; lon: number };
  items: Item[]; /** units per 1000 people, by kind and item */ rates: Record<Kind, Record<string, number>>;
  places: Place[]; fleet: Vehicle[]; vehicleCosts: Record<string, [number, number, number]>;
  candidates: Candidate[]; closures: Spot[]; damaged: (Spot & { factor: number })[];
  critical: (Spot & { probability: number })[]; zones: { id: string; name: string; lat: number; lon: number; radiusKm: number; probability: number; effect: 'close' | 'slow'; share: number; factor: number }[];
  links: { sectionKm: number; probability: number; bridgeProbability: number };
  regionalSpeed: { probability: number; factorMin: number; factorMax: number };
  note: string; description: string;
  /** Number of sites, hubs and vehicles of the small introductory variant. */
  intro: { sites: number; candidates: number; vehicleScale: number };
  loadMinutes: number; unloadMinutes: number;
  /** Multiplies the per-1000-people rates; tuned so that the 24 h horizon is not trivially met. */
  demandScale: number;
}

const p = (id: string, name: string, lat: number, lon: number, kind: Kind, pop: number): Place => ({ id, name, lat, lon, kind, pop });

const NEPAL_ITEMS: Item[] = [
  { id: 'water', name: 'Drinking water', unit: 'pallet', massKg: 750, volumeM3: 1.2, palletSlots: 1, priority: 1 },
  { id: 'medical', name: 'Medical kits', unit: 'box', massKg: 120, volumeM3: 0.5, palletSlots: 0, priority: 1 },
  { id: 'food', name: 'Food rations', unit: 'pallet', massKg: 500, volumeM3: 1.5, palletSlots: 1, priority: 2 },
  { id: 'shelter-kit', name: 'Tarpaulin shelter kits', unit: 'bundle', massKg: 60, volumeM3: 0.4, palletSlots: 0, priority: 2 },
  { id: 'blankets', name: 'Blankets', unit: 'bale', massKg: 90, volumeM3: 0.8, palletSlots: 0, priority: 2 },
  { id: 'hygiene', name: 'Hygiene kits', unit: 'pallet', massKg: 400, volumeM3: 1.4, palletSlots: 1, priority: 3 },
  { id: 'cooking', name: 'Cooking sets and fuel', unit: 'carton', massKg: 40, volumeM3: 0.25, palletSlots: 0, priority: 3 },
  { id: 'sanitation', name: 'Sanitation supplies', unit: 'carton', massKg: 50, volumeM3: 0.3, palletSlots: 0, priority: 3 },
];

export const NEPAL: CaseData = {
  key: 'nepal', scenarioId: 'nepal-earthquake', title: 'Nepal | Himalayan earthquake (fictional)', roadNetwork: 'central-nepal',
  depot: { id: 'depot-kathmandu', name: 'Kathmandu | Central relief warehouse (fictional)', lat: 27.699, lon: 85.359 },
  items: NEPAL_ITEMS,
  rates: {
    distribution: { water: 1.6, food: 1.2, 'shelter-kit': 1.0, blankets: 0.9, hygiene: 0.5, cooking: 1.4, sanitation: 0.6 },
    shelter: { water: 2.2, food: 1.6, 'shelter-kit': 1.6, blankets: 1.4, hygiene: 0.7, cooking: 1.2, sanitation: 1.0, medical: 0.3 },
    clinic: { water: 1.2, medical: 2.5, hygiene: 0.9, sanitation: 0.8, blankets: 0.6 },
  },
  places: [
    p('ktm-centre', 'Kathmandu centre', 27.7172, 85.324, 'distribution', 9000), p('ktm-chabahil', 'Chabahil', 27.72, 85.35, 'shelter', 6000),
    p('ktm-balaju', 'Balaju', 27.735, 85.305, 'shelter', 5000), p('ktm-kirtipur', 'Kirtipur', 27.6667, 85.2778, 'shelter', 4500),
    p('ktm-thankot', 'Thankot', 27.6906, 85.215, 'distribution', 3000), p('ktm-tokha', 'Tokha', 27.7653, 85.3306, 'shelter', 4000),
    p('ktm-budhanilkantha', 'Budhanilkantha', 27.7783, 85.3636, 'distribution', 3500), p('ktm-gokarneshwor', 'Gokarneshwor', 27.7456, 85.3881, 'shelter', 4000),
    p('ktm-clinic-teaching', 'Kathmandu temporary clinic', 27.7395, 85.3306, 'clinic', 6000),
    p('lal-patan', 'Patan', 27.6766, 85.3142, 'distribution', 7000), p('lal-chapagaun', 'Chapagaun', 27.62, 85.32, 'shelter', 2500),
    p('lal-godawari', 'Godawari', 27.5951, 85.3797, 'shelter', 2000), p('lal-dakshinkali', 'Dakshinkali', 27.6041, 85.2693, 'distribution', 2000),
    p('lal-clinic-patan', 'Patan temporary clinic', 27.67, 85.32, 'clinic', 5000),
    p('bkt-bhaktapur', 'Bhaktapur', 27.671, 85.4298, 'distribution', 6000), p('bkt-thimi', 'Thimi', 27.6806, 85.3856, 'shelter', 3500),
    p('bkt-changunarayan', 'Changunarayan', 27.7167, 85.4278, 'shelter', 2500), p('bkt-sankhu', 'Sankhu', 27.7333, 85.4667, 'distribution', 2500),
    p('bkt-clinic', 'Bhaktapur temporary clinic', 27.675, 85.425, 'clinic', 4000),
    p('kav-banepa', 'Banepa', 27.6297, 85.5214, 'distribution', 4000), p('kav-panauti', 'Panauti', 27.5833, 85.5167, 'shelter', 2500),
    p('kav-dhulikhel', 'Dhulikhel', 27.625, 85.555, 'distribution', 3000), p('kav-nagarkot', 'Nagarkot', 27.7156, 85.52, 'shelter', 1500),
    p('kav-dolalghat', 'Dolalghat', 27.6417, 85.7167, 'shelter', 2000), p('kav-clinic-banepa', 'Banepa temporary clinic', 27.632, 85.52, 'clinic', 3000),
    p('sin-melamchi', 'Melamchi', 27.8333, 85.5667, 'distribution', 3500), p('sin-chautara', 'Chautara', 27.78, 85.71, 'distribution', 3000),
    p('sin-lamosangu', 'Lamosangu', 27.7667, 85.9, 'shelter', 2000), p('sin-clinic-chautara', 'Chautara temporary clinic', 27.782, 85.708, 'clinic', 2500),
    p('dol-charikot', 'Charikot', 27.6667, 86.0, 'distribution', 2500),
    p('nuw-bidur', 'Bidur', 27.9167, 85.1667, 'distribution', 3500), p('nuw-kakani', 'Kakani', 27.8, 85.25, 'shelter', 2000),
    p('nuw-naubise', 'Naubise', 27.7167, 85.15, 'shelter', 2000), p('nuw-clinic-bidur', 'Bidur temporary clinic', 27.915, 85.168, 'clinic', 2500),
    p('dha-dhading', 'Dhading Besi', 27.8667, 84.9167, 'distribution', 3000), p('dha-malekhu', 'Malekhu', 27.8, 84.9, 'shelter', 1800),
    p('dha-gajuri', 'Gajuri', 27.8167, 84.9667, 'shelter', 1500),
    p('ras-dhunche', 'Dhunche (Rasuwa)', 28.11, 85.29, 'distribution', 1500),
  ],
  fleet: [
    { id: 'truck-10t', name: 'Truck 10 t', count: 4, payloadKg: 10000, cargoVolumeM3: 40, palletSlots: 14, averageSpeedKmh: 40, maxSpeedKmh: 50 },
    { id: 'truck-5t', name: 'Truck 5 t', count: 8, payloadKg: 5000, cargoVolumeM3: 24, palletSlots: 8, averageSpeedKmh: 40, maxSpeedKmh: 55 },
    { id: 'pickup-4x4', name: '4x4 pick-up', count: 12, payloadKg: 1200, cargoVolumeM3: 5, palletSlots: 1, averageSpeedKmh: 38, maxSpeedKmh: 60 },
    { id: 'van', name: 'Cargo van', count: 8, payloadKg: 1000, cargoVolumeM3: 8, palletSlots: 2, averageSpeedKmh: 45, maxSpeedKmh: 70 },
  ],
  vehicleCosts: { 'truck-10t': [30, 1.5, 40], 'truck-5t': [20, 1.0, 30], 'pickup-4x4': [10, 0.7, 20], van: [8, 0.6, 20] },
  candidates: [
    { id: 'cand-bhaktapur', name: 'Bhaktapur | Candidate hub', lat: 27.671, lon: 85.43, cost: 30, massKg: 50000 },
    { id: 'cand-banepa', name: 'Banepa | Candidate hub', lat: 27.6297, lon: 85.5214, cost: 35, massKg: 50000 },
    { id: 'cand-melamchi', name: 'Melamchi | Candidate hub', lat: 27.8333, lon: 85.5667, cost: 35, massKg: 40000 },
    { id: 'cand-chautara', name: 'Chautara | Candidate hub', lat: 27.78, lon: 85.71, cost: 40, massKg: 40000 },
    { id: 'cand-bidur', name: 'Bidur | Candidate hub', lat: 27.9167, lon: 85.1667, cost: 40, massKg: 40000 },
    { id: 'cand-dhading', name: 'Dhading Besi | Candidate hub', lat: 27.8667, lon: 84.9167, cost: 40, massKg: 30000 },
    { id: 'cand-kakani', name: 'Kakani | Candidate hub', lat: 27.8, lon: 85.25, cost: 30, massKg: 30000 },
    { id: 'cand-naubise', name: 'Naubise | Candidate hub', lat: 27.7167, lon: 85.15, cost: 30, massKg: 30000 },
  ],
  closures: [
    { id: 'slide-trishuli', name: 'Landslide on the Trishuli road (fictional)', lat: 27.89, lon: 85.12 },
    { id: 'bridge-sunkoshi', name: 'Collapsed bridge on the Arniko road (fictional)', lat: 27.7667, lon: 85.89 },
  ],
  damaged: [
    { id: 'dmg-prithvi', name: 'Cracked road surface, Prithvi highway (fictional)', lat: 27.7167, lon: 85.15, factor: 0.4 },
    { id: 'dmg-banepa', name: 'Damaged section near Banepa (fictional)', lat: 27.63, lon: 85.52, factor: 0.5 },
  ],
  critical: [
    { id: 'crit-arniko', name: 'Arniko highway bridge (fictional)', lat: 27.7, lon: 85.8, probability: 0.15 },
    { id: 'crit-trishuli', name: 'Trishuli road near Bidur (fictional)', lat: 27.9, lon: 85.15, probability: 0.2 },
  ],
  zones: [
    { id: 'zone-sindhupalchok', name: 'Aftershock landslide zone, Sindhupalchok (fictional)', lat: 27.8, lon: 85.7, radiusKm: 18, probability: 0.3, effect: 'close', share: 0.15, factor: 0.5 },
    { id: 'zone-nuwakot', name: 'Aftershock landslide zone, Nuwakot (fictional)', lat: 27.9, lon: 85.15, radiusKm: 15, probability: 0.3, effect: 'slow', share: 0.4, factor: 0.4 },
  ],
  links: { sectionKm: 10, probability: 0.02, bridgeProbability: 0.06 },
  regionalSpeed: { probability: 0.25, factorMin: 0.6, factorMax: 0.9 },
  note: 'Fictional earthquake exercise. Places are real towns at approximate positions; damage, demand, fleet, costs and storage limits are invented for the exercise.',
  description: 'Fictional Himalayan earthquake exercise around Kathmandu: 40 towns and temporary clinics in the valley and the northern hills, 32 vehicles, 8 cargo categories, 8 candidate hubs, landslide and bridge damage. All damage and demand are invented; roads are OpenStreetMap-derived (class speeds only).',
  intro: { sites: 12, candidates: 4, vehicleScale: 0.4 },
  loadMinutes: 40, unloadMinutes: 30, demandScale: 2,
};

const MOZ_ITEMS: Item[] = [
  { id: 'cholera-kit', name: 'Cholera treatment kits', unit: 'box', massKg: 150, volumeM3: 0.6, palletSlots: 0, priority: 1 },
  { id: 'water', name: 'Drinking water', unit: 'pallet', massKg: 750, volumeM3: 1.2, palletSlots: 1, priority: 1 },
  { id: 'medical', name: 'Medical kits', unit: 'box', massKg: 120, volumeM3: 0.5, palletSlots: 0, priority: 1 },
  { id: 'food', name: 'Food rations', unit: 'pallet', massKg: 500, volumeM3: 1.5, palletSlots: 1, priority: 2 },
  { id: 'shelter-kit', name: 'Tarpaulin shelter kits', unit: 'bundle', massKg: 60, volumeM3: 0.4, palletSlots: 0, priority: 2 },
  { id: 'nets', name: 'Mosquito nets', unit: 'bale', massKg: 40, volumeM3: 0.5, palletSlots: 0, priority: 2 },
  { id: 'purification', name: 'Water purification supplies', unit: 'carton', massKg: 30, volumeM3: 0.2, palletSlots: 0, priority: 2 },
  { id: 'hygiene', name: 'Hygiene kits', unit: 'pallet', massKg: 400, volumeM3: 1.4, palletSlots: 1, priority: 3 },
  { id: 'sanitation', name: 'Sanitation supplies', unit: 'carton', massKg: 50, volumeM3: 0.3, palletSlots: 0, priority: 3 },
];

export const MOZAMBIQUE: CaseData = {
  key: 'mozambique', scenarioId: 'mozambique-cyclone', title: 'Mozambique | Beira cyclone and flooding (fictional)', roadNetwork: 'beira-corridor',
  depot: { id: 'depot-beira', name: 'Beira | Port relief warehouse (fictional)', lat: -19.83, lon: 34.86 },
  items: MOZ_ITEMS,
  rates: {
    distribution: { water: 1.8, food: 1.4, 'shelter-kit': 0.9, nets: 1.0, purification: 1.6, hygiene: 0.5, sanitation: 0.5 },
    shelter: { water: 2.4, food: 1.8, 'shelter-kit': 1.5, nets: 1.4, purification: 2.0, hygiene: 0.7, sanitation: 0.9, 'cholera-kit': 0.25 },
    clinic: { water: 1.2, medical: 2.5, 'cholera-kit': 1.5, purification: 1.0, nets: 0.8, sanitation: 0.8 },
  },
  places: [
    p('bei-centre', 'Beira centre', -19.8436, 34.8389, 'distribution', 12000), p('bei-munhava', 'Munhava', -19.815, 34.875, 'shelter', 9000),
    p('bei-manga', 'Manga', -19.84, 34.8, 'shelter', 8000), p('bei-macuti', 'Macuti', -19.83, 34.875, 'shelter', 6000),
    p('bei-chaimite', 'Chaimite', -19.85, 34.83, 'distribution', 6000), p('bei-clinic-central', 'Beira temporary clinic', -19.845, 34.84, 'clinic', 8000),
    p('bei-clinic-munhava', 'Munhava temporary clinic', -19.82, 34.87, 'clinic', 6000), p('bei-airport', 'Airport area', -19.7957, 34.9076, 'distribution', 3000),
    p('don-dondo', 'Dondo', -19.6167, 34.75, 'distribution', 6000), p('don-mafambisse', 'Mafambisse', -19.2833, 34.6, 'shelter', 3500),
    p('don-clinic', 'Dondo temporary clinic', -19.615, 34.745, 'clinic', 4000), p('don-tica', 'Tica', -19.2, 34.3, 'shelter', 2500),
    p('nha-nhamatanda', 'Nhamatanda', -19.2667, 34.2, 'distribution', 4500), p('nha-clinic', 'Nhamatanda temporary clinic', -19.265, 34.205, 'clinic', 3000),
    p('goro-gorongosa', 'Gorongosa', -18.6833, 34.0667, 'distribution', 3500), p('goro-clinic', 'Gorongosa temporary clinic', -18.68, 34.07, 'clinic', 2500),
    p('chi-chimoio', 'Chimoio', -19.1164, 33.4833, 'distribution', 8000), p('chi-clinic', 'Chimoio temporary clinic', -19.11, 33.49, 'clinic', 4000),
    p('mua-muanza', 'Muanza', -18.9, 34.8, 'shelter', 2500), p('mua-clinic', 'Muanza temporary clinic', -18.9, 34.805, 'clinic', 1800),
    p('ing-inhaminga', 'Inhaminga', -18.4167, 35.0, 'distribution', 2500),
    p('sof-estaquinha', 'Estaquinha', -19.87, 34.75, 'shelter', 3000), p('sof-mafarinha', 'Mafarinha', -19.76, 34.78, 'shelter', 2500),
    p('sof-nhangau', 'Nhangau', -19.83, 34.76, 'shelter', 3500), p('sof-mutua', 'Mutua', -19.72, 34.83, 'shelter', 2500),
    p('sof-lamego', 'Lamego', -19.76, 34.65, 'distribution', 2000), p('sof-mungari', 'Mungari', -19.4, 34.6, 'shelter', 2000),
    p('sof-inhamizua', 'Inhamizua', -19.8, 34.84, 'shelter', 6000), p('sof-matadouro', 'Matadouro', -19.86, 34.85, 'shelter', 4000),
    p('tec-tete-road', 'Settlement near Dondo (fictional site)', -19.55, 34.7, 'shelter', 2000), p('mun-munhava2', 'Chingussura', -19.86, 34.88, 'shelter', 4000),
    p('amar-amatongas', 'Amatongas', -19.2, 33.6, 'shelter', 2000), p('gon-gondola', 'Gondola', -19.1, 33.65, 'distribution', 3000),
    p('man-manica', 'Settlement near Mafambisse (fictional site)', -19.1, 34.45, 'shelter', 2000), p('sus-sussundenga', 'Settlement near Sussundenga (fictional site)', -19.4, 33.45, 'shelter', 2000),
    p('inc-inchope', 'Inchope', -19.1167, 33.9333, 'distribution', 3000), p('mac-macate', 'Macate', -19.1, 33.75, 'shelter', 2000),
    p('chi-chimoio-north', 'Chimoio north', -19.08, 33.47, 'shelter', 5000), p('chi-chimoio-south', 'Chimoio south', -19.16, 33.5, 'shelter', 4500),
    p('buz-buzi', 'Buzi', -19.8833, 34.4333, 'distribution', 4000), p('sav-savane', 'Savane', -19.9, 34.2, 'shelter', 2500),
  ],
  fleet: [
    { id: 'truck-10t', name: 'Truck 10 t', count: 6, payloadKg: 10000, cargoVolumeM3: 40, palletSlots: 14, averageSpeedKmh: 45, maxSpeedKmh: 60 },
    { id: 'truck-5t', name: 'Truck 5 t', count: 10, payloadKg: 5000, cargoVolumeM3: 24, palletSlots: 8, averageSpeedKmh: 45, maxSpeedKmh: 65 },
    { id: 'pickup-4x4', name: '4x4 pick-up', count: 14, payloadKg: 1200, cargoVolumeM3: 5, palletSlots: 1, averageSpeedKmh: 45, maxSpeedKmh: 70 },
    { id: 'van', name: 'Cargo van', count: 10, payloadKg: 1000, cargoVolumeM3: 8, palletSlots: 2, averageSpeedKmh: 50, maxSpeedKmh: 75 },
  ],
  vehicleCosts: { 'truck-10t': [30, 1.4, 38], 'truck-5t': [20, 0.95, 28], 'pickup-4x4': [10, 0.7, 18], van: [8, 0.55, 18] },
  candidates: [
    { id: 'cand-dondo', name: 'Dondo | Candidate hub', lat: -19.6167, lon: 34.75, cost: 30, massKg: 60000 },
    { id: 'cand-nhamatanda', name: 'Nhamatanda | Candidate hub', lat: -19.2667, lon: 34.2, cost: 35, massKg: 50000 },
    { id: 'cand-gorongosa', name: 'Gorongosa | Candidate hub', lat: -18.6833, lon: 34.0667, cost: 40, massKg: 40000 },
    { id: 'cand-chimoio', name: 'Chimoio | Candidate hub', lat: -19.1164, lon: 33.4833, cost: 45, massKg: 60000 },
    { id: 'cand-muanza', name: 'Muanza | Candidate hub', lat: -18.9, lon: 34.8, cost: 30, massKg: 30000 },
    { id: 'cand-mafambisse', name: 'Mafambisse | Candidate hub', lat: -19.2833, lon: 34.6, cost: 30, massKg: 40000 },
    { id: 'cand-estaquinha', name: 'Estaquinha | Candidate hub', lat: -19.87, lon: 34.75, cost: 25, massKg: 30000 },
    { id: 'cand-buzi', name: 'Buzi | Candidate hub', lat: -19.8833, lon: 34.4333, cost: 30, massKg: 30000 },
  ],
  closures: [
    { id: 'flood-pungwe', name: 'Flooded EN6 section near Mafambisse (fictional)', lat: -19.3, lon: 34.58 },
  ],
  damaged: [
    { id: 'dmg-dondo', name: 'Flood-damaged road at Dondo (fictional)', lat: -19.62, lon: 34.75, factor: 0.3 },
    { id: 'dmg-beira', name: 'Flooded streets in the north of Beira (fictional)', lat: -19.81, lon: 34.87, factor: 0.4 },
  ],
  critical: [
    { id: 'crit-pungwe', name: 'Pungwe river crossing (fictional)', lat: -19.3, lon: 34.57, probability: 0.2 },
    { id: 'crit-buzi', name: 'Buzi river crossing (fictional)', lat: -19.88, lon: 34.43, probability: 0.25 },
  ],
  zones: [
    { id: 'zone-pungwe', name: 'Pungwe floodplain flooding (fictional)', lat: -19.3, lon: 34.6, radiusKm: 30, probability: 0.4, effect: 'slow', share: 0.5, factor: 0.3 },
    { id: 'zone-buzi', name: 'Buzi floodplain flooding (fictional)', lat: -19.85, lon: 34.4, radiusKm: 25, probability: 0.35, effect: 'close', share: 0.2, factor: 0.5 },
  ],
  links: { sectionKm: 15, probability: 0.02, bridgeProbability: 0.06 },
  regionalSpeed: { probability: 0.3, factorMin: 0.5, factorMax: 0.85 },
  note: 'Fictional cyclone exercise. Places are real towns at approximate positions; flooding, demand, fleet, costs and storage limits are invented for the exercise.',
  description: 'Fictional cyclone and flooding exercise around Beira, Mozambique: 40 sites from Beira to Chimoio, 40 vehicles, 9 cargo categories, 8 candidate hubs, flooded floodplains and bridge risk. All damage and demand are invented; roads are OpenStreetMap-derived (class speeds only).',
  intro: { sites: 12, candidates: 4, vehicleScale: 0.4 },
  loadMinutes: 40, unloadMinutes: 30, demandScale: 1.5,
};
