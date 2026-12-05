import { en, type MessageKey } from './en'
import type { Message } from './messages'
import { zhCN } from './zh-CN'

export const LOCALES = {
  en: { name: 'English', direction: 'ltr', messages: en },
  'zh-CN': { name: '简体中文', direction: 'ltr', messages: zhCN }
} as const

export type Locale = keyof typeof LOCALES
export type { MessageKey }
export type MessageValue = string | number | boolean | null | undefined
export type MessageParams = Record<string, MessageValue>
export type Translate = (key: MessageKey, params?: MessageParams) => string

export const DEFAULT_LOCALE: Locale = 'en'
export const LOCALE_STORAGE_KEY = 'interface-locale'
const supported = Object.keys(LOCALES) as Locale[]
const defaultPlural = new Intl.PluralRules(DEFAULT_LOCALE)

export function isLocale(value: string | null): value is Locale {
  return value !== null && Object.hasOwn(LOCALES, value)
}

export function resolveLocale(preferredLanguages: readonly string[], saved: string | null): Locale {
  if (isLocale(saved)) return saved

  for (const preferred of preferredLanguages) {
    const tag = preferred.toLowerCase()
    const language = tag.split('-')[0]
    const exact = supported.find((locale) => locale.toLowerCase() === tag)
    if (exact) return exact
    const match = supported.find((locale) => locale.toLowerCase().split('-')[0] === language)
    if (match) return match
  }

  return DEFAULT_LOCALE
}

export function createI18n(locale: Locale) {
  const numbers = new Intl.NumberFormat(locale, { maximumFractionDigits: 20 })
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const dateTimes = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' })
  const times = new Intl.DateTimeFormat(locale, { timeStyle: 'medium', hourCycle: 'h23' })
  const relative = new Intl.RelativeTimeFormat(locale, { style: 'short', numeric: 'auto' })
  const list = new Intl.ListFormat(locale, { style: 'short', type: 'unit' })
  const plural = new Intl.PluralRules(locale)
  const messages: Partial<Record<MessageKey, Message>> = LOCALES[locale].messages

  const t: Translate = (key, params) => {
    const translated = messages[key]
    const message: Message = translated ?? en[key]
    const rules = translated === undefined ? defaultPlural : plural
    const template = typeof message === 'string' ? message
      : message[rules.select(typeof params?.count === 'number' ? params.count : 0)] ?? message.other
    return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      if (!params || !Object.hasOwn(params, name)) return placeholder
      const value = params[name]
      if (typeof value === 'number') return numbers.format(value)
      return typeof value === 'string' ? value : ''
    })
  }

  function timeAgo(timestamp: number, now = Date.now()): string {
    const seconds = Math.trunc((timestamp - now) / 1000)
    const magnitude = Math.abs(seconds)
    if (magnitude < 60) return relative.format(seconds, 'second')
    if (magnitude < 3600) return relative.format(Math.trunc(seconds / 60), 'minute')
    if (magnitude < 86400) return relative.format(Math.trunc(seconds / 3600), 'hour')
    return relative.format(Math.trunc(seconds / 86400), 'day')
  }

  return {
    locale,
    t,
    number: (value: number) => numbers.format(value),
    date: (value: number | Date) => dates.format(value),
    dateTime: (value: number | Date) => dateTimes.format(value),
    time: (value: number | Date) => times.format(value),
    timeAgo,
    list: (values: readonly string[]) => list.format(values)
  }
}
