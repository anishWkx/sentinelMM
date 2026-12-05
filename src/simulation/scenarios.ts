import { z } from 'zod';

export const ScenarioTypeSchema = z.enum([
  'NORMAL_LIQUIDITY',
  'MOMENTUM_PRESSURE',
  'SUDDEN_LIQUIDITY_WITHDRAWAL',
  'INFORMED_FLOW',
  'LARGE_DIRECTIONAL_PRESSURE',
  'EXTREME_VOLATILITY',
  'SPOOFING_PRESSURE',
  'FEED_INTERRUPTION',
  'OUT_OF_ORDER_DUPLICATE_EVENTS',
]);

export type ScenarioType = z.infer<typeof ScenarioTypeSchema>;

export const StrategyKindSchema = z.enum([
  'baseline-fixed-spread',
  'baseline-vol-adaptive',
  'baseline-inventory-aware',
  'sentinel-mm-v1',
]);

export type StrategyKind = z.infer<typeof StrategyKindSchema>;

export const SimulationConfigSchema = z
  .object({
    scenario: ScenarioTypeSchema.default('NORMAL_LIQUIDITY'),
    strategy: StrategyKindSchema.default('sentinel-mm-v1'),
    seed: z.union([z.number().int(), z.string().min(1).max(64)]).default(2026),
    steps: z.number().int().min(20).max(20_000).default(400),
    stepIntervalMs: z.number().int().min(10).max(5000).default(250),
    initialMidTicks: z.number().int().min(100).max(1_000_000).default(10_000),
    volatilityScale: z.number().finite().min(0.1).max(10).default(1.0),
    liquidityScale: z.number().finite().min(0.1).max(5).default(1.0),
    adversaryIntensity: z.number().finite().min(0).max(5).default(1.0),
    directionalDriftTicks: z.number().finite().min(-5).max(5).default(0),
    softMaxInventoryLots: z.number().int().min(1).max(10_000).default(25),
    recordReplay: z.boolean().default(true),
  })
  .strict();

export type SimulationConfig = z.infer<typeof SimulationConfigSchema>;

export function createScenarioPreset(
  scenario: ScenarioType,
  overrides: Partial<SimulationConfig> = {},
): SimulationConfig {
  const base: Partial<SimulationConfig> = { scenario };
  switch (scenario) {
    case 'NORMAL_LIQUIDITY':
      base.volatilityScale = 1.0;
      base.liquidityScale = 1.2;
      base.adversaryIntensity = 0.8;
      break;
    case 'MOMENTUM_PRESSURE':
      base.volatilityScale = 1.4;
      base.adversaryIntensity = 1.5;
      base.directionalDriftTicks = 0.12;
      break;
    case 'SUDDEN_LIQUIDITY_WITHDRAWAL':
      base.volatilityScale = 1.6;
      base.liquidityScale = 0.35;
      base.adversaryIntensity = 1.3;
      break;
    case 'INFORMED_FLOW':
      base.volatilityScale = 1.3;
      base.adversaryIntensity = 1.8;
      break;
    case 'LARGE_DIRECTIONAL_PRESSURE':
      base.volatilityScale = 1.5;
      base.adversaryIntensity = 2.0;
      base.directionalDriftTicks = -0.18;
      break;
    case 'EXTREME_VOLATILITY':
      base.volatilityScale = 3.2;
      base.liquidityScale = 0.6;
      base.adversaryIntensity = 2.2;
      break;
    case 'SPOOFING_PRESSURE':
      base.volatilityScale = 1.3;
      base.adversaryIntensity = 1.7;
      break;
    case 'FEED_INTERRUPTION':
      base.volatilityScale = 1.1;
      base.adversaryIntensity = 1.0;
      break;
    case 'OUT_OF_ORDER_DUPLICATE_EVENTS':
      base.volatilityScale = 1.1;
      base.adversaryIntensity = 1.1;
      break;
  }
  return SimulationConfigSchema.parse({ ...base, ...overrides });
}
