import React from 'react';

// Turn arrows for the navigation banner, drawn for the left-hand case; right-hand
// ones are the mirror image
const LEFT_SHAPES = {
  straight: ['M12 21V4', 'M6 10l6-6 6 6'],
  left: ['M17 21v-8a4 4 0 0 0-4-4H5', 'M9 5L5 9l4 4'],
  'slight-left': ['M15 21v-7L8 7', 'M8 13V7h6'],
  'sharp-left': ['M16 3v9l-9 8', 'M7 14v6h6'],
  uturn: ['M17 21V10a5 5 0 0 0-10 0v4', 'M3 11l4 4 4-4'],
  'fork-left': ['M12 21v-7L7 7', 'M7 13V7h6', 'M12 14l5-7'],
  merge: ['M12 21v-8', 'M6 3c0 6 6 6 6 10', 'M18 3c0 6-6 6-6 10'],
};

const MIRRORED = {
  right: 'left',
  'slight-right': 'slight-left',
  'sharp-right': 'sharp-left',
  'fork-right': 'fork-left',
};

export default function ManeuverIcon({ kind = 'straight', size = 40 }) {
  if (kind === 'arrive') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 22s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z"
          fill="currentColor"
        />
        <circle cx="12" cy="10" r="2.6" fill="var(--nav-bg, #0b5d52)" />
      </svg>
    );
  }
  if (kind === 'roundabout') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="9" r="4" />
        <path d="M12 13v8" />
        <path d="M15 6l4-3" />
        <path d="M15 3h4v4" />
      </svg>
    );
  }
  const base = MIRRORED[kind] || kind;
  const paths = LEFT_SHAPES[base] || LEFT_SHAPES.straight;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={MIRRORED[kind] ? { transform: 'scaleX(-1)' } : undefined}
      aria-hidden="true"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
