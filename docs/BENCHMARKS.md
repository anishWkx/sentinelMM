# Empirical Benchmarks & Performance Measurements

All numbers below were measured from `npm run sim:benchmark` (`src/cli-benchmark.ts`) on Node.js `v24.21.0` (macOS Apple Silicon), with `1` discarded warm-up run and `300` steps/run (`stepIntervalMs = 250 ms`). Units: PnL, drawdown, and adverse-selection cost are in **synthetic tick-lots** (`1 tick = 0.01`, `1 lot = 1`). All runs passed exact integer FIFO accounting verification (`allAccountingVerified: true`).

---

## 1. Preserved Historical Baseline Evidence (Pre-Stage 2A, Seeds `101..505`)

Recorded before the Stage 2A strategy/toxicity calibration improvements (preserved unmodified as historical reference):

- **`INFORMED_FLOW` (`sentinel-mm-v1`):** Mean Net PnL `+98.34`, Worst-Case `-668.39`, Mean Max Drawdown `1018.80`, Adverse-Selection Cost `3952.5`, Fill Rate `12.46%` (average spread `65.34` ticks).
- **`EXTREME_VOLATILITY` (`sentinel-mm-v1`):** Mean Net PnL `+322.07`, Worst-Case `+17.41`, Mean Max Drawdown `743.89`, Adverse-Selection Cost `6273.0`, Fill Rate `10.60%` (average spread `71.43` ticks).
- **`NORMAL_LIQUIDITY` (`sentinel-mm-v1`):** Mean Net PnL `+823.15`, Mean Max Drawdown `721.21`, Fill Rate `12.05%` (average spread `21.88` ticks).

---

## 2. Historical Seeds `[101, 202, 303, 404, 505]` After Stage 2A–2D

| Scenario | Strategy | Mean Net PnL | StdDev PnL | Worst-Case PnL | Mean Max DD | Adv Sel Cost | Fill Rate | Throughput (dec/s) | p95 Latency |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `NORMAL_LIQUIDITY` | `baseline-fixed-spread` | +462.26 | 547.14 | -242.54 | 398.27 | 1701.4 | 12.27% | 23,690 | 0.071 ms |
| | `baseline-vol-adaptive` | **+1081.26** | 553.00 | +166.49 | 356.68 | 1013.0 | 11.89% | 36,248 | 0.036 ms |
| | `baseline-inventory-aware` | +1035.68 | **217.62** | +725.60 | 204.42 | 1054.7 | **12.24%** | 39,751 | 0.033 ms |
| | `sentinel-mm-v1` | +984.73 | 230.07 | **+790.97** | **176.22** | **851.5** | 11.41% | 37,924 | 0.031 ms |
| `INFORMED_FLOW` | `baseline-fixed-spread` | +1272.20 | 614.08 | +440.93 | 1076.77 | 4986.3 | 33.99% | 44,413 | 0.035 ms |
| | `baseline-vol-adaptive` | **+2885.92** | **343.62** | **+2291.25** | 1033.98 | **3084.0** | **34.01%** | 52,334 | 0.028 ms |
| | `baseline-inventory-aware` | +1891.67 | 668.63 | +866.35 | **409.63** | 3990.4 | 30.73% | 55,096 | 0.028 ms |
| | `sentinel-mm-v1` | +1338.24 | 834.53 | +281.48 | 517.11 | 4418.5 | 27.43% | 54,217 | 0.030 ms |
| `EXTREME_VOLATILITY` | `baseline-fixed-spread` | -1120.47 | 2071.76 | -3993.41 | 3791.94 | 14494.9 | 42.03% | 45,545 | 0.030 ms |
| | `baseline-vol-adaptive` | +1040.09 | 3634.28 | -4201.86 | 3404.77 | 9901.3 | 21.65% | 53,119 | 0.027 ms |
| | `baseline-inventory-aware` | **+1404.56** | 663.56 | **+606.64** | 629.05 | 9708.0 | 21.07% | 53,319 | 0.026 ms |
| | `sentinel-mm-v1` | +1358.54 | **623.15** | +395.35 | **557.37** | **9167.2** | 19.57% | 53,921 | 0.028 ms |

---

## 3. Fresh Unseen Validation Set `[701, 702, 703, 704, 705]` (`n = 5`, `300` steps/run, `1` warm-up)

