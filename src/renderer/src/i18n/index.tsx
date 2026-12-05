import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { createI18n, LOCALES, LOCALE_STORAGE_KEY, resolveLocale, type Locale } from './locale'

export type { Locale, MessageKey, Translate } from './locale'
export { isLocale, LOCALES } from './locale'

type I18n = ReturnType<typeof createI18n> & { setLocale: (locale: Locale) => void }
const I18nContext = createContext<I18n | null>(null)

function initialLocale(): Locale {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(LOCALE_STORAGE_KEY)
  } catch {
    // Continue with the system languages if browser storage is unavailable.
  }
  return resolveLocale(navigator.languages.length ? navigator.languages : [navigator.language], saved)
}

export function I18nProvider({ children }: { children: ReactNode }): JSX.Element {
  const [locale, setLocale] = useState(initialLocale)
  const value = useMemo(() => ({
    ...createI18n(locale),
    setLocale: (next: Locale) => {
      setLocale(next)
      try {
        localStorage.setItem(LOCALE_STORAGE_KEY, next)
      } catch {
        // Keep the selection for this session when it cannot be persisted.
      }
    }
  }), [locale])

  useLayoutEffect(() => {
    document.documentElement.lang = locale
    document.documentElement.dir = LOCALES[locale].direction
  }, [locale])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18n {
  const context = useContext(I18nContext)
  if (!context) throw new Error('useI18n requires I18nProvider')
  return context
}
