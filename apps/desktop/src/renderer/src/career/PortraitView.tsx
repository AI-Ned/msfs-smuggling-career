import { portraitById, type Portrait } from '@smuggler/content';

export interface PortraitViewProps {
  portraitId: string;
  /** Rendered size in CSS px (square). */
  size?: number;
}

/** Hair drawn over the head (head: circle at 32,28 r 12). */
function Hair({ p }: { p: Portrait }) {
  switch (p.hair) {
    case 'short':
      return <path d="M20 27 Q20 14 32 14 Q44 14 44 27 Q40 19 32 19 Q24 19 20 27 Z" fill={p.hairColour} />;
    case 'long':
      return <path d="M19 40 L19 26 Q19 13 32 13 Q45 13 45 26 L45 40 L41 40 L41 24 Q36 19 32 19 Q27 19 23 24 L23 40 Z" fill={p.hairColour} />;
    case 'bun':
      return (
        <g fill={p.hairColour}>
          <circle cx="32" cy="12" r="5" />
          <path d="M20 26 Q20 15 32 15 Q44 15 44 26 Q39 19 32 19 Q25 19 20 26 Z" />
        </g>
      );
    case 'shaved':
      return <path d="M21 24 Q22 16 32 16 Q42 16 43 24 Q38 20 32 20 Q26 20 21 24 Z" fill={p.hairColour} opacity={0.6} />;
    case 'cap':
      return (
        <g fill={p.hairColour}>
          <path d="M19 24 Q20 13 32 13 Q44 13 45 24 Z" />
          <rect x="30" y="22" width="20" height="3" rx="1.5" />
        </g>
      );
  }
}

function Accessory({ p }: { p: Portrait }) {
  switch (p.accessory) {
    case 'none':
      return null;
    case 'glasses':
      return (
        <g fill="none" stroke="#1a1a1a" strokeWidth="1.2">
          <circle cx="27" cy="29" r="3.2" />
          <circle cx="37" cy="29" r="3.2" />
          <path d="M30.2 29 L33.8 29" />
        </g>
      );
    case 'aviators':
      return (
        <g fill="#1d2a33" stroke="#c9a74a" strokeWidth="0.8">
          <path d="M23 27 L30.5 27 L30 31 Q27 33.5 24 31 Z" />
          <path d="M33.5 27 L41 27 L40 31 Q37 33.5 34 31 Z" />
          <path d="M30.5 27.5 L33.5 27.5" fill="none" />
        </g>
      );
    case 'headset':
      return (
        <g fill="none" stroke="#2a2a2a" strokeWidth="2">
          <path d="M19 30 Q19 13 32 13 Q45 13 45 30" />
          <rect x="16.5" y="27" width="4" height="7" rx="1.5" fill="#2a2a2a" />
          <rect x="43.5" y="27" width="4" height="7" rx="1.5" fill="#2a2a2a" />
          <path d="M19 33 Q22 38 28 37" strokeWidth="1.2" />
        </g>
      );
  }
}

/**
 * A built-in pilot portrait (content PORTRAITS): simple generated placeholder
 * art drawn as an inline SVG. Unknown ids draw an empty frame.
 */
export function PortraitView({ portraitId, size = 64 }: PortraitViewProps) {
  const p = portraitById(portraitId);
  return (
    <svg className="portrait" width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={p?.label ?? portraitId}>
      <rect width="64" height="64" rx="6" fill={p?.background ?? '#2e323a'} />
      {p && (
        <>
          <path d="M10 64 Q12 46 32 45 Q52 46 54 64 Z" fill={p.jacket} />
          <rect x="28" y="37" width="8" height="9" fill={p.skin} />
          <circle cx="32" cy="28" r="12" fill={p.skin} />
          <Hair p={p} />
          <Accessory p={p} />
        </>
      )}
    </svg>
  );
}
