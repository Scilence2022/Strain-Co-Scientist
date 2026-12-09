import type { JSX } from 'react'

/**
 * Strain Co-Scientist brand mark — "Plasmid Lattice" (fused Proposal A + C):
 * An open circular microbial plasmid ring with an upper-right rational-edit
 * spark framing an inner hexagonal metabolic flux lattice.
 */
export function BrandLogo({ size = 23, className = 'brand-logo' }: { size?: number; className?: string }): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      className={className}
      viewBox="0 0 32 32"
      fill="none"
    >
      {/* Open circular plasmid ring */}
      <path
        d="M 27.1 13.0 A 11.5 11.5 0 1 1 20.9 5.6"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      {/* 4-point catalytic discovery spark in the plasmid edit gap */}
      <path
        d="M 25.0 3.7 Q 25.0 7.0 28.3 7.0 Q 25.0 7.0 25.0 10.3 Q 25.0 7.0 21.7 7.0 Q 25.0 7.0 25.0 3.7 Z"
        fill="currentColor"
      />
      {/* Subtle inner hexagonal metabolic scaffold */}
      <path
        d="M 16 9.4 L 21.7 12.7 L 21.7 19.3 L 16 22.6 L 10.3 19.3 L 10.3 12.7 Z"
        stroke="currentColor"
        strokeOpacity="0.38"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Three-way metabolic flux spokes */}
      <path
        d="M 16 16 L 16 9.6 M 16 16 L 21.5 19.2 M 16 16 L 10.5 19.2"
        stroke="currentColor"
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      {/* Terminal metabolite nodes & central hub */}
      <circle cx="16" cy="9.6" r="1.45" fill="currentColor" opacity="0.85" />
      <circle cx="10.5" cy="19.2" r="1.45" fill="currentColor" opacity="0.85" />
      <circle cx="21.5" cy="19.2" r="1.55" fill="currentColor" />
      <circle cx="16" cy="16" r="2.55" fill="currentColor" />
    </svg>
  )
}
