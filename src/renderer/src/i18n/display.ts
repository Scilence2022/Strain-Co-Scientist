import type { ActivityEvent, ExperimentalResult, HostContext, ModelRef, ProviderAccountConfig, StrainDesign } from '@shared/domain'
import { hostDisplayName } from '@shared/hosts'
import { getProvider } from '@shared/providers'
import { quantifiedPrediction } from '@shared/workbench'
import type { Locale, MessageKey, Translate } from './locale'

export function apiKeyProfileLabel(t: Translate, account?: ProviderAccountConfig, profileId?: string): string {
  if (profileId === undefined) return t('providers.defaultApiKey')
  const profile = account?.profiles?.[profileId]
  return profile ? profile.name.trim() || t('providers.unnamedApiKey') : t('providers.missingApiKeyProfile')
}

export function modelProviderLabel(t: Translate, ref: ModelRef, account?: ProviderAccountConfig): string {
  const provider = getProvider(ref.provider)?.label ?? ref.provider
  return ref.profileId || Object.keys(account?.profiles ?? {}).length
    ? `${provider} · ${apiKeyProfileLabel(t, account, ref.profileId)}`
    : provider
}

export const CULTURE_MODE_KEYS = {
  Microplate: 'projects.microplate',
  'Shake flask': 'projects.shakeFlask',
  'Batch bioreactor': 'projects.batchBioreactor',
  'Fed-batch bioreactor': 'projects.fedBatchBioreactor',
  'Continuous culture': 'projects.continuousCulture',
  Other: 'projects.other'
} as const satisfies Record<string, MessageKey>

export function cultureModeLabel(t: Translate, value: string): string {
  return Object.hasOwn(CULTURE_MODE_KEYS, value) ? t(CULTURE_MODE_KEYS[value as keyof typeof CULTURE_MODE_KEYS]) : value
}

export function hostName(t: Translate, host: HostContext): string {
  if (host.preset === 'agnostic') return t('host.agnostic')
  if (host.preset === 'custom') return host.customName?.trim() || t('host.custom')
  return hostDisplayName(host.preset, host.customName)
}

export function hostLabel(t: Translate, host: HostContext): string {
  return [hostName(t, host), host.strainBackground].filter(Boolean).join(' · ')
}

/** How much project knowledge an agent task was grounded in, when any was injected. */
export function groundingText(t: Translate, meta: ActivityEvent['meta'] | undefined): string {
  const entries = Number(meta?.knowledgeEntries) || 0
  const passages = Number(meta?.literaturePassages) || 0
  return [
    entries ? t('activity.knowledgeEntries', { count: entries }) : '',
    passages ? t('activity.literaturePassages', { count: passages }) : ''
  ].filter(Boolean).join(' · ')
}

export function predictionText(t: Translate, locale: Locale, number: (value: number) => string, design: StrainDesign): string {
  const prediction = quantifiedPrediction(design)
  if (!prediction) return t('prediction.unspecified')
  return t('prediction.change', {
    change: `${prediction.sign}${number(prediction.percent)}%`,
    metric: t(`metric.${prediction.metric}`).toLocaleLowerCase(locale)
  })
}

export function resultScopeText(t: Translate, result: ExperimentalResult, design?: StrainDesign): string {
  if (!result.targetId) return t('notebook.wholeDesign')
  const target = design?.metabolicTargets?.find(({ id }) => id === result.targetId)
  return target
    ? t('results.categorizedTargetScope', { target: target.name, category: t(`target.${target.category}`) })
    : t('results.targetScope', { target: result.targetId })
}
