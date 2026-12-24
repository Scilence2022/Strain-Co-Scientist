import type { JSX } from 'react'
import brandIcon from '../../../../build/icon.svg?url'

/** Use the same Smart Flux artwork as the desktop app and favicon. */
export function BrandLogo({ size = 31, className = 'brand-logo' }: { size?: number; className?: string }): JSX.Element {
  return <img aria-hidden="true" alt="" src={brandIcon} width={size} height={size} className={className} />
}
