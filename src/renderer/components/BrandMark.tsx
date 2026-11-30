import React from 'react';

export interface BrandMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  variant?: 'badge' | 'plain';
  className?: string;
}

const SIZE_MAP = {
  xs: { box: 'h-5 w-5 rounded-[5px]', svg: 'h-3 w-3' },
  sm: { box: 'h-6 w-6 rounded-md', svg: 'h-3.5 w-3.5' },
  md: { box: 'h-7 w-7 rounded-lg', svg: 'h-4 w-4' },
  lg: { box: 'h-10 w-10 rounded-xl', svg: 'h-5 w-5' },
};

/**
 * Geometric NavEasy "N" monogram mark.
 * Clean, solid accent surface with zero neon glow or artificial gradients.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 'md',
  variant = 'badge',
  className = '',
}) => {
  const dims = SIZE_MAP[size];

  const icon = (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={dims.svg}
    >
      <path
        d="M5.5 18.5V5.5L18.5 18.5V5.5"
        stroke="currentColor"
        strokeWidth="2.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );

  if (variant === 'plain') {
    return (
      <span className={`inline-flex items-center justify-center ${className}`}>
        {icon}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center bg-accent text-accent-fg ${dims.box} ${className}`}
    >
      {icon}
    </span>
  );
};
