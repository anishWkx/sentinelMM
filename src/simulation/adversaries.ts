import { asPriceTicks, asQtyLots } from '../core/precision';
import type { SeededRandom } from '../core/random';
import type { InstrumentSpec, OrderType, PriceTicks, QtyLots, Side, TimeInForce } from '../core/types';
import type { ScenarioType } from './scenarios';

export interface AdversaryOrderAction {
  readonly kind: 'SUBMIT' | 'CANCEL';
  readonly actorName: string;
  readonly orderId?: string;
  readonly side?: Side;
  readonly orderType?: OrderType;
  readonly timeInForce?: TimeInForce;
  readonly priceTicks?: PriceTicks;
  readonly qtyLots?: QtyLots;
}

export interface AdversaryStepContext {
  readonly step: number;
  readonly totalSteps: number;
  readonly scenario: ScenarioType;
  readonly instrument: InstrumentSpec;
  readonly fundamentalTicks: number;
  readonly futureJumpTicks: number;
  readonly currentMidTicks: number | null;
  readonly recentVolatilityTicks: number;
  readonly liquidityScale: number;
  readonly adversaryIntensity: number;
  readonly restingExternalOrders: readonly { orderId: string; side: Side; priceTicks: PriceTicks; actorName: string }[];
}

/**
 * Deterministic adversarial & background participant suite:
 * - RandomLiquidityProvider (multi-level background depth)
 * - MomentumTrader
 * - MeanReversionTrader
 * - LargeVolumeTrader
 * - InformedDirectionalTrader (trades ahead of latent fundamental jumps)
 * - VolatilityReactiveTrader
 * - SpoofingPressureParticipant (controlled cancel-heavy OBI stress test only)
 */
export class AdversarialEnsemble {
  private readonly rng: SeededRandom;
  private readonly spoofOrderIds: string[] = [];

  public constructor(rng: SeededRandom) {
    this.rng = rng;
  }

