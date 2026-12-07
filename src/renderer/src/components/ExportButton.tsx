import { useI18n } from '../i18n'
import { useState } from 'react'

export function ExportButton({
  name,
  contents,
  label,
  csv = false,
  filters,
  disabled = false
}: {
  name: string
  contents: () => string
  label: string
  csv?: boolean
  filters?: { name: string; extensions: string[] }[]
  disabled?: boolean
}): JSX.Element {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const resolvedFilters = filters ?? [{ name: csv ? 'CSV' : 'Markdown', extensions: [csv ? 'csv' : 'md'] }]
  const exportFile = async () => {
    setBusy(true)
    setMessage('')
    try {
      const result = await window.api.exportFile({
        defaultName: name,
        contents: contents(),
        filters: resolvedFilters
      })
      if (result.ok) setMessage(t('export.exported'))
      else if (!result.cancelled) setMessage(result.message || t('common.exportFailed'))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="export-control">
      <button className="btn btn-sm" disabled={disabled || busy} onClick={() => void exportFile()}>
        {busy ? t('export.exporting') : label}
      </button>
      {message && (
        <span role="status" className="hint">
          {message}
        </span>
      )}
    </div>
  )
}
