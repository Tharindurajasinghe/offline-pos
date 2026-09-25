import { useState, useEffect, useRef } from 'react'
import JsBarcode from 'jsbarcode'
import { useApp } from '../context/AppContext'

// 6 standard label sizes
// ── POSITION FIX ── heightMm added: the real sticker height, used so each label
// occupies EXACTLY one sticker and never runs across the gap onto the next one.
const LABEL_SIZES = [
  { label: '1" × 1"  (25 × 25 mm) — Small',        width: 96,  height: 96,  barcodeH: 35, barcodeW: 1.0, fontSize: 9,  widthMm: 25,  heightMm: 25 },
  { label: '2" × 1"  (50 × 25 mm) — Standard',      width: 190, height: 96,  barcodeH: 45, barcodeW: 1.2, fontSize: 10, widthMm: 50,  heightMm: 25 },
  { label: '2" × 1.5" (50 × 38 mm) — Medium',       width: 190, height: 144, barcodeH: 55, barcodeW: 1.4, fontSize: 11, widthMm: 50,  heightMm: 38 },
  { label: '3" × 1"  (76 × 25 mm) — Wide Narrow',   width: 288, height: 96,  barcodeH: 45, barcodeW: 1.8, fontSize: 10, widthMm: 76,  heightMm: 25 },
  { label: '3" × 2"  (76 × 50 mm) — Large',         width: 288, height: 192, barcodeH: 65, barcodeW: 2.0, fontSize: 12, widthMm: 76,  heightMm: 50 },
  { label: '4" × 3"  (100 × 75 mm) — Extra Large',  width: 384, height: 288, barcodeH: 90, barcodeW: 2.5, fontSize: 13, widthMm: 100, heightMm: 75 },
]

// PNG is rendered at 203 DPI — the native resolution of thermal label printers,
// so the downloaded image is pixel-exact for the sticker and stays sharp.
// High-resolution export. 600 DPI (≈3× a 203 DPI thermal printer) keeps the
// bars perfectly crisp when the label software scales the image to the sticker.
const PNG_DPI = 600
const mmToPx = (mm) => Math.round(mm / 25.4 * PNG_DPI)
// Share of the label height given to the bars. The rest carries the two
// columns of large text (number/price on the left, shop/item on the right).
const BARCODE_HEIGHT_SHARE = 0.52

