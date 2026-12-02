import { SIM_STATUS_TEXT } from '@smuggler/content';
import type { SimStatus } from '@smuggler/shared';

/** Status-bar chip: sim connection state, details in the tooltip. */
export function SimStatusChip({ status }: { status: SimStatus }) {
  const tooltip = [
    status.simName ? SIM_STATUS_TEXT.simName(status.simName) : null,
    status.retryInMs !== null ? SIM_STATUS_TEXT.retryIn(Math.round(status.retryInMs / 1000)) : null,
    status.lastError ? SIM_STATUS_TEXT.lastError(status.lastError) : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
  return (
    <span className={`chip sim-${status.state}`} title={tooltip || undefined}>
      {SIM_STATUS_TEXT[status.state]}
    </span>
  );
}
