export type Message = string | ({ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>)
