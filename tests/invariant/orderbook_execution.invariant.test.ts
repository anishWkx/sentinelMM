import fc from 'fast-check';
import {
  asPriceTicks,
  asQtyLots,
  asTimestampMs,
  computeFeeLedgerUnits,
  createDefaultInstrument,
} from '../../src/core';
import {
  ExternalVenueParticipant,
  FillHandler,
  SimulatedVenueAdapter,
} from '../../src/execution';
import { MatchingEngine, OrderBook } from '../../src/orderbook';

describe('Order Book & Execution Invariants (Property-Based)', () => {
  const instrument = createDefaultInstrument();

  test('Invariant: FIFO accounting identity holds exactly across arbitrary buy/sell fills and position flips', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            side: fc.constantFrom<'BID' | 'ASK'>('BID', 'ASK'),
            price: fc.integer({ min: 9900, max: 10100 }),
            qty: fc.integer({ min: 1, max: 25 }),
            role: fc.constantFrom<'MAKER' | 'TAKER'>('MAKER', 'TAKER'),
          }),
          { minLength: 1, maxLength: 60 },
        ),
        fc.integer({ min: 9800, max: 10200 }),
        (trades, markRaw) => {
          const handler = new FillHandler();
          let seq = 0;

          for (const t of trades) {
            seq += 1;
            const px = asPriceTicks(t.price, instrument);
            const qty = asQtyLots(t.qty, instrument);
            const feeBps = t.role === 'MAKER' ? instrument.makerFeeBps : instrument.takerFeeBps;
            const fee = computeFeeLedgerUnits(px, qty, feeBps);

            handler.applyExecution({
              execId: `exec-${seq}`,
              orderId: `ord-${seq}`,
              clientOrderId: `cli-${seq}`,
              symbol: instrument.symbol,
              side: t.side,
              fillPriceTicks: px,
              fillQty: qty,
              remainingQty: asQtyLots(1, instrument),
              liquidityRole: t.role,
              feeLedgerUnits: fee,
              timestamp: asTimestampMs(seq * 10),
              sequence: seq as never,
            });
          }

          const mark = asPriceTicks(markRaw, instrument);
          expect(handler.verifyAccountingIdentity(mark)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });

  test('Invariant: filledQty <= submittedQty, remainingQty >= 0, and rejected/cancelled orders never execute', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            owner: fc.constantFrom('mm-1', 'ext-1', 'ext-2'),
            side: fc.constantFrom<'BID' | 'ASK'>('BID', 'ASK'),
            price: fc.integer({ min: 9990, max: 10010 }),
            qty: fc.integer({ min: 1, max: 15 }),
            tif: fc.constantFrom<'GTC' | 'IOC'>('GTC', 'IOC'),
            cancelLast: fc.boolean(),
          }),
          { minLength: 5, maxLength: 40 },
        ),
        (actions) => {
          const book = new OrderBook(instrument);
          const matching = new MatchingEngine(book);
          const venue = new SimulatedVenueAdapter(book, matching);
          const participants = new Map<string, ExternalVenueParticipant>([
            ['mm-1', new ExternalVenueParticipant('mm-1', venue)],
            ['ext-1', new ExternalVenueParticipant('ext-1', venue)],
            ['ext-2', new ExternalVenueParticipant('ext-2', venue)],
          ]);

          venue.onMatchOutcome((outcome) => {
            for (const participant of participants.values()) {
              participant.ingestMakerFills(outcome.makerFills);
            }
          });

          let idx = 0;
          const openOrderIds: Array<{ owner: string; orderId: string }> = [];

          for (const act of actions) {
            idx += 1;
            const participant = participants.get(act.owner)!;
            const intent = {
              clientOrderId: `c-${idx}`,
              symbol: instrument.symbol,
              side: act.side,
              orderType: 'LIMIT' as const,
              timeInForce: act.tif,
              priceTicks: asPriceTicks(act.price, instrument),
              qtyLots: asQtyLots(act.qty, instrument),
              createdAt: asTimestampMs(idx * 10),
              decisionId: `d-${idx}`,
            };

            const res = participant.submitOrder(intent);

            expect(res.order.filledQty).toBeLessThanOrEqual(res.order.submittedQty);
            expect(res.order.remainingQty).toBeGreaterThanOrEqual(0);
            expect(res.order.priceTicks).toBe(act.price);

            if (res.order.status === 'OPEN' || res.order.status === 'PARTIAL') {
              openOrderIds.push({ owner: act.owner, orderId: res.order.orderId });
            }

            if (act.cancelLast && openOrderIds.length > 0) {
              const target = openOrderIds.pop()!;
              const targetParticipant = participants.get(target.owner)!;
              targetParticipant.cancelOrder(target.orderId, asTimestampMs(idx * 10 + 1));
              expect(book.hasOrder(target.orderId)).toBe(false);
            }
          }

          const snap = book.getSnapshot(10);
          if (snap.bestBidTicks !== null && snap.bestAskTicks !== null) {
            expect(snap.bestBidTicks).toBeLessThan(snap.bestAskTicks);
          }

          let netMarketInventory = 0;
          const mark = asPriceTicks(10000, instrument);
          for (const participant of participants.values()) {
            const fh = participant.getFillHandler();
            netMarketInventory += fh.getInventoryLots();
            expect(fh.verifyAccountingIdentity(mark)).toBe(true);
          }
          expect(netMarketInventory).toBe(0);
        },
      ),
      { numRuns: 75 },
    );
  });
});