  public generateStepActions(ctx: AdversaryStepContext): AdversaryOrderAction[] {
    const actions: AdversaryOrderAction[] = [];
    const { instrument } = ctx;
    const baseTicks = Math.max(10, Math.round(ctx.fundamentalTicks));

    // Cancel stale spoof orders from previous step immediately (controlled stress test)
    while (this.spoofOrderIds.length > 0) {
      const id = this.spoofOrderIds.shift()!;
      actions.push({
        kind: 'CANCEL',
        actorName: 'SpoofingPressureParticipant',
        orderId: id,
      });
    }

    // Cancel external resting orders that drifted too far from fundamental
    for (const resting of ctx.restingExternalOrders) {
      if (Math.abs(resting.priceTicks - baseTicks) > 12 || this.rng.nextBoolean(0.18)) {
        actions.push({
          kind: 'CANCEL',
          actorName: resting.actorName,
          orderId: resting.orderId,
        });
      }
    }

    // Determine liquidity withdrawal window if scenario is SUDDEN_LIQUIDITY_WITHDRAWAL
    const inWithdrawalWindow =
      ctx.scenario === 'SUDDEN_LIQUIDITY_WITHDRAWAL' &&
      ctx.step >= Math.floor(ctx.totalSteps * 0.35) &&
      ctx.step <= Math.floor(ctx.totalSteps * 0.55);

    const depthScale = inWithdrawalWindow ? 0.15 : ctx.liquidityScale;
    const volSpreadPad =
      ctx.recentVolatilityTicks > 2.2 ? Math.round(ctx.recentVolatilityTicks) : 0;

    // 1. Random Liquidity Provider & Volatility-Reactive Provider
    if (!inWithdrawalWindow || this.rng.nextBoolean(0.35)) {
      const levels = inWithdrawalWindow ? 1 : 3;
      for (let lvl = 1; lvl <= levels; lvl += 1) {
        const offset = lvl * 2 + volSpreadPad;
        const qty = Math.max(1, Math.round(this.rng.nextInt(3, 10) * depthScale));
        const bidPx = Math.max(1, baseTicks - offset);
        const askPx = Math.min(instrument.maxPriceTicks, baseTicks + offset);

        actions.push({
          kind: 'SUBMIT',
          actorName: volSpreadPad > 0 ? 'VolatilityReactiveTrader' : 'RandomLiquidityProvider',
          side: 'BID',
          orderType: 'LIMIT',
          timeInForce: 'GTC',
          priceTicks: asPriceTicks(bidPx, instrument),
          qtyLots: asQtyLots(Math.min(instrument.maxQtyLots, qty), instrument),
        });
        actions.push({
          kind: 'SUBMIT',
          actorName: volSpreadPad > 0 ? 'VolatilityReactiveTrader' : 'RandomLiquidityProvider',
          side: 'ASK',
          orderType: 'LIMIT',
          timeInForce: 'GTC',
          priceTicks: asPriceTicks(askPx, instrument),
          qtyLots: asQtyLots(Math.min(instrument.maxQtyLots, qty), instrument),
        });
      }
    }

    // 2. Informed Directional Trader (exploits upcoming fundamental jump before public mid reacts)
    const informedThreshold = ctx.scenario === 'INFORMED_FLOW' ? 1.0 : 2.5;
    if (Math.abs(ctx.futureJumpTicks) >= informedThreshold && this.rng.nextBoolean(0.75)) {
      const side: Side = ctx.futureJumpTicks > 0 ? 'BID' : 'ASK';
      const aggPx =
        side === 'BID'
          ? Math.min(instrument.maxPriceTicks, baseTicks + 15)
          : Math.max(1, baseTicks - 15);
      actions.push({
        kind: 'SUBMIT',
        actorName: 'InformedDirectionalTrader',
        side,
        orderType: 'MARKETABLE_LIMIT',
        timeInForce: 'IOC',
        priceTicks: asPriceTicks(aggPx, instrument),
        qtyLots: asQtyLots(Math.max(2, Math.round(6 * ctx.adversaryIntensity)), instrument),
      });
    }

    // 3. Momentum Trader
    if (
      ctx.currentMidTicks !== null &&
      this.rng.nextBoolean(Math.min(0.8, 0.25 * ctx.adversaryIntensity))
    ) {
      const momentumDir = baseTicks - ctx.currentMidTicks;
      if (Math.abs(momentumDir) >= 1) {
        const side: Side = momentumDir > 0 ? 'BID' : 'ASK';
        const aggPx =
          side === 'BID'
            ? Math.min(instrument.maxPriceTicks, baseTicks + 10)
            : Math.max(1, baseTicks - 10);
        actions.push({
          kind: 'SUBMIT',
          actorName: 'MomentumTrader',
          side,
          orderType: 'MARKETABLE_LIMIT',
          timeInForce: 'IOC',
          priceTicks: asPriceTicks(aggPx, instrument),
          qtyLots: asQtyLots(this.rng.nextInt(1, 5), instrument),
        });
      }
    }

    // 4. Mean-Reversion Trader
    if (ctx.currentMidTicks !== null && Math.abs(ctx.currentMidTicks - baseTicks) >= 3 && this.rng.nextBoolean(0.45)) {
      const side: Side = ctx.currentMidTicks > baseTicks ? 'ASK' : 'BID';
      const px = side === 'BID' ? Math.max(1, baseTicks - 1) : Math.min(instrument.maxPriceTicks, baseTicks + 1);
      actions.push({
        kind: 'SUBMIT',
        actorName: 'MeanReversionTrader',
        side,
        orderType: 'LIMIT',
        timeInForce: 'IOC',
        priceTicks: asPriceTicks(px, instrument),
        qtyLots: asQtyLots(this.rng.nextInt(2, 6), instrument),
      });
    }

    // 5. Large-Volume Participant
    const largeProb =
      ctx.scenario === 'LARGE_DIRECTIONAL_PRESSURE' ? 0.35 : 0.08 * ctx.adversaryIntensity;
    if (this.rng.nextBoolean(Math.min(0.85, largeProb))) {
      const side: Side =
        ctx.scenario === 'LARGE_DIRECTIONAL_PRESSURE'
          ? 'ASK'
          : this.rng.nextBoolean(0.5)
            ? 'BID'
            : 'ASK';
      const aggPx =
        side === 'BID'
          ? Math.min(instrument.maxPriceTicks, baseTicks + 20)
          : Math.max(1, baseTicks - 20);
      actions.push({
        kind: 'SUBMIT',
        actorName: 'LargeVolumeTrader',
        side,
        orderType: 'MARKETABLE_LIMIT',
        timeInForce: 'IOC',
        priceTicks: asPriceTicks(aggPx, instrument),
        qtyLots: asQtyLots(this.rng.nextInt(8, 16), instrument),
      });
    }

    // 6. Spoofing-like Book Pressure Simulator (stress test only; cancelled next step)
    if (ctx.scenario === 'SPOOFING_PRESSURE' && this.rng.nextBoolean(0.5)) {
      const spoofSide: Side = this.rng.nextBoolean(0.5) ? 'BID' : 'ASK';
      const spoofPx =
        spoofSide === 'BID'
          ? Math.max(1, baseTicks - 2)
          : Math.min(instrument.maxPriceTicks, baseTicks + 2);
      const spoofId = `spoof-${ctx.step}-${this.rng.nextInt(1000, 9999)}`;
      this.spoofOrderIds.push(spoofId);
      actions.push({
        kind: 'SUBMIT',
        actorName: 'SpoofingPressureParticipant',
        orderId: spoofId,
        side: spoofSide,
        orderType: 'LIMIT',
        timeInForce: 'GTC',
        priceTicks: asPriceTicks(spoofPx, instrument),
        qtyLots: asQtyLots(40, instrument),
      });
    }

    return actions;
  }
}
