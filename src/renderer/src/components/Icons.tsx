import type { JSX } from 'react'

type P = { size?: number; className?: string }

function S({ size = 16, className, children }: P & { children: JSX.Element | JSX.Element[] }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  )
}

export const IconDashboard = (p: P) => (
  <S {...p}>
    <>
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </>
  </S>
)
export const IconCampaigns = (p: P) => (
  <S {...p}>
    <>
      <path d="M3 7h18" />
      <path d="M3 12h18" />
      <path d="M3 17h12" />
    </>
  </S>
)
export const IconBeaker = (p: P) => (
  <S {...p}>
    <>
      <path d="M9 3h6" />
      <path d="M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3" />
      <path d="M7.5 14h9" />
    </>
  </S>
)
export const IconTournament = (p: P) => (
  <S {...p}>
    <>
      <path d="M6 4v6a6 6 0 0 0 12 0V4" />
      <path d="M4 4h16" />
      <path d="M12 16v4" />
      <path d="M8 20h8" />
    </>
  </S>
)
export const IconGraph = (p: P) => (
  <S {...p}>
    <>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="8" r="2.5" />
      <circle cx="9" cy="18" r="2.5" />
      <path d="M8 7.5 15.5 8M8 16 16 9.5" />
    </>
  </S>
)
export const IconOverview = (p: P) => (
  <S {...p}>
    <>
      <path d="M4 4h16v16H4z" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </>
  </S>
)
export const IconExpert = (p: P) => (
  <S {...p}>
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6" />
    </>
  </S>
)
export const IconSettings = (p: P) => (
  <S {...p}>
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  </S>
)
export const IconLog = (p: P) => (
  <S {...p}>
    <>
      <path d="M5 3h10l4 4v14H5z" />
      <path d="M14 3v4h4" />
      <path d="M8 13h8M8 17h6" />
    </>
  </S>
)
export const IconPlay = (p: P) => (
  <S {...p}>
    <path d="M7 4l13 8-13 8z" />
  </S>
)
export const IconPause = (p: P) => (
  <S {...p}>
    <>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </>
  </S>
)
export const IconStop = (p: P) => (
  <S {...p}>
    <rect x="6" y="6" width="12" height="12" rx="1.5" />
  </S>
)
export const IconPlus = (p: P) => (
  <S {...p}>
    <path d="M12 5v14M5 12h14" />
  </S>
)
export const IconClose = (p: P) => (
  <S {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </S>
)
export const IconFlag = (p: P) => (
  <S {...p}>
    <>
      <path d="M5 21V4" />
      <path d="M5 4h12l-2 4 2 4H5" />
    </>
  </S>
)
export const IconChevron = (p: P) => (
  <S {...p}>
    <path d="M9 6l6 6-6 6" />
  </S>
)
export const IconTrash = (p: P) => (
  <S {...p}>
    <>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </>
  </S>
)
export const IconCheck = (p: P) => (
  <S {...p}>
    <path d="M5 13l4 4L19 7" />
  </S>
)
export const IconRefresh = (p: P) => (
  <S {...p}>
    <>
      <path d="M4 12a8 8 0 0 1 14-5l2 2" />
      <path d="M20 12a8 8 0 0 1-14 5l-2-2" />
      <path d="M18 4v5h-5M6 20v-5h5" />
    </>
  </S>
)

export const IconExperiment = (p: P) => (
  <S {...p}>
    <>
      <path d="M4 20h16" />
      <path d="M4 20V10M9 20V6M14 20v-8M19 20V4" />
      <circle cx="9" cy="6" r="1.4" />
      <circle cx="14" cy="12" r="1.4" />
    </>
  </S>
)

export const IconDownload = (p: P) => (
  <S {...p}>
    <>
      <path d="M12 3v12" />
      <path d="M7 11l5 5 5-5" />
      <path d="M5 21h14" />
    </>
  </S>
)

export const IconTarget = (p: P) => (
  <S {...p}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3" />
  </S>
)

export const IconMonitor = (p: P) => (
  <S {...p}>
    <rect x="2.5" y="4" width="19" height="14" rx="2" />
    <path d="M5 12h3l2-4 3 7 2-4h4M9 21h6" />
  </S>
)

export const IconMap = (p: P) => (
  <S {...p}>
    <path d="m3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2zM9 3v15M15 6v15" />
  </S>
)

export const IconSidePanel = ({ compact, ...p }: P & { compact: boolean }) => (
  <S {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M9 4v16" />
    <path d={compact ? "m13 9 3 3-3 3" : "m16 9-3 3 3 3"} />
  </S>
)

export const IconChat = (p: P) => (
  <S {...p}>
    <>
      <path d="M21 12a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-2.9-.38-4.1-1.05L3 21l1.55-5.1A8.5 8.5 0 1 1 21 12Z" />
      <path d="M9 11h6M9 14.5h4" />
    </>
  </S>
)

export const IconSend = (p: P) => (
  <S {...p}>
    <>
      <path d="M21 3 10 14" />
      <path d="M21 3 14.5 21 10 14 3 9.5 21 3Z" />
    </>
  </S>
)

export const IconLock = (p: P) => (
  <S {...p}>
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  </S>
)

export const IconUnlock = (p: P) => (
  <S {...p}>
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 7.6-1.7" />
    </>
  </S>
)

export const IconTool = (p: P) => (
  <S {...p}>
    <>
      <path d="M14.7 6.3a4.5 4.5 0 0 0-5.4 6.4L4 18l2 2 5.3-5.3a4.5 4.5 0 0 0 6.4-5.4l-2.6 2.6-2.2-2.2 2.6-2.6Z" />
    </>
  </S>
)

export const IconCopy = (p: P) => (
  <S {...p}>
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  </S>
)

export const IconArrowLeft = (p: P) => (
  <S {...p}>
    <>
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </>
  </S>
)

export const IconFolder = (p: P) => (
  <S {...p}>
    <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.7l2 2.5h8.3A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
  </S>
)

export const IconFolderOpen = (p: P) => (
  <S {...p}>
    <>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1.5" />
      <path d="M3 11.5h18l-1.8 7A2 2 0 0 1 17.3 20H5.5a2 2 0 0 1-2-1.7L2.6 12a.5.5 0 0 1 .4-.5Z" />
    </>
  </S>
)

export const IconLayers = (p: P) => (
  <S {...p}>
    <>
      <path d="m12 3 9 4.5-9 4.5-9-4.5Z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 16.5 9 4.5 9-4.5" />
    </>
  </S>
)

export const IconHistory = (p: P) => (
  <S {...p}>
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </>
  </S>
)

export const IconPin = (p: P) => (
  <S {...p}>
    <>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </>
  </S>
)

export const IconArchive = (p: P) => (
  <S {...p}>
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </>
  </S>
)

export const IconEdit = (p: P) => (
  <S {...p}>
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </>
  </S>
)

export const IconBranch = (p: P) => (
  <S {...p}>
    <>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <path d="M6 8.5v7" />
      <path d="M18 8.5a6.5 6.5 0 0 1-6.5 6.5H8.5" />
    </>
  </S>
)

export const IconSearch = (p: P) => (
  <S {...p}>
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  </S>
)

export const IconDna = (p: P) => (
  <S {...p}>
    <>
      <path d="M9 3c0 6 6 6 6 12s-6 6-6 6" />
      <path d="M15 3c0 6-6 6-6 12s6 6 6 6" />
      <path d="M10 6h4" />
      <path d="M10 18h4" />
    </>
  </S>
)
