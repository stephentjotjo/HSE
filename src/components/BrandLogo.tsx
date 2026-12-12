import React from 'react';

export const THOR_LOGO_SRC = '/src/assets/images/thor_iso_logo_1797028184014.jpg';

export type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<BrandLogoSize, string> = {
  xs: 'w-7 h-7 rounded-md',
  sm: 'w-9 h-9 rounded-lg',
  md: 'w-11 h-11 rounded-lg',
  lg: 'w-14 h-14 rounded-xl',
  xl: 'w-16 h-16 rounded-xl',
};

interface BrandLogoProps {
  size?: BrandLogoSize;
  className?: string;
  alt?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  className = '',
  alt = 'THOR_ISO ESH Compliance Logo',
}) => {
  return (
    <img
      src={THOR_LOGO_SRC}
      alt={alt}
      referrerPolicy="no-referrer"
      className={`${SIZE_CLASSES[size]} object-cover shrink-0 border border-[#4CAF50]/45 shadow-sm select-none bg-[#222528] ${className}`}
    />
  );
};
