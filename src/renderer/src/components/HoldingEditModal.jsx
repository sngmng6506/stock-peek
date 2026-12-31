import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { currencySymbol, displayName, examplePrice } from '../lib/format'
import { errorText } from '../lib/errors'
import ViewNotes from './ViewNotes'

function HoldingEditModal({ stock, onClose, onSave }) {
  const { t, lang } = useI18n()
  const holdingForm = useRef(null)
  const [quantity, setQuantity] = useState(stock.quantity != null ? String(stock.quantity) : '')
  const [avgPrice, setAvgPrice] = useState(stock.avgPrice != null ? String(stock.avgPrice) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  // null until the saved notes are read, so a failed read can never overwrite them.
  const [savedViews, setSavedViews] = useState(null)
  const [views, setViews] = useState([])

  useEffect(() => {
    let active = true
    window.api
      .getViews(stock.market, stock.symbol)
      .then((list) => {
        if (!active) return
        setSavedViews(list)
        setViews(list)
      })
      .catch((err) => active && setError(errorText(err, t)))
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stock.market, stock.symbol])

  const submit = async (holding) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (savedViews) {
        const list = await window.api.saveViews(stock.market, stock.symbol, views)
        // Keep the new ids: a retry after a failed holding save must not add versions twice.
        setSavedViews(list)
        setViews(list)
      }
      await onSave(holding)
      onClose()
    } catch (err) {
      setError(errorText(err, t))
      setBusy(false)
    }
  }

  const save = () => {
    if (holdingForm.current?.querySelector('input:invalid')) {
      setError(t('error.ERR_INVALID_HOLDING'))
      return
    }
    return submit({ quantity, avgPrice })
  }

  // Clears the numbers only; the memo stays.
  const clearHolding = () => submit({ quantity: undefined, avgPrice: undefined })

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-title">{t('holding.title')}</div>

        <div className="selected-stock">
          <span className="selected-name">{displayName(stock, lang)}</span>
          <span className="selected-meta">
            {stock.symbol} · {t(`market.${stock.market}`)}
          </span>
        </div>

        <div className="holding-form" ref={holdingForm}>
          <label>
            <span className="form-label">{t('holding.quantity')}</span>
            <input
              className="modal-input"
              type="number"
              step="any"
              min="0"
              placeholder={t('holding.qtyPlaceholder')}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              autoFocus
            />
          </label>
          <label>
            <span className="form-label">
              {t('holding.avgPrice')} ({currencySymbol(stock.market, lang)})
            </span>
            <input
              className="modal-input"
              type="number"
              step="any"
              min="0"
              placeholder={t('common.example', { v: examplePrice(stock.market) })}
              value={avgPrice}
              onChange={(e) => setAvgPrice(e.target.value)}
            />
          </label>
        </div>

        {savedViews && <ViewNotes versions={views} saved={savedViews} onChange={setViews} />}

        {error && <div className="modal-err">{error}</div>}

        <div className="modal-actions">
          <button type="button" onClick={clearHolding} disabled={busy}>
            {t('holding.clear')}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            {t('holding.cancel')}
          </button>
          <button type="button" onClick={save} disabled={busy} className="primary">
            {busy ? '...' : t('holding.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

export default HoldingEditModal
