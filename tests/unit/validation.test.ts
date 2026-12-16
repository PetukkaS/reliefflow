import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/domain/model';
import { parseScenarioText, planningReadiness, validateScenario } from '../../src/domain/validation';
import { scenario } from '../fixtures/helpers';

const example = readFileSync(new URL('../../public/examples/intro-preparedness.json', import.meta.url), 'utf8');

describe('scenario validation', () => {
  it('accepts the bundled example and round-trips export/import', () => {
    const r = parseScenarioText(example);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const again = parseScenarioText(JSON.stringify(r.scenario, null, 2));
      expect(again).toEqual(r);
    }
  });
  it('rejects bad JSON, wrong version, oversized input', () => {
    expect(parseScenarioText('{nope')).toEqual({ ok: false, errors: ['Not valid JSON'] });
    expect(parseScenarioText('{"schemaVersion":2}')).toMatchObject({ ok: false });
    expect(parseScenarioText(' '.repeat(LIMITS.fileBytes + 1))).toMatchObject({ ok: false, errors: ['File is larger than 2 MiB'] });
  });
  it('rejects schema violations (negative mass, fractional slots, unknown fields)', () => {
    const s = JSON.parse(example);
    s.catalogue[0].massKg = -1;
    expect(validateScenario(s).ok).toBe(false);
    const t = JSON.parse(example); t.catalogue[0].palletSlots = 1.5;
    expect(validateScenario(t).ok).toBe(false);
    const u = JSON.parse(example); u.extra = 1;
    expect(validateScenario(u).ok).toBe(false);
  });
  it('rejects semantic problems: duplicate ids, unknown item, duplicate demand line, excess demand', () => {
    const dupe = scenario({ catalogue: [{ id: 'a', name: 'a', unit: 'u', massKg: 1, volumeM3: 1, palletSlots: 0, priority: 2 }, { id: 'a', name: 'b', unit: 'u', massKg: 1, volumeM3: 1, palletSlots: 0, priority: 2 }] });
    expect(validateScenario(dupe).ok).toBe(false);
    const unknown = scenario(); unknown.sites[0]?.demand.push({ itemId: 'zzz', quantity: 1 });
    expect(validateScenario(unknown)).toMatchObject({ ok: false });
    const twice = scenario(); twice.sites[0]?.demand.push({ itemId: 'a', quantity: 1 });
    expect(validateScenario(twice)).toMatchObject({ ok: false });
    const big = scenario({ sites: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `s${n}`, name: 'x', location: { lat: 0, lon: 0 }, demand: [{ itemId: 'a', quantity: 6000 }], priority: 2 })) });
    expect(validateScenario(big)).toMatchObject({ ok: false });
  });
  it('zero active vehicles is valid; missing depot is a draft, not an import error', () => {
    expect(validateScenario(scenario({ fleet: [{ ...scenario().fleet[0]!, count: 0 }] })).ok).toBe(true);
    const draft = scenario({ depot: null });
    expect(validateScenario(draft).ok).toBe(true);
    expect(planningReadiness(draft)[0]).toMatch(/depot/i);
  });
  it('treats null volume/slots as valid unmodelled capacities', () => {
    const s = scenario(); s.fleet[0]!.cargoVolumeM3 = null; s.fleet[0]!.palletSlots = null;
    expect(validateScenario(s).ok).toBe(true);
  });
  it('does not execute or interpret markup in names (data only)', () => {
    const s = scenario({ name: '<img src=x onerror=alert(1)>' });
    const r = validateScenario(JSON.parse(JSON.stringify(s)));
    expect(r.ok && r.scenario.name).toBe('<img src=x onerror=alert(1)>');
  });
});
