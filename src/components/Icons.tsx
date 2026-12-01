import type { ReactNode } from 'react';

function Svg({ children, filled = false }: { children: ReactNode; filled?: boolean }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      aria-hidden="true"
      focusable="false"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const PlayIcon = () => (
  <Svg filled>
    <path d="M8 5.2v13.6L19.5 12z" />
  </Svg>
);

export const StopIcon = () => (
  <Svg filled>
    <rect x="6" y="6" width="12" height="12" rx="1.6" />
  </Svg>
);

export const MoonIcon = () => (
  <Svg>
    <path d="M20 14.6A8 8 0 0 1 9.4 4 8 8 0 1 0 20 14.6z" />
  </Svg>
);

export const LockIcon = () => (
  <Svg>
    <rect x="5.5" y="11" width="13" height="9" rx="1.5" />
    <path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
  </Svg>
);

export const PencilIcon = () => (
  <Svg>
    <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z" />
  </Svg>
);

export const TrashIcon = () => (
  <Svg>
    <path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7" />
  </Svg>
);

export const CheckIcon = () => (
  <Svg>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
);

export const CloseIcon = () => (
  <Svg>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);

export const PowerIcon = () => (
  <Svg>
    <path d="M12 3.5v8" />
    <path d="M7 6.6a7.5 7.5 0 1 0 10 0" />
  </Svg>
);