export default function Barcode() {
  const { formatCurrency } = useApp()
  const [products, setProducts] = useState([])
  const [selected, setSelected] = useState(null)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [sizeIndex, setSizeIndex] = useState(1) // default: 2"×1" Standard
  const [shopName, setShopName] = useState('')
  const [downloading, setDownloading] = useState(false)   // guards double-clicks while the PNG is generated
  const [exporting, setExporting] = useState(false)       // guards double-clicks on the CSV export
  const barcodeRef = useRef(null)

  useEffect(() => { loadProducts() }, [])

  // Load shop name from settings
  useEffect(() => {
    window.api.getSettings().then(r => {
      if (r.success) setShopName(r.data.shop_name || '')
    })
  }, [])

  useEffect(() => {
    if (selected && barcodeRef.current) {
      const size = LABEL_SIZES[sizeIndex]
      try {
        JsBarcode(barcodeRef.current, selected.barcode, {
          format: 'CODE128',
          width: size.barcodeW,
          height: size.barcodeH,
          displayValue: true,
          fontSize: size.fontSize,
          margin: 2,
          textMargin: 2
        })
        const svg = barcodeRef.current
        svg.removeAttribute('width')
        svg.removeAttribute('height')
        svg.style.width = '100%'
        svg.style.height = 'auto'
      } catch (e) {
        console.error('Barcode render error:', e)
      }
    }
  }, [selected, sizeIndex])

  const loadProducts = async () => {
    setLoading(true)
    const result = await window.api.getBarcodeProducts()
    if (result.success) setProducts(result.data)
    setLoading(false)
  }

  const filtered = products.filter(p =>
    p.product_name.toLowerCase().includes(search.toLowerCase()) ||
    p.product_code.includes(search) ||
    p.variant_name.toLowerCase().includes(search.toLowerCase())
  )

  // ── PNG DOWNLOAD ──
  // Draw the whole label (shop name, code, barcode, variant, price) onto a
  // canvas at 203 DPI and save it as a PNG. Replaces printing: the shop can
  // send this image straight to their label printer / design tool.
  const handleDownload = async () => {
    if (!selected) return
    if (downloading) return
    setDownloading(true)
    try {
      const size = LABEL_SIZES[sizeIndex]
      const W = mmToPx(size.widthMm)
      const H = mmToPx(size.heightMm)

      // ── LAYOUT ──
      // Barcode across the top at full width, then TWO COLUMNS of large text:
      //   left  : barcode number   /  price
      //   right : shop name        /  item (product) name
      const pad = Math.round(H * 0.035)
      const barcodeBoxH = Math.round(H * BARCODE_HEIGHT_SHARE)
      const textBoxH = H - barcodeBoxH - pad * 2
      const textRowH = textBoxH / 2                     // two text rows
      // Large text, as in the reference layout
      const fText = Math.max(10, Math.floor(textRowH * 0.86))

      // 1) render the bars only (the number is drawn as our own text below, so
      // the bars get the full band). Two passes: measure the module count, then
      // pick a module width that fills the label width.
      const boxW = W - pad * 2
      const probe = document.createElement('canvas')
      JsBarcode(probe, selected.barcode, {
        format: 'CODE128', width: 1, height: 10, displayValue: false, margin: 0
      })
      const moduleCount = probe.width || 1
      // CODE128 needs a QUIET ZONE of >=10 blank modules each side or scanners
      // fail to read it. Reserve that space when sizing the module width.
      const QUIET_MODULES = 10
      const moduleW = Math.max(1, Math.floor(boxW / (moduleCount + QUIET_MODULES * 2)))

      const bcCanvas = document.createElement('canvas')
      JsBarcode(bcCanvas, selected.barcode, {
        format: 'CODE128',
        width: moduleW,
        height: barcodeBoxH,
        displayValue: false,
        margin: moduleW * QUIET_MODULES
      })

      // 2) compose the label
      const canvas = document.createElement('canvas')
      canvas.width = W
      canvas.height = H
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, W, H)
      ctx.fillStyle = '#000'
      ctx.textBaseline = 'top'

      // ── BARCODE ── full width, top band. Scaling the width uniformly keeps
      // every bar's ratio correct, so the code stays valid.
      ctx.drawImage(bcCanvas, pad, pad, boxW, barcodeBoxH)

      // ── TEXT ── two columns under the bars
      const rowY1 = pad + barcodeBoxH
      const rowY2 = rowY1 + textRowH
      const colW = boxW / 2 - Math.round(pad * 0.5)     // keep the columns apart

      ctx.font = `${fText}px Arial`

      // left column — barcode number, then price
      ctx.textAlign = 'left'
      ctx.fillText(selected.barcode, pad, rowY1, colW)
      ctx.fillText(`Rs. ${parseFloat(selected.selling_price).toFixed(2)}`, pad, rowY2, colW)

      // right column — shop name, then item (product) name
      ctx.textAlign = 'right'
      if (shopName) ctx.fillText(shopName, W - pad, rowY1, colW)
      ctx.fillText(selected.product_name, W - pad, rowY2, colW)

      // 3) save as PNG
      const safe = (s) => String(s || '').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 40)
      const filename = `${safe(selected.product_code)}_${safe(selected.variant_name)}_${selected.barcode}.png`
      canvas.toBlob((blob) => {
        if (!blob) { setDownloading(false); return }
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        setDownloading(false)
      }, 'image/png')
    } catch (e) {
      console.error('Download error:', e)
      setDownloading(false)
    }
  }

  // ── CSV EXPORT ──
  // Barcode-label software (Bartender, NiceLabel, LabelJoy etc.) imports a
  // spreadsheet/CSV where EACH COLUMN becomes a variable, referenced in the
  // label template as {COLUMNNAME}. Headers are therefore capitalised and
  // space-free so they can be used directly: {SHOP} {PRODUCT} {CODE}
  // {VARIANT} {BARCODE} {PRICE}.
  const handleDownloadCSV = () => {
    if (exporting) return
    setExporting(true)
    try {
      // Export every product currently listed (respects the search filter),
      // so a whole batch of labels can be printed in one run.
      const rows = filtered.length > 0 ? filtered : products
      if (rows.length === 0) { setExporting(false); return }

      // Quote a field for CSV (escape embedded quotes, wrap if needed)
      const q = (val) => {
        const s = String(val ?? '')
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
      }

      const headers = ['SHOP', 'PRODUCT', 'CODE', 'VARIANT', 'BARCODE', 'PRICE']
      const lines = [headers.join(',')]
      for (const p of rows) {
        lines.push([
          q(shopName),
          q(p.product_name),
          q(p.product_code),
          q(p.variant_name),
          q(p.barcode),
          q(parseFloat(p.selling_price).toFixed(2))   // plain number, no "Rs."
        ].join(','))
      }

      // BOM so Excel opens UTF-8 (Sinhala names) correctly
      const csv = '\uFEFF' + lines.join('\r\n') + '\r\n'
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'barcodes.csv'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      console.error('CSV export error:', e)
    }
    setExporting(false)
  }

  const size = LABEL_SIZES[sizeIndex]

  return (
    <div className="page-content">
      <div style={styles.grid}>

        {/* Left — product list */}
        <div className="card card-body">
          <h2 style={{ fontSize: '20px', fontWeight: '700', marginBottom: '16px' }}>
            🔖 Barcode Print
          </h2>

          <input
            className="input"
            placeholder="Search product..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ marginBottom: '12px' }}
          />

          {loading ? (
            <div className="spinner" />
          ) : (
            <div style={styles.productList}>
              {filtered.length === 0 ? (
                <p style={{ color: '#9ca3af', textAlign: 'center', padding: '20px' }}>
                  No products with barcodes found
                </p>
              ) : (
                filtered.map((p, i) => (
                  <button
                    key={i}
                    style={{
                      ...styles.productItem,
                      ...(selected?.variant_id === p.variant_id ? styles.productItemActive : {})
                    }}
                    onClick={() => setSelected(p)}
                  >
                    <div>
                      <div style={{ fontWeight: '600', fontSize: '13px' }}>
                        [{p.product_code}] {p.product_name}
                      </div>
                      <div style={{ fontSize: '11px', color: '#6b7280' }}>
                        {p.variant_name} · {p.barcode}
                      </div>
                    </div>
                    <span style={{ color: '#16a34a', fontWeight: '700', fontSize: '13px' }}>
                      Rs.{parseFloat(p.selling_price).toFixed(2)}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Right — preview & print */}
        <div className="card card-body">
          <h2 style={{ fontSize: '20px', fontWeight: '700', marginBottom: '16px' }}>
            Preview & Print
          </h2>

          {!selected ? (
            <div style={styles.empty}>
              <span style={{ fontSize: '40px' }}>🔖</span>
              <p style={{ color: '#9ca3af', marginTop: '12px' }}>Select a product to preview barcode</p>
            </div>
          ) : (
            <div>
              {/* Label preview */}
              <div style={{ textAlign: 'center', marginBottom: '16px' }}>
                <div style={{
                  ...styles.labelPreview,
                  width: Math.min(size.width, 280) + 'px'
                }}>
                  {shopName && (
                    <div style={{ fontSize: size.fontSize - 1 + 'px', color: '#555', marginBottom: '2px' }}>
                      {shopName}
                    </div>
                  )}
                  <div style={{ fontSize: size.fontSize + 'px', fontWeight: '700', marginBottom: '4px' }}>
                    {selected.product_code}
                  </div>
                  <svg ref={barcodeRef} style={{ width: '100%', height: 'auto', display: 'block' }} />
                  <div style={{ fontSize: size.fontSize - 1 + 'px', color: '#374151', marginTop: '4px' }}>
                    {selected.variant_name}
                  </div>
                  <div style={{ fontSize: size.fontSize + 1 + 'px', fontWeight: '700', color: '#16a34a' }}>
                    Rs. {parseFloat(selected.selling_price).toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Label size selector */}
              <div className="form-group">
                <label className="form-label">Label Size</label>
                <select
                  className="input"
                  value={sizeIndex}
                  onChange={e => setSizeIndex(parseInt(e.target.value))}
                >
                  {LABEL_SIZES.map((s, i) => (
                    <option key={i} value={i}>{s.label}</option>
                  ))}
                </select>
              </div>

              {/* Product info */}
              <div style={styles.infoBox}>
                <div style={styles.infoRow}>
                  <span style={styles.infoLabel}>Shop:</span>
                  <span>{shopName || '—'}</span>
                </div>
                <div style={styles.infoRow}>
                  <span style={styles.infoLabel}>Product:</span>
                  <span>{selected.product_name}</span>
                </div>
                <div style={styles.infoRow}>
                  <span style={styles.infoLabel}>Variant:</span>
                  <span>{selected.variant_name}</span>
                </div>
                <div style={styles.infoRow}>
                  <span style={styles.infoLabel}>Barcode:</span>
                  <span style={{ fontFamily: 'monospace' }}>{selected.barcode}</span>
                </div>
                <div style={styles.infoRow}>
                  <span style={styles.infoLabel}>Price:</span>
                  <span style={{ color: '#16a34a', fontWeight: '700' }}>
                    Rs. {parseFloat(selected.selling_price).toFixed(2)}
                  </span>
                </div>
              </div>

              <button
                className="btn btn-primary btn-block btn-lg"
                onClick={handleDownload}
                disabled={downloading}
                style={{ marginTop: '16px' }}
              >
                {downloading ? 'Preparing...' : '⬇️ Download Barcode (PNG)'}
              </button>

              {/* ── CSV EXPORT ── for barcode-label printing software */}
              <button
                className="btn btn-outline btn-block"
                onClick={handleDownloadCSV}
                disabled={exporting}
                style={{ marginTop: '10px' }}
              >
                {exporting ? 'Preparing...' : '📄 Download CSV (for label software)'}
              </button>
              <p className="form-hint" style={{ marginTop: '6px' }}>
                Exports the listed products as a spreadsheet. In your label software use
                the column names as variables: {'{SHOP}'} {'{PRODUCT}'} {'{CODE}'} {'{VARIANT}'} {'{BARCODE}'} {'{PRICE}'}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const styles = {
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' },
  productList: { display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '550px', overflowY: 'auto' },
  productItem: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '10px 12px', border: '1px solid #e5e7eb', borderRadius: '8px',
    background: '#fff', cursor: 'pointer', textAlign: 'left', width: '100%'
  },
  productItemActive: { border: '1px solid #16a34a', background: '#f0fdf4' },
  empty: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', padding: '60px', color: '#9ca3af'
  },
  labelPreview: {
    border: '2px dashed #d1d5db', borderRadius: '8px',
    padding: '12px', textAlign: 'center', background: '#fff',
    display: 'inline-block', margin: '0 auto'
  },
  infoBox: {
    background: '#f9fafb', borderRadius: '8px',
    padding: '14px', marginTop: '12px',
    display: 'flex', flexDirection: 'column', gap: '6px'
  },
  infoRow: { display: 'flex', gap: '10px', fontSize: '13px' },
  infoLabel: { minWidth: '70px', color: '#6b7280', fontWeight: '500' }
}