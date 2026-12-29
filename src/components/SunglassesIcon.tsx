import React from 'react';

interface SunglassesIconProps {
  className?: string;
}

export const SunglassesIcon: React.FC<SunglassesIconProps> = ({ className = 'h-4 w-4' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    className={className}
  >
    <path
      d="M2 8.75h20"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
    <path
      d="M10.4 9.5c.85-.75 2.35-.75 3.2 0"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    <path
      d="M3 9h7.8l-.6 4.6a2.9 2.9 0 0 1-2.88 2.52H6.4A3.4 3.4 0 0 1 3 12.72V9Z"
      fill="currentColor"
    />
    <path
      d="M13.2 9H21v3.72a3.4 3.4 0 0 1-3.4 3.4h-.92a2.9 2.9 0 0 1-2.88-2.52L13.2 9Z"
      fill="currentColor"
    />
  </svg>
);