| Scenario | Strategy | Mean Net PnL | StdDev PnL | Worst-Case PnL | Mean Max DD | Adv Sel Cost | Fill Rate |
|---|---|---:|---:|---:|---:|---:|---:|
| `NORMAL_LIQUIDITY` | `baseline-fixed-spread` | +851.89 | 475.07 | +196.65 | 418.44 | 1437.1 | 12.67% |
| | `baseline-vol-adaptive` | **+1310.33** | 668.94 | +571.71 | 458.21 | 908.2 | 11.73% |
| | `baseline-inventory-aware` | +1291.31 | 287.35 | +940.68 | **167.60** | 983.7 | 13.27% |
| | `sentinel-mm-v1` | +1257.32 | **187.42** | **+1077.86** | 198.20 | **752.9** | **13.42%** |
| `INFORMED_FLOW` | `baseline-fixed-spread` | +484.00 | 1700.02 | -2323.38 | 1366.97 | 4975.5 | 34.67% |
| | `baseline-vol-adaptive` | **+2315.85** | 1285.13 | +981.04 | 1073.18 | **2758.6** | 34.29% |
| | `baseline-inventory-aware` | +1747.88 | 695.29 | +849.27 | **466.91** | 4206.2 | 31.36% |
| | `sentinel-mm-v1` | +1250.15 | **309.81** | **+1000.47** | 567.84 | 3752.8 | 26.32% |
| `EXTREME_VOLATILITY` | `baseline-fixed-spread` | -243.03 | 3972.72 | -7139.46 | 3828.81 | 13458.4 | 43.90% |
| | `baseline-vol-adaptive` | +1187.26 | 6760.71 | -10660.36 | 3925.74 | 8764.1 | 22.40% |
| | `baseline-inventory-aware` | **+2013.36** | 298.39 | **+1597.77** | 461.53 | 9359.9 | 23.19% |
| | `sentinel-mm-v1` | +1607.28 | **194.10** | +1358.46 | **411.76** | **8583.4** | 20.04% |
| `SUDDEN_LIQ_WITHDRAWAL` | `baseline-fixed-spread` | +872.06 | 437.36 | +517.66 | 665.64 | 2726.9 | 21.50% |
| | `baseline-vol-adaptive` | **+2010.62** | 836.44 | +985.09 | 915.02 | **1325.3** | 21.02% |
| | `baseline-inventory-aware` | +1553.86 | 376.01 | +960.74 | 315.61 | 2403.2 | 20.74% |
| | `sentinel-mm-v1` | +1931.68 | **343.30** | **+1602.11** | **263.80** | 1516.0 | 21.34% |
| `MOMENTUM_PRESSURE` | `baseline-fixed-spread` | +590.86 | 490.69 | +183.86 | 715.40 | 2588.0 | 22.45% |
| | `baseline-vol-adaptive` | **+1841.44** | 720.55 | +1140.08 | 486.33 | 1760.3 | 20.38% |
| | `baseline-inventory-aware` | +1657.61 | **197.67** | **+1488.34** | **224.98** | 1730.0 | 21.80% |
| | `sentinel-mm-v1` | +1707.93 | 314.28 | +1454.44 | 516.99 | **1555.4** | 22.16% |
| `LARGE_DIRECTIONAL_PRESSURE` | `baseline-fixed-spread` | -1224.62 | 846.22 | -2508.06 | 2168.09 | 3151.9 | 29.05% |
| | `baseline-vol-adaptive` | -270.08 | 987.42 | -1427.22 | 1971.32 | **1953.2** | 25.28% |
| | `baseline-inventory-aware` | +996.80 | 674.27 | -125.59 | **861.91** | 1963.4 | 31.70% |
| | `sentinel-mm-v1` | **+1142.51** | **583.10** | **+103.81** | 993.33 | 2474.5 | 28.83% |
| `SPOOFING_PRESSURE` | `baseline-fixed-spread` | +1163.83 | 226.28 | +832.28 | 448.07 | 1961.9 | 22.08% |
| | `baseline-vol-adaptive` | **+2641.21** | 523.54 | **+1917.61** | 404.80 | **1235.1** | 19.80% |
| | `baseline-inventory-aware` | +1959.45 | 614.44 | +937.21 | **279.19** | 1775.5 | 23.18% |
| | `sentinel-mm-v1` | +1727.05 | 639.29 | +757.77 | 645.02 | 1809.6 | 21.51% |

## 4. Resource & Failure Lab Summary
- **Process Memory RSS (full multi-scenario CLI run):** `320.3 MB`
- **Failure Lab:** `11 / 11` failure-injection cases passed with verified HMAC audit chain (`auditChainValid: true`).

## 5. Honest Quantitative Trade-Off Interpretation
- Eliminating signal triple-counting and single-trade flow saturation raised `sentinel-mm-v1` fill rates (`19.6%–28.8%` in active stress scenarios), delivered the **lowest PnL dispersion (`StdDev`) in 5 of 7 scenarios**, the **highest worst-case PnL in 4 of 7 scenarios**, and made `sentinel-mm-v1` the **only strategy profitable across all 5 seeds in `LARGE_DIRECTIONAL_PRESSURE`**.
- Baselines still outperform on raw mean PnL in scenarios where staying passively wider or ignoring toxicity captures higher gross spread (`baseline-vol-adaptive` in `INFORMED_FLOW`, `MOMENTUM_PRESSURE`, `SPOOFING_PRESSURE`, though with dramatically larger tail losses in `EXTREME_VOLATILITY` `-10,660` and `LARGE_DIRECTIONAL_PRESSURE` `-1,427`), and `baseline-inventory-aware` retains lower max drawdown in `INFORMED_FLOW`, `MOMENTUM_PRESSURE`, `LARGE_DIRECTIONAL_PRESSURE`, and `SPOOFING_PRESSURE`.
