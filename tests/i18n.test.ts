import { describe, expect, it } from 'vitest'
import { CHAT_BUILTIN_TOOLS, CHAT_TOOL_CATEGORIES } from '../src/shared/chat'
import { createI18n, LOCALES, resolveLocale, type MessageKey } from '../src/renderer/src/i18n/locale'
import { groundingText } from '../src/renderer/src/i18n/display'

describe('interface localization', () => {
  it('restores a supported saved language ahead of system preferences', () => {
    expect(resolveLocale(['en-US'], 'zh-CN')).toBe('zh-CN')
    expect(resolveLocale(['zh-Hans-CN'], 'en')).toBe('en')
  })

  it('matches regional variants in preference order and falls back to English', () => {
    expect(resolveLocale(['fr-CA', 'zh-Hans-CN', 'en-GB'], null)).toBe('zh-CN')
    expect(resolveLocale(['en-GB', 'zh-CN'], 'unsupported')).toBe('en')
    expect(resolveLocale(['fr-CA'], 'constructor')).toBe('en')
    expect(resolveLocale([], null)).toBe('en')
  })

  it('formats plural counts and relative time in the selected language', () => {
    const en = createI18n('en')
    const zh = createI18n('zh-CN')
    expect(en.t('sidebar.runningTasks', { count: 0 })).toBe('0 tasks running')
    expect(en.t('sidebar.runningTasks', { count: 1 })).toBe('1 task running')
    expect(zh.t('sidebar.runningTasks', { count: 2 })).toBe('2 个任务运行中')
    expect(zh.timeAgo(0, 60_000)).toBe('1分钟前')
  })

  it('treats project names as literal interpolation values', () => {
    const { t } = createI18n('zh-CN')
    expect(t('sidebar.researchRunning', { project: 'Project {project} <1>' }))
      .toBe('研究运行中（Project {project} <1>）')
  })

  it('describes the project knowledge that grounded an activity event', () => {
    const { t } = createI18n('en')
    expect(groundingText(t, { knowledgeEntries: 2, literaturePassages: 1 })).toBe('2 knowledge entries · 1 literature passage')
    expect(groundingText(t, { knowledgeEntries: 1 })).toBe('1 knowledge entry')
    expect(groundingText(t, { literaturePassages: 3 })).toBe('3 literature passages')
    expect(groundingText(t, { strategy: 'debate' })).toBe('')
    expect(groundingText(t, undefined)).toBe('')
    expect(groundingText(createI18n('zh-CN').t, { knowledgeEntries: 2, literaturePassages: 1 })).toBe('2 条知识条目 · 1 段文献片段')
  })

  it('keeps placeholders in every translation of a message', () => {
    const placeholders = (template: string) =>
      [...new Set(Array.from(template.matchAll(/\{(\w+)\}/g), (match) => match[1]))].sort()
    for (const [locale, { messages }] of Object.entries(LOCALES)) {
      for (const [key, english] of Object.entries(LOCALES.en.messages)) {
        const translated = messages[key as MessageKey]
        const expected = placeholders(typeof english === 'string' ? english : english.other)
        const templates = typeof translated === 'string' ? [translated] : Object.values(translated)
        for (const template of templates) expect(placeholders(template), `${locale}: ${key}`).toEqual(expected)
      }
    }
  })

  it('names every built-in chat tool in every language', () => {
    // The assistant settings build these keys dynamically, so a missing message is not caught by the type checker.
    const keys = [
      ...CHAT_TOOL_CATEGORIES.map((category) => `chat.toolCategory.${category}`),
      ...CHAT_BUILTIN_TOOLS.flatMap((tool) => [`chat.tool.${tool.name}.label`, `chat.tool.${tool.name}.desc`])
    ]
    for (const [locale, { messages }] of Object.entries(LOCALES)) {
      for (const key of keys) expect(messages[key as MessageKey], `${locale}: ${key}`).toBeTruthy()
    }
  })
})
