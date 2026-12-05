# Quantitative Model & Microstructure Design

## 1. Financial Precision
- **Price Representation:** Integer `PriceTicks` (`tickSize = 0.01`, `maxPriceTicks = 10,000,000`).
- **Quantity Representation:** Integer `QtyLots` / `SignedLots` (`lotSize = 1`, `maxQtyLots = 100,000`).
- **Ledger Units:** `1 tick-lot = 10,000 LedgerUnits`. Every basis-point maker rebate (`-1 bps`) and taker fee (`+2 bps`) evaluates to an exact integer (`priceTicks * qtyLots * feeBps`), eliminating floating-point drift.
- **FIFO Lot Reconciliation:** Closed trades match oldest open lots first, guaranteeing:
  $$\text{cash} + \text{inventory} \times \text{markPrice} \times 10\,000 \equiv \text{realizedPnl} + \text{unrealizedPnl} - \text{totalFees}$$

## 2. Market Intelligence & Fair Value (Zero Lookahead)
All estimators at step $t$ read strictly observations at $\le t$:
- **Order-Book Imbalance (OBI):** $\text{OBI} = \frac{V_{\text{bid}} - V_{\text{ask}}}{V_{\text{bid}} + V_{\text{ask}}} \in [-1, 1]$, returning `0` when $V_{\text{bid}} + V_{\text{ask}} = 0$.
- **Microprice:** $P_{\text{micro}} = \frac{P_{\text{bid}} V_{\text{ask}}^{\text{top}} + P_{\text{ask}} V_{\text{bid}}^{\text{top}}}{V_{\text{bid}}^{\text{top}} + V_{\text{ask}}^{\text{top}}}$ (falls back to mid-price when top volume sums to 0).
- **Volume-Weighted Order Flow (`OrderFlowTracker`):** Uses prior volume confidence damping (`minConfidenceVolumeLots = 12` lots) so $\text{flow}_{\text{norm}} = \frac{\text{signedVolume}}{\text{totalVolume} + 12}$. Prevents single isolated small fills from saturating directional toxicity to $\pm 1.0$, while preserving full directional sensitivity during sustained sweeps.
- **Fair Value:** $P_{\text{fair}} = \text{clamp}(P_{\text{micro}} + w_{\text{obi}} \cdot \text{OBI} \cdot \frac{S}{2} + w_{\text{flow}} \cdot \text{flow}_{\text{norm}} \cdot \frac{S}{2}, [P_{\text{bid}} - S, P_{\text{ask}} + S])$. Returns `null` whenever book health is `EMPTY`, `ONE_SIDED`, `LOCKED`, `CROSSED`, `STALE`, or `INVALID`.
- **Volatility (`VolatilityEstimator`):** Fast ($\alpha = 0.20$) and slow ($\alpha = 0.03$) EWMA of mid-price tick changes $\Delta m_t^2$, requiring 10 warm-up steps with a conservative `0.5` tick volatility floor.
- **Regimes (`classifyMarketRegime`):** `ABNORMAL`, `LOW_LIQUIDITY`, `HIGH_VOLATILITY`, `TRENDING`, or `NORMAL`.

## 3. Avellaneda–Stoikov Skew & Bounded Non-Overlapping Spread Control
Reservation price in ticks:
$$r = P_{\text{fair}} - q \cdot \gamma \cdot \sigma^2 \cdot \tau$$
- $\gamma = 0.004\,\text{lots}^{-1}\cdot\text{ticks}^{-1}$, $\tau = 10\,\text{steps}$, bounded symmetrically to $\pm \max(2, \min(12, \text{round}(0.12 \cdot S_{\max})))$ ticks.
- **Bounded Spread Controller (`computeTargetSpreadTicks`):**
  1. Volatility-adjusted half-spread: $h_{\text{vol}} = h_{\text{base}} + m_{\text{vol}} \cdot \sigma_{\text{ticks}}$.
  2. Non-overlapping stress premium (eliminating prior triple-counting of volatility, regime, and toxicity):
     $$\text{stressPremium} = \min\big(1.25,\; \max(\text{toxPremium}, \text{regimePremium}) + \text{liqPremium}\big)$$
     where $\text{toxPremium} \in \{0, 0.35, 0.85\}$, $\text{regimePremium} \in \{0, 0.20, 0.25, 0.45\}$, and $\text{liqPremium} = 0.20$ when liquidity ratio $< 0.5$. Total stress scaling is strictly bounded within $[1.0, 2.25]\times$ the volatility-adjusted spread.
  3. **Cost-Aware Fee Floor:** When `makerFeeBps > 0`, target spread is floored at $\lceil 2 \cdot \text{midTicks} \cdot \text{makerFeeBps} / 10\,000 \rceil$.

## 4. Toxicity Detection, Hysteresis & Post-Fill Markout
Composite score combines volume-damped signed trade flow, deadzoned OBI jump velocity ($|\Delta\text{OBI}| - 0.15$), trade intensity spike, deadzoned momentum ($|z| - 0.70$), volatility spike ratio ($\text{ratio} - 1.30$), liquidity withdrawal ($< 0.45$), and exponentially age-decayed adverse post-fill markout ($< -0.5$ ticks, $\exp(-\Delta\text{steps} / 10)$).
- **Hysteresis:** Escalation (`CAUTION >= 1.5`, `DEFENSIVE >= 2.5`) is immediate; de-escalation requires crossing below `threshold * 0.70` AND `minDwellSteps = 3`.
- **Quote Sizing & Directional Suppression:** Scales quote size (`CAUTION: 0.70x`, `DEFENSIVE: 0.40x`) and suppresses the exposed side in `DEFENSIVE` when $|\text{flow}_{\text{norm}}| > 0.55$.

## 5. Sharpe Ratio Assumptions
Computed from step-to-step equity deltas $\Delta E_i$ at `stepIntervalMs` (`250 ms`), annualized by $\sqrt{252 \times 6.5 \times 3600 \times 1000 / \text{stepIntervalMs}}$. Returns `null` when sample count $< 20$ or $\sigma_{\Delta E} \le 10^{-12}$. Values represent synthetic simulation risk-adjusted returns, not live calendar performance.
