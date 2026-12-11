import type { DailyBar, Security } from '../api/types'
import { formatDecimalPrice } from '../lib/formatPrice'

interface BasicPriceSummaryProps {
  security: Security
  bars: DailyBar[]
}

function BasicPriceSummary({ security, bars }: BasicPriceSummaryProps) {
  // Bars are validated as strictly ascending by the API layer, so the last
  // element is always the most recent session -- no re-sorting here.
  const latestBar = bars.length > 0 ? bars[bars.length - 1] : undefined

  return (
    <section className="price-summary" aria-label={`Summary for ${security.symbol}`}>
      <h2>
        {security.symbol}
        <span className="price-summary__name">{security.name}</span>
      </h2>
      <dl className="price-summary__grid">
        <div>
          <dt>Exchange</dt>
          <dd>{security.exchange}</dd>
        </div>
        <div>
          <dt>Bars returned</dt>
          <dd>{bars.length}</dd>
        </div>
        {latestBar && (
          <>
            <div>
              <dt>Most recent session</dt>
              <dd>{latestBar.session_date}</dd>
            </div>
            <div>
              <dt>Latest close</dt>
              <dd>{formatDecimalPrice(latestBar.close)}</dd>
            </div>
            <div>
              <dt>Provider / feed</dt>
              <dd>
                {latestBar.data_provider} / {latestBar.feed}
              </dd>
            </div>
          </>
        )}
      </dl>
    </section>
  )
}

export default BasicPriceSummary
