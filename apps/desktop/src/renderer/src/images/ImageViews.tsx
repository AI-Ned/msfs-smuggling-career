import { factionById, IMAGE_TEXT } from '@smuggler/content';
import type { CareerIdentity, ImageTarget } from '@smuggler/shared';
import { PortraitView } from '../career/PortraitView';
import type { ImageActions } from './use-images';

/**
 * The pilot's picture (M8 polish): the uploaded photo when there is one, else
 * the built-in portrait (content PORTRAITS). The photo is a data: URL from main.
 */
export function PilotAvatar({ photo, portraitId, size, name }: { photo: string | null; portraitId: string; size: number; name: string }) {
  if (!photo) return <PortraitView portraitId={portraitId} size={size} />;
  return <img className="portrait pilot-photo" src={photo} width={size} height={size} alt={IMAGE_TEXT.pilot.photoAlt(name)} />;
}

/** SET/CHANGE and REMOVE for one image target, with the busy state and the last refusal. */
function ImageButtons({
  target,
  has,
  actions,
  text,
}: {
  target: ImageTarget;
  has: boolean;
  actions: ImageActions;
  text: { set: string; change: string; remove: string; hint: string };
}) {
  const key = target.kind === 'pilot' ? 'pilot' : `aircraft:${target.id}`;
  const busy = actions.busy === key;
  const disabled = actions.busy !== null;
  return (
    <span className="image-controls">
      <button type="button" className="image-set" title={text.hint} disabled={disabled || !actions.choose} onClick={() => actions.choose?.(target)}>
        {busy ? IMAGE_TEXT.busy : has ? text.change : text.set}
      </button>
      {has && (
        <button type="button" className="image-remove cancel" disabled={disabled || !actions.remove} onClick={() => actions.remove?.(target)}>
          {text.remove}
        </button>
      )}
      {actions.failure?.key === key && <span className="error image-failure">{actions.failure.text}</span>}
    </span>
  );
}

/** The Career tab's header (M8 polish): the pilot's picture, name, callsign and organisation, with SET PHOTO / REMOVE PHOTO. */
export function PilotHeader({ identity, photo, actions }: { identity: CareerIdentity; photo: string | null; actions: ImageActions }) {
  const t = IMAGE_TEXT.pilot;
  const faction = factionById(identity.factionId);
  return (
    <section className="pilot-header" aria-label={t.label}>
      <PilotAvatar photo={photo} portraitId={identity.portraitId} size={96} name={identity.pilotName} />
      <div className="pilot-header-text">
        <h1>{t.nameLine(identity.pilotName, identity.callsign)}</h1>
        <p className="muted">{faction?.name ?? identity.factionId}</p>
        <ImageButtons target={{ kind: 'pilot' }} has={photo !== null} actions={actions} text={t} />
        <p className="muted image-hint">{t.hint}</p>
      </div>
    </section>
  );
}

/** An aircraft card's image (M8 polish); nothing when it has none (the card as before). */
export function AircraftImage({ url, name }: { url: string | undefined; name: string }) {
  if (!url) return null;
  return <img className="aircraft-image" src={url} alt={IMAGE_TEXT.aircraft.imageAlt(name)} />;
}

/** SET IMAGE / REMOVE IMAGE on an aircraft card; the image belongs to the aircraft type (catalogue or custom id). */
export function AircraftImageButtons({ catalogId, has, actions }: { catalogId: string; has: boolean; actions: ImageActions }) {
  return <ImageButtons target={{ kind: 'aircraft', id: catalogId }} has={has} actions={actions} text={IMAGE_TEXT.aircraft} />;
}
