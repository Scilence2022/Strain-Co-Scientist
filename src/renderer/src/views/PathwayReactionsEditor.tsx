import { useI18n } from '../i18n'
import { useId, useRef, useState } from 'react'
import { MAX_PATHWAY_REACTIONS, type PathwayOption, type PathwayReaction } from '@shared/engineering'
import { pathwayReactionsSchema } from '@shared/validation'
import { Drawer } from '../components/Drawer'
import { IconPlus, IconTrash } from '../components/Icons'

type ReactionFields = { id: number; name: string; reactants: string; products: string; reversible: boolean }

export function PathwayReactionsEditor({ pathway, disabled, saveError, onSave, onClose }: {
  pathway: PathwayOption
  disabled: boolean
  saveError: string
  onSave: (reactions: PathwayReaction[]) => Promise<boolean>
  onClose: () => void
}): JSX.Element {
  const { t } = useI18n()
  const formId = useId()
  const [rows, setRows] = useState<ReactionFields[]>(() => pathway.reactions?.length
    ? pathway.reactions.map((reaction, id) => ({ ...reaction, id, reactants: reaction.reactants.join('\n'), products: reaction.products.join('\n') }))
    : [{ id: 0, name: '', reactants: '', products: '', reversible: false }])
  const nextId = useRef(rows.length)
  const [validationError, setValidationError] = useState('')
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const update = (id: number, change: Partial<Omit<ReactionFields, 'id'>>) =>
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...change } : row))
  const close = () => { if (!saving) onClose() }

  return (
    <Drawer title={t('reactions.editPathwayReactions')} subtitle={pathway.title} onClose={close}>
      <div className="drawer-body">
        <form className="pathway-reaction-form col gap-md" id={formId} onSubmit={async (event) => {
          event.preventDefault()
          if (disabled || saving) return
          const names = (value: string) => value.split('\n').map((name) => name.trim()).filter(Boolean)
          const parsed = pathwayReactionsSchema.safeParse(rows.map((row) => ({
            name: row.name, reactants: names(row.reactants), products: names(row.products), reversible: row.reversible
          })))
          setFailed(false)
          if (!parsed.success) {
            setValidationError(parsed.error.issues.map(({ path, message }) => t('reactions.validationIssue', { reaction: Number(path[0]) + 1, reactants: path[1], products: message })).join('. '))
            return
          }
          setValidationError('')
          setSaving(true)
          if (!await onSave(parsed.data)) {
            setFailed(true)
            setSaving(false)
          }
        }}>
          <p className="hint" id={`${formId}-participants`}>{t('reactions.enterOneMetabolitePerLineUse')}</p>
          {rows.map((row, index) => {
            const field = `${formId}-${row.id}`
            return (
              <fieldset className="card col gap-sm" key={row.id} disabled={disabled || saving}>
                <legend>{t('reactions.numberedReaction', { reaction: index + 1 })}</legend>
                <div className="field">
                  <label htmlFor={`${field}-name`}>{t('reactions.reactionName')}</label>
                  <input id={`${field}-name`} value={row.name} maxLength={160} required
                    onChange={(event) => update(row.id, { name: event.target.value })} />
                </div>
                <div className="grid grid-2">
                  <div className="field">
                    <label htmlFor={`${field}-reactants`}>{t('reactions.reactants')}</label>
                    <textarea id={`${field}-reactants`} value={row.reactants} rows={3} required aria-describedby={`${formId}-participants`}
                      onChange={(event) => update(row.id, { reactants: event.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor={`${field}-products`}>{t('reactions.products')}</label>
                    <textarea id={`${field}-products`} value={row.products} rows={3} required aria-describedby={`${formId}-participants`}
                      onChange={(event) => update(row.id, { products: event.target.value })} />
                  </div>
                </div>
                <div className="pathway-reaction-actions row wrap gap-sm">
                  <label className="checkbox-row">
                    <input type="checkbox" checked={row.reversible} onChange={(event) => update(row.id, { reversible: event.target.checked })} />{t('reactions.reversibleReaction')}</label>
                  <button className="btn btn-sm btn-ghost" type="button" aria-label={t('reactions.removeReaction', { reaction: index + 1 })}
                    onClick={() => setRows((current) => current.filter((entry) => entry.id !== row.id))}>
                    <IconTrash size={14} />{' '}{t('reactions.remove')}</button>
                </div>
              </fieldset>
            )
          })}
          <div>
            <button className="btn" type="button" disabled={disabled || saving || rows.length >= MAX_PATHWAY_REACTIONS}
              onClick={() => {
                const id = nextId.current++
                setRows((current) => [...current, { id, name: '', reactants: '', products: '', reversible: false }])
              }}><IconPlus />{' '}{t('reactions.addReaction')}</button>
          </div>
          {(validationError || (failed && saveError)) && <div className="form-error" role="alert">{validationError || saveError}</div>}
        </form>
      </div>
      <div className="drawer-footer">
        <button className="btn" type="button" onClick={close} disabled={saving}>{t('common.cancel')}</button>
        <button className="btn btn-primary" type="submit" form={formId} disabled={disabled || saving}>
          {saving ? t('common.saving') : t('reactions.saveReactions')}
        </button>
      </div>
    </Drawer>
  )
}
