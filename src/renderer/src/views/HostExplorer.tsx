import { useState } from 'react'
import { hostKey, type HostOption } from '@shared/engineering'
import { hostDisplayName, HOST_PRESETS } from '@shared/hosts'
import { IconCheck } from '../components/Icons'
import { References } from '../components/ui'

function organismKey(option: HostOption): string {
  return hostKey({ ...option.host, strainBackground: undefined })
}

function sourceLabel(option: HostOption): string {
  return option.source === 'model' ? 'Model suggestion' : 'Scientist entry'
}

function backgroundLabel(option: HostOption): string {
  return option.host.strainBackground?.trim() || 'Strain background unspecified'
}

export function HostExplorer({ hosts, selectedId, addedIds, disabled, onSelect }: {
  hosts: HostOption[]
  selectedId?: string
  addedIds?: string[]
  disabled: boolean
  onSelect: (optionId: string) => void
}): JSX.Element {
  const [previewId, setPreviewId] = useState<string>()
  const newIds = new Set(addedIds)
  const preview = hosts.find((option) => option.id === previewId) ??
    hosts.find((option) => option.id === selectedId) ?? hosts[0]
  if (!preview) return <></>

  const groups = new Map<string, HostOption[]>()
  for (const option of hosts) {
    const key = organismKey(option)
    const options = groups.get(key)
    if (options) options.push(option)
    else groups.set(key, [option])
  }

  const previewKey = organismKey(preview)
  const variants = groups.get(previewKey) ?? []
  const { host, citations } = preview
  const rationale = preview.rationale?.trim()
  const limitations = preview.limitations?.trim()
  const name = hostDisplayName(host.preset, host.customName)
  const preset = host.preset === 'custom' ? undefined : HOST_PRESETS[host.preset]
  const isSelected = preview.id === selectedId
  const notes = host.notes?.trim()

  return (
    <div className="host-explorer">
      <div className="host-workspace">
        <section className="host-directory" aria-labelledby="host-directory-heading">
          <header className="host-directory-heading row wrap gap-sm">
            <h3 id="host-directory-heading">Candidate hosts</h3>
            <span className="hint">{groups.size} {groups.size === 1 ? 'organism' : 'organisms'}</span>
          </header>
          <ul className="host-list">
            {Array.from(groups, ([key, options]) => {
              const selected = options.find((option) => option.id === selectedId)
              const latest = options.find((option) => newIds.has(option.id))
              const representative = selected ?? latest ?? options[0]
              const { preset, customName } = representative.host
              return (
                <li key={key}>
                  <button className="host-list-option" aria-current={previewKey === key ? 'true' : undefined}
                    aria-controls="host-preview" onClick={() => { if (previewKey !== key) setPreviewId(representative.id) }}>
                    <strong>{hostDisplayName(preset, customName)}</strong>
                    <span className="host-list-background hint">
                      {options.length > 1 ? `${options.length} options` : backgroundLabel(representative)}
                    </span>
                    {(selected || latest) && <span className="row wrap gap-sm">
                      {selected && <span className="host-is-selected"><IconCheck size={14} /> Selected</span>}
                      {latest && <span className="badge accent">New</span>}
                    </span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
        <section className="host-preview col gap-md" id="host-preview" aria-labelledby="host-preview-name">
          <header className="host-preview-heading">
            <div className="col gap-sm">
              <h3 id="host-preview-name">{name}</h3>
              {preset && <p className="muted">{preset.name} · {preset.lineage}</p>}
              <div className="row wrap gap-sm">
                <span className="badge">{sourceLabel(preview)}</span>
                {newIds.has(preview.id) && <span className="badge accent">New</span>}
              </div>
            </div>
            <button className={isSelected ? 'btn' : 'btn btn-primary'} disabled={disabled || isSelected}
              onClick={() => onSelect(preview.id)}>
              {isSelected && <IconCheck size={15} />}
              {isSelected ? 'Host selected' : 'Use this host'}
            </button>
          </header>
          {variants.length > 1 ? (
            <div className="host-background field">
              <label htmlFor="host-background-option">Strain background and source</label>
              <select id="host-background-option" value={preview.id} onChange={(event) => setPreviewId(event.target.value)}>
                {variants.map((option) => (
                  <option key={option.id} value={option.id}>
                    {backgroundLabel(option)} · {sourceLabel(option)}{option.id === selectedId ? ' · Selected' : ''}
                    {newIds.has(option.id) ? ' · New' : ''}
                  </option>
                ))}
              </select>
              <p className="prose">{backgroundLabel(preview)}</p>
            </div>
          ) : (
            <dl className="host-background">
              <dt>Strain background</dt>
              <dd className="prose">{backgroundLabel(preview)}</dd>
            </dl>
          )}
          <div className="host-assessment">
            <section className="col gap-sm">
              <h4>Fit for this project</h4>
              <p className="prose">{rationale || 'No rationale supplied.'}</p>
            </section>
            <section className="col gap-sm">
              <h4>Tradeoffs and evidence gaps</h4>
              <p className="prose">{limitations || 'No tradeoffs supplied.'}</p>
            </section>
          </div>
          {notes && notes !== rationale && <section className="col gap-sm">
            <h4>Host notes</h4>
            <p className="prose">{notes}</p>
          </section>}
          <footer className="host-preview-references" key={preview.id}>
            {citations?.length ? <References citations={citations} /> : <p className="hint">No references supplied.</p>}
          </footer>
        </section>
      </div>
    </div>
  )
}
