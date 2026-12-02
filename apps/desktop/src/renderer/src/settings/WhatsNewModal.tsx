import { WHATS_NEW, WHATS_NEW_TEXT, type WhatsNewEntry } from '@smuggler/content';

/** The notes for these versions, in the given order (versions without notes are left out). */
export function whatsNewEntries(versions: readonly string[]): WhatsNewEntry[] {
  return versions.flatMap((v) => WHATS_NEW.filter((e) => e.version === v));
}

export interface WhatsNewModalProps {
  /** The versions to show, newest first (main's whatsNew:get). */
  versions: readonly string[];
  /** GOT IT: records this app version as seen. */
  onClose: () => void;
}

/**
 * The once-per-version What's New modal (BUILD_PLAN §6 M8; deep dive §0
 * "Updates" [C]). It waits behind every other modal; GOT IT is stored per app
 * version, so it shows again only after the next update.
 */
export function WhatsNewModal({ versions, onClose }: WhatsNewModalProps) {
  const t = WHATS_NEW_TEXT;
  const entries = whatsNewEntries(versions);
  if (entries.length === 0) return null;
  return (
    <div className="debrief-backdrop">
      <section className="debrief whats-new" role="dialog" aria-modal="true" aria-label={t.label}>
        <h2>{t.heading}</h2>
        {entries.map((e) => (
          <div key={e.version} className="whats-new-version">
            <h3>{t.version(e.version, e.title)}</h3>
            <ul>
              {e.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        ))}
        <button type="button" className="debrief-continue" onClick={onClose}>
          {t.close}
        </button>
      </section>
    </div>
  );
}
