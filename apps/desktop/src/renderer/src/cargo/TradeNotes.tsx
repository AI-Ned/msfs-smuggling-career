import { CARGO_TEXT, commodityById, MISSIONS_TEXT } from '@smuggler/content';
import type { CrashTradeLoss, DebriefTrade } from '@smuggler/shared';
import { fmtUsd } from '../format';

const goodName = (id: string): string => commodityById(id)?.name ?? MISSIONS_TEXT.unknownCommodity;

/** The debrief's trade row (M4 item 3): what the buyer took on landing, the revenue and profit, what stays aboard. */
export function DebriefTradeNote({ trade }: { trade: DebriefTrade }) {
  const t = CARGO_TEXT.debrief;
  return (
    <div className="debrief-trade">
      <h3>{t.heading}</h3>
      <ul>
        {trade.sold.map((l) => (
          <li key={l.commodityId} data-sold={l.commodityId}>
            {t.line(l.units, goodName(l.commodityId), fmtUsd(l.unitPriceUsd))}
          </li>
        ))}
      </ul>
      <p>
        {t.revenue(fmtUsd(trade.revenueUsd))} · {t.profit(fmtUsd(trade.profitUsd))}
      </p>
      {trade.kept.length > 0 && <p className="muted">{t.kept(trade.kept.map((l) => goodName(l.commodityId)).join(', '))}</p>}
      <p className="muted">{t.noCards}</p>
    </div>
  );
}

/** A failed trade run's loss (M4 item 3): the goods aboard are gone, and the clean-up bill. */
export function CrashTradeNote({ loss }: { loss: CrashTradeLoss }) {
  return <p className="crash-trade-loss">{CARGO_TEXT.crashLoss(fmtUsd(loss.cleanupUsd))}</p>;
}
