import { evaluateScenario, emptySnapshot, type Evaluation } from '../domain/comparison';
import { DEFAULT_HORIZON_HOURS } from '../domain/measures';
import type { AllocationPolicy, Scenario } from '../domain/model';
import type { NetworkCall } from '../infrastructure/road-network';
import { builtInLegs, roadChanges } from './network';

/**
 * One configuration of a guided experiment: a scenario, optionally with another source allocation policy.
 * All arms of one experiment share demand, vehicle counts and road conditions; only the network configuration
 * and the policy differ.
 */
export interface Arm { id: string; label: string; scenario: Scenario; policy?: AllocationPolicy }
export interface ArmResult { arm: Arm; evaluation: Evaluation }

/** Plans every arm on the built-in road network with the same closures and conditions. Never reuses stored results. */
export async function runExperiment(call: NetworkCall, arms: readonly Arm[], horizonHours: number = DEFAULT_HORIZON_HOURS, shared: Pick<Scenario, 'closures' | 'conditions'> = {}): Promise<ArmResult[]> {
  const out: ArmResult[] = [];
  for (const arm of arms) {
    const scenario: Scenario = {
      ...arm.scenario, settings: { ...arm.scenario.settings, routingMode: 'road', ...(arm.policy ? { allocationPolicy: arm.policy } : {}) },
      ...(shared.closures ? { closures: shared.closures } : {}), ...(shared.conditions ? { conditions: shared.conditions } : {}),
    };
    const network = await builtInLegs(call, scenario, roadChanges(scenario));
    out.push({ arm, evaluation: evaluateScenario(scenario, emptySnapshot(), network, horizonHours) });
  }
  return out;
}
