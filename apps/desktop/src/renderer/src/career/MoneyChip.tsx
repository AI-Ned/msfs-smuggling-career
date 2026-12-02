import { MONEY_TEXT } from '@smuggler/content';
import type { CareerProgress } from '@smuggler/shared';
import { fmtUsd } from '../format';

/** Status-bar money chip: cash, plus a DEBT figure while crash debt is owed (deep dive §4). */
export function MoneyChip({ career }: { career: CareerProgress | null | undefined }) {
  if (!career) return null;
  return (
    <span className="money-chip" aria-label={MONEY_TEXT.label}>
      <span className="money-cash" title={MONEY_TEXT.cashTitle}>
        {fmtUsd(career.cashUsd)}
      </span>
      {career.crashDebtUsd > 0 && (
        <span className="money-debt" title={MONEY_TEXT.debtTitle}>
          {MONEY_TEXT.debt(fmtUsd(career.crashDebtUsd))}
        </span>
      )}
    </span>
  );
}
