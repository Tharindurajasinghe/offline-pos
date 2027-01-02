import { useState, useEffect, useRef } from 'react'
import { useAuth } from '../context/AuthContext'
import { useApp } from '../context/AppContext'
import LowStockAlert from '../components/LowStockAlert'
import ExpiryWarning from '../components/ExpiryWarning'

// ── STOCK DISPLAY ── same rounding rule used across the app — display only,
// rounds fractional-unit stock (kg, g, m, etc.) to at most 3 decimals and
// trims trailing zeros so a whole number still shows as "6", not "6.000".
function formatQty(val) {
  const n = parseFloat(val)
  if (isNaN(n)) return val
  return parseFloat(n.toFixed(3)).toString()
}
import TodaySalesModal from '../components/TodaySalesModal'
import Validator from '../utils/validator'
import DateTime from '../utils/dateTime'
import { useNavigate } from 'react-router-dom'
import { printBill } from '../utils/printBill'
import CustomerBillModal from '../components/CustomerBillModal'

export default function Billing() {
  const { user } = useAuth()
  const { formatCurrency, refreshTodayTotal, refreshAlerts } = useApp()
  const navigate = useNavigate()

  // Search
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [showDropdown, setShowDropdown] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(0)   // ── KEYBOARD NAV ──
  const dropRowRefs = useRef([])   // ── KEYBOARD NAV ── for scrolling the highlighted row into view

  // Active product in right panel
  const [activeProduct, setActiveProduct] = useState(null)
  // activeProduct = { productId, productCode, productName, variants, selectedVariantId, qty, editedPrice, isPriceEdited }

  // Cart
  const [cart, setCart] = useState([])
  const [customerName, setCustomerName] = useState('')
  const [cashPaid, setCashPaid] = useState('')
  const [isWholesale, setIsWholesale] = useState(false)   // ── WHOLESALE ──
  const [billPaperSize, setBillPaperSize] = useState('80mm')   // ── PRINT SIZE ── '80mm' | 'A4'
  const [billDiscount, setBillDiscount] = useState('')          // ── BILL DISCOUNT ── percent 1-99
  const [quickSale, setQuickSale] = useState([])           // ── QUICK SALE ──

  // UI
  const [showTodaySales, setShowTodaySales] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState([])
  const [successMsg, setSuccessMsg] = useState('')
  const [clock, setClock] = useState(DateTime.getLiveClock())
  const [showCustomerBill, setShowCustomerBill] = useState(false)
  const [showOrderModal, setShowOrderModal] = useState(false)   // ── ORDERS ──
  const [showQuickAdd, setShowQuickAdd] = useState(false)       // ── QUICK ADD ──

  const searchRef = useRef(null)
  const cartAreaRef = useRef(null)          // ── CART AUTO-SCROLL ──
  // ── SCAN GUARD ── prevents the same barcode being processed twice in a
  // rapid burst, and blocks a new scan from interleaving mid-lookup.
  const scanBusyRef = useRef(false)
  const lastScanRef = useRef({ code: '', at: 0 })
  const SCAN_COOLDOWN_MS = 400   // ignore an identical re-scan within this window
  // ── SCAN DEBOUNCE ── wait for the barcode to fully settle before processing,
  // so a mid-scan prefix (e.g. from a USB HID stall) can't match a shorter
  // product barcode and auto-add the wrong item. A real scanner delivers all
  // digits within ~50ms; this waits a touch longer for the value to stop changing.
  const scanTimerRef = useRef(null)
  const SCAN_DEBOUNCE_MS = 120
  const prevCartLenRef = useRef(0)
  const qtyRef = useRef(null)
  const cashRef = useRef(null)

  useEffect(() => { focusSearch(); loadQuickSale() }, [])   // ── QUICK SALE ──
  // ── CART DRAFT ── load once userId is available. AuthContext can resolve
  // AFTER mount, so we depend on user?.userId (not []) and guard so it only
  // restores a single time per session.
  const draftLoadedRef = useRef(false)
  useEffect(() => {
    if (user?.userId && !draftLoadedRef.current) {
      draftLoadedRef.current = true
      loadCartDraft()
    }
  }, [user?.userId])
  useEffect(() => {
    const i = setInterval(() => setClock(DateTime.getLiveClock()), 1000)
    return () => clearInterval(i)
  }, [])
  useEffect(() => {
    if (user?.userId !== undefined) saveCartDraft()
  }, [cart, customerName, isWholesale, billDiscount])

  // ── CART AUTO-SCROLL ── when a new item is added, scroll the cart list to
  // the bottom so the latest item is always visible without manual scrolling.
  useEffect(() => {
    if (cart.length > prevCartLenRef.current) {
      const el = cartAreaRef.current
      if (el) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight })
    }
    prevCartLenRef.current = cart.length
  }, [cart.length])

  // When activeProduct is set focus qty field
  useEffect(() => {
    if (activeProduct) focusQty()
  }, [activeProduct?.productId, activeProduct?.selectedVariantId])

  const focusSearch = () => setTimeout(() => {
    searchRef.current?.focus()
    searchRef.current?.select()
  }, 60)

  const focusQty = () => setTimeout(() => {
    qtyRef.current?.focus()
    qtyRef.current?.select()
  }, 60)

  const loadCartDraft = async () => {
    if (!user?.userId) return
    const result = await window.api.getCartDraft(user.userId)
    if (result.success && result.data) {
      setCart(result.data.cart || [])
      setCustomerName(result.data.customerName || '')
      // ── CART DRAFT ── restore the in-progress bill's pricing mode + discount
      if (result.data.isWholesale !== undefined) setIsWholesale(!!result.data.isWholesale)
      if (result.data.billDiscount !== undefined && result.data.billDiscount !== null) {
        setBillDiscount(String(result.data.billDiscount))
      }
    }
  }

  const saveCartDraft = async () => {
    if (!user?.userId) return
    await window.api.saveCartDraft({
      userId: user.userId, cart, customerName,
      isWholesale, billDiscount   // ── CART DRAFT ──
    })
  }

  // ── Search ──────────────────────────────────────────────────────────────────
  const handleSearchChange = async (e) => {
    const q = e.target.value
    setSearchQuery(q)
    if (!q.trim()) {
      if (scanTimerRef.current) { clearTimeout(scanTimerRef.current); scanTimerRef.current = null }
      setSearchResults([]); setShowDropdown(false); return
    }

    const scan = q.trim()
    const isScaleScan = /^\d{11}$/.test(scan)
    const isBarcodeScan = isScaleScan || /^\d{6,}$/.test(scan) || /^POS\d+$/i.test(scan)

    // ── SCAN DEBOUNCE ── For barcode-shaped input, DON'T process on this
    // keystroke. Reset a short timer instead; only when the value stops
    // changing (scanner finished) do we look it up. This prevents a mid-scan
    // prefix from matching a different, shorter barcode and adding the wrong
    // product — the exact USB-HID-stall race. Typed name searches are handled
    // immediately below (no debounce needed).
    if (isBarcodeScan) {
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current)
      scanTimerRef.current = setTimeout(() => {
        scanTimerRef.current = null
        processBarcodeScan(scan)
      }, SCAN_DEBOUNCE_MS)
      return
    }

    // ── TEXT SEARCH ── (name / short code) → suggestions only, never auto-add.
    const result = await window.api.searchProduct(scan)
    if (!result.success) return
    // ignore a stale result if the field changed while awaiting
    if (!searchRef.current || searchRef.current.value.trim() !== scan) return

    const data = result.data
    setSearchResults(data)
    setHighlightedIndex(0)
    setShowDropdown(data.length > 0)
  }

  // ── BARCODE PROCESSING ── runs only after the scan value has settled.
  const processBarcodeScan = async (scan) => {
    // Only act if the box STILL holds exactly this value (nothing typed since).
    if (!searchRef.current || searchRef.current.value.trim() !== scan) return

    // ── SCAN GUARD 1 ── ignore an identical barcode re-fired within cooldown
    const now = Date.now()
    if (lastScanRef.current.code === scan && (now - lastScanRef.current.at) < SCAN_COOLDOWN_MS) return
    // ── SCAN GUARD 2 ── one scan at a time
    if (scanBusyRef.current) return
    scanBusyRef.current = true
    try {
      const isScaleScan = /^\d{11}$/.test(scan)
      // CASE 4: scale barcode (Kg) → identify by first 6, qty from last 5
      if (isScaleScan) {
        const code6 = scan.slice(0, 6)
        const weight = parseInt(scan.slice(6, 11), 10) / 1000
        const rScale = await window.api.findByScaleCode(code6)
        if (!searchRef.current || searchRef.current.value.trim() !== scan) return
        if (rScale.success && rScale.data && weight > 0) {
          lastScanRef.current = { code: scan, at: Date.now() }
          instantAddToCart(rScale.data, weight)
          return
        }
      }
      // CASES 1 & 3: normal / system barcode → qty 1
      const rBarcode = await window.api.findByBarcode(scan)
      if (!searchRef.current || searchRef.current.value.trim() !== scan) return
      if (rBarcode.success && rBarcode.data) {
        lastScanRef.current = { code: scan, at: Date.now() }
        instantAddToCart(rBarcode.data)
        return
      }
      // CASE 2: unknown barcode → add nothing; show suggestions instead
      const result = await window.api.searchProduct(scan)
      if (!searchRef.current || searchRef.current.value.trim() !== scan) return
      if (result.success) {
        setSearchResults(result.data)
        setHighlightedIndex(0)
        setShowDropdown(result.data.length > 0)
      }
    } finally {
      scanBusyRef.current = false
    }
  }

  const handleSearchKeyDown = (e) => {
    if (e.key === 'ArrowDown' && showDropdown && searchResults.length > 0) {
      e.preventDefault()
      setHighlightedIndex(prev => {
        const next = Math.min(prev + 1, searchResults.length - 1)
        scrollHighlightedIntoView(next)
        return next
      })
      return
    }
    if (e.key === 'ArrowUp' && showDropdown && searchResults.length > 0) {
      e.preventDefault()
      setHighlightedIndex(prev => {
        const next = Math.max(prev - 1, 0)
        scrollHighlightedIntoView(next)
        return next
      })
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      // ── SCAN DEBOUNCE ── if a barcode is mid-debounce (scanner ended with
      // Enter), flush it now so there's no wait.
      if (scanTimerRef.current) {
        clearTimeout(scanTimerRef.current)
        scanTimerRef.current = null
        const val = searchRef.current ? searchRef.current.value.trim() : ''
        if (val) processBarcodeScan(val)
        return
      }
      if (searchResults.length === 0) return
      // ── KEYBOARD NAV ── use whichever row is highlighted (arrow-selected),
      // falling back to the first result if none was navigated to yet.
      const idx = Math.min(Math.max(highlightedIndex, 0), searchResults.length - 1)
      showInRightPanel(searchResults[idx], searchResults)
      return
    }
    if (e.key === 'Escape') {
      setShowDropdown(false)
      setSearchQuery('')
      setSearchResults([])
      setActiveProduct(null)
      focusSearch()
    }
  }

  // ── KEYBOARD NAV ── keep the highlighted dropdown row visible while
  // arrowing past the edge of the scrollable list
  const scrollHighlightedIntoView = (idx) => {
    requestAnimationFrame(() => {
      dropRowRefs.current[idx]?.scrollIntoView({ block: 'nearest' })
    })
  }

  // Show product in right panel (not in cart yet)
  const showInRightPanel = (row, allResults) => {
    const variants = (allResults || searchResults).filter(
      r => r.product_code === row.product_code
    )
    setActiveProduct({
      productId: row.id,
      productCode: row.product_code,
      productName: row.product_name,
      variants,
      selectedVariantId: row.variant_id,
      qty: 1,
      editedPrice: '',
      isPriceEdited: false
    })
    setSearchQuery('')
    setSearchResults([])
    setShowDropdown(false)
    setErrors([])
  }

  // Instant add (barcode scan) — directly to cart, no right panel.
  // qty defaults to 1; a scale barcode passes the weighed quantity.
  const instantAddToCart = (row, qty = 1) => {
    const base = basePriceOf(row)   // ── WHOLESALE ──
    const item = makeCartItem(
      row.id, row.product_code, row.product_name,
      row.variant_id, row.variant_name, row.unit,
      row.stock, row.buying_price, base,
      qty, base, false,
      row.selling_price, row.wholesale_price,
      row.normal_price   // ── NORMAL PRICE ──
    )
    if (item) {
      doAddToCart(item)
      setSearchQuery('')
      setSearchResults([])
      setShowDropdown(false)
      setActiveProduct(null)
      focusSearch()
    }
  }

  // ── QUICK SALE ──────────────────────────────────────────────────────────
  const loadQuickSale = async () => {
    // If preload.js wasn't reloaded, these APIs won't exist. Fail loudly.
    if (!window.api?.getQuickSale) {
      console.error('Quick Sale API missing — preload.js not loaded. Restart Electron.')
      return
    }
    try {
      const r = await window.api.getQuickSale()
      if (r.success) setQuickSale(r.data)
      else console.error('getQuickSale failed:', r.message)
    } catch (err) {
      console.error('getQuickSale error:', err)
    }
  }

  // Pin a searched product to Quick Sale (⚡ button or right-click)
  const handleAddToQuickSale = async (row) => {
    if (!window.api?.addQuickSale) {
      setErrors(['Quick Sale is not available. Close the app completely and restart it.'])
      setTimeout(() => setErrors([]), 5000)
      return
    }
    if (!row?.variant_id) {
      setErrors(['Could not read the product variant.'])
      setTimeout(() => setErrors([]), 3000)
      return
    }
    try {
      const r = await window.api.addQuickSale(row.variant_id)
      if (r.success) {
        await loadQuickSale()
        setSuccessMsg(`⚡ Added to Quick Sale: ${row.product_name} — ${row.variant_name}`)
        setTimeout(() => setSuccessMsg(''), 2500)
      } else {
        setErrors([r.message])
        setTimeout(() => setErrors([]), 3000)
      }
    } catch (err) {
      setErrors(['Quick Sale error: ' + err.message])
      setTimeout(() => setErrors([]), 4000)
    }
  }

  const handleRemoveQuickSale = async (variantId) => {
    if (!window.api?.removeQuickSale) return
    try {
      const r = await window.api.removeQuickSale(variantId)
      if (r.success) await loadQuickSale()
    } catch (err) {
      console.error('removeQuickSale error:', err)
    }
  }

  // Is this variant already pinned? (used to show the ⚡ button state)
  const isPinned = (variantId) => quickSale.some(q => q.variant_id === variantId)

  // One tap on a card = open it in the same qty/price panel used by search,
  // so the cashier confirms quantity (and can edit price) before it's added
  // to the cart — same flow as picking a product from search.
  const handleQuickSaleClick = (row) => {
    if (row.stock <= 0) {
      setErrors([`${row.product_name} — ${row.variant_name} is out of stock`])
      setTimeout(() => setErrors([]), 3000)
      return
    }
    // Quick Sale only ever has ONE variant per card, so the panel's variant
    // list is just this row itself (showInRightPanel filters by product_code
    // from whatever list it's given).
    showInRightPanel(row, [row])
  }

  // ── WHOLESALE ──
  // Base price for a variant row. In wholesale mode we use wholesale_price,
  // but fall back to the retail price when no wholesale price has been set
  // (0 / null), so a bill can never be created at price 0.
  const basePriceOf = (row, wholesaleMode = isWholesale) => {
    const retail = parseFloat(row.selling_price) || 0
    const ws = parseFloat(row.wholesale_price) || 0
    return wholesaleMode && ws > 0 ? ws : retail
  }

  // Toggle the WHOLE bill between retail and wholesale pricing.
  // Re-prices every item already in the cart and clears manual price edits,
  // so the toggle is the single source of truth for the bill's pricing.
  const toggleWholesale = (checked) => {
    setIsWholesale(checked)
    setErrors([])

    const missing = []
    setCart(prev => prev.map(c => {
      const ws = parseFloat(c.wholesalePrice) || 0
      const retail = parseFloat(c.retailPrice) || 0
      if (checked && ws <= 0) missing.push(`${c.productName} — ${c.variantName}`)
      const base = checked && ws > 0 ? ws : retail
      return {
        ...c,
        originalPrice: base,
        soldPrice: base,
        isPriceEdited: false,
        discountAmount: 0,
        lineTotal: base * c.qty
      }
    }))

    if (checked && missing.length > 0) {
      setErrors([
        `No wholesale price set for: ${missing.join(', ')}. Retail price used for these items.`
      ])
    }
    focusSearch()   // ── keep search focused after every action ──
  }

  // Get currently selected variant from active product
  const getActiveVariant = () => {
    if (!activeProduct) return null
    return activeProduct.variants.find(
      v => v.variant_id === activeProduct.selectedVariantId
    ) || activeProduct.variants[0]
  }

  // Confirm active product → add to cart
  const confirmAddToCart = () => {
    if (!activeProduct) return
    setErrors([])
    const variant = getActiveVariant()
    if (!variant) return

    if (!activeProduct.qty || activeProduct.qty <= 0) {
  setErrors(['Quantity must be greater than 0'])
  return
}

    // ── WHOLESALE ── base price respects the wholesale toggle
    const base = basePriceOf(variant)
    const price = activeProduct.isPriceEdited
      ? parseFloat(activeProduct.editedPrice)
      : base

    // Validate price edit
    if (activeProduct.isPriceEdited) {
      const check = Validator.validatePriceEdit(activeProduct.editedPrice, variant.buying_price)
      if (!check.valid) { setErrors([check.message]); return }
    }

    // Check stock
    const existingQty = cart
      .filter(c => c.variantId === variant.variant_id)
      .reduce((s, c) => s + c.qty, 0)

    if (existingQty + activeProduct.qty > variant.stock) {
      setErrors([`Insufficient stock for ${variant.variant_name}. Available: ${formatQty(variant.stock - existingQty)}`])
      return
    }

    const item = makeCartItem(
      activeProduct.productId, activeProduct.productCode, activeProduct.productName,
      variant.variant_id, variant.variant_name, variant.unit,
      variant.stock, variant.buying_price, base,
      activeProduct.qty, price, activeProduct.isPriceEdited,
      variant.selling_price, variant.wholesale_price,
      variant.normal_price   // ── NORMAL PRICE ──
    )

    doAddToCart(item)
    setActiveProduct(null)
    setErrors([])
    focusSearch()
  }

  const makeCartItem = (
    productId, productCode, productName,
    variantId, variantName, unit,
    stock, buyingPrice, originalPrice,
    qty, soldPrice, isPriceEdited,
    retailPrice, wholesalePrice,   // ── WHOLESALE ── kept so the toggle can re-price
    normalPrice                    // ── NORMAL PRICE ── for the bill + "you saved"
  ) => ({
    cartId: Date.now() + Math.random(),
    productId, productCode, productName,
    variantId, variantName, unit,
    stock, buyingPrice, originalPrice,
    qty, soldPrice, isPriceEdited,
    retailPrice: parseFloat(retailPrice) || 0,
    wholesalePrice: parseFloat(wholesalePrice) || 0,
    normalPrice: parseFloat(normalPrice) || 0,   // ── NORMAL PRICE ──
    discountAmount: (originalPrice - soldPrice) * qty,
    lineTotal: soldPrice * qty
  })

  const doAddToCart = (item) => {
    setCart(prev => {
      const existing = prev.find(
        c => c.variantId === item.variantId &&
             !item.isPriceEdited && !c.isPriceEdited
      )
      if (existing) {
        return prev.map(c =>
          c.cartId === existing.cartId
            ? { ...c, qty: c.qty + item.qty, lineTotal: c.soldPrice * (c.qty + item.qty), discountAmount: (c.originalPrice - c.soldPrice) * (c.qty + item.qty) }
            : c
        )
      }
      return [...prev, item]
    })
  }

  // Qty field Enter key → confirm add to cart
  const handleQtyKeyDown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); confirmAddToCart() }
  }

  // Update active product fields
  const updateActive = (field, value) => {
    setActiveProduct(prev => prev ? { ...prev, [field]: value } : prev)
  }

  // ── Cart operations ──────────────────────────────────────────────────────────
  const removeFromCart = (cartId) => {
    setCart(prev => prev.filter(c => c.cartId !== cartId))
    focusSearch()   // ── keep search focused after every action ──
  }

  const updateCartQty = (cartId, newQty) => {
    if (newQty <= 0) { removeFromCart(cartId); return }
    setCart(prev => prev.map(c =>
      c.cartId === cartId
        ? { ...c, qty: newQty, lineTotal: c.soldPrice * newQty, discountAmount: (c.originalPrice - c.soldPrice) * newQty }
        : c
    ))
  }

  const updateCartPrice = (cartId, newPrice) => {
    const price = parseFloat(newPrice)
    if (isNaN(price) || price <= 0) return
    setCart(prev => prev.map(c =>
      c.cartId === cartId
        ? { ...c, soldPrice: price, isPriceEdited: price !== c.originalPrice, lineTotal: price * c.qty, discountAmount: (c.originalPrice - price) * c.qty }
        : c
    ))
  }

  // ── PER-ITEM WHOLESALE ── toggle a single cart line between retail and
  // wholesale price. Uses the variant's wholesale_price (falls back to retail
  // if none set). Priced like any other line, so it flows into billing and
  // summary profit normally (sold_price + snapshot cost).
  const toggleItemWholesale = (cartId) => {
    setCart(prev => prev.map(c => {
      if (c.cartId !== cartId) return c
      const goingWholesale = !c.isWholesaleItem
      const ws = c.wholesalePrice > 0 ? c.wholesalePrice : c.retailPrice
      const newBase = goingWholesale ? ws : c.retailPrice
      return {
        ...c,
        isWholesaleItem: goingWholesale,
        originalPrice: newBase,
        soldPrice: newBase,          // reset any manual edit to the new base
        isPriceEdited: false,
        discountAmount: 0,
        lineTotal: newBase * c.qty
      }
    }))
    focusSearch()   // ── keep search focused after every action ──
  }

  const clearCart = () => {
    if (cart.length === 0 && !activeProduct) return
    if (window.confirm('Clear cart?')) {
      setCart([])
      setCustomerName('')
      setCashPaid('')
      setErrors([])
      setActiveProduct(null)
      setIsWholesale(false)   // ── WHOLESALE ──
      setBillDiscount('')     // ── BILL DISCOUNT ──
      window.api.clearCartDraft(user?.userId)
      focusSearch()
    }
  }

  // ── Totals ──────────────────────────────────────────────────────────────────
  const grandTotal = cart.reduce((s, c) => s + c.lineTotal, 0)
  const totalDiscount = cart.reduce((s, c) => s + c.discountAmount, 0)
  // ── BILL DISCOUNT ── whole-bill % discount. grand_total stays pre-discount;
  // customer pays `payable`, and change is computed against payable.
  const discPct = billDiscount !== '' ? Math.min(99, Math.max(0, parseFloat(billDiscount) || 0)) : 0
  const billDiscountAmount = +(grandTotal * discPct / 100).toFixed(2)
  const payable = +(grandTotal - billDiscountAmount).toFixed(2)
  const change = cashPaid !== '' ? Math.max(0, parseFloat(cashPaid) - payable) : 0

  // ── Keyboard shortcuts ──────────────────────────────────────────────────────
  useEffect(() => {
    let shiftPressTime = null
    let otherKeyDuringShift = false

    const onKeyDown = (e) => {
      if (e.key === 'Shift') {
        shiftPressTime = Date.now()
        otherKeyDuringShift = false
      } else if (e.shiftKey) {
        otherKeyDuringShift = true
      }
      if (e.key === 'Control') {
        e.preventDefault()
        handleSaveBill(true)
      }
      // ── ALT = focus search ──
      // Alt on its own jumps to the search box. preventDefault stops the
      // browser/Electron menu bar from grabbing the Alt key.
      if (e.key === 'Alt' && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault()
        focusSearch()
      }
    }

    const onKeyUp = (e) => {
      if (e.key === 'Shift') {
        const heldMs = Date.now() - shiftPressTime
        if (
          !otherKeyDuringShift &&
          heldMs < 300 &&
          document.activeElement !== cashRef.current &&
          !activeProduct
        ) {
          cashRef.current?.focus()
          cashRef.current?.select()
        }
        shiftPressTime = null
        otherKeyDuringShift = false
      }
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [cart, cashPaid, customerName, activeProduct])

  // ── Save/Print ──────────────────────────────────────────────────────────────
  const handleSaveBill = async (directPrint = false, skipConfirm = false) => {
    setErrors([])
    const validation = Validator.validateBill({ items: cart, cashPaid: parseFloat(cashPaid), grandTotal, payable })
    if (!validation.valid) { setErrors(validation.errors); return }

    if (!directPrint && !skipConfirm) {
      const confirmed = window.confirm('Print this bill?\n\nOK = Print    Cancel = Save only')
      if (confirmed) directPrint = true
    }

    setSaving(true)
    const result = await window.api.saveBill({
      items: cart, customerName,
      cashPaid: parseFloat(cashPaid),
      billedBy: user?.username,
      userId: user?.userId,
      isWholesale,   // ── WHOLESALE ──
      billDiscountPercent: discPct   // ── BILL DISCOUNT ──
    })
    setSaving(false)

    if (result.success) {
      if (directPrint) {
          // ── BILLED BY FIX ── the save result has billNumber but not billedBy;
          // add it (and customer name) so the printed bill shows the "Billed By" row.
          const billData = { ...result, billedBy: user?.username, customerName }
          printBill(billData, cart, customerName, grandTotal, totalDiscount, parseFloat(cashPaid), change, isWholesale, billPaperSize, { percent: result.billDiscountPercent, amount: result.billDiscountAmount, payable: result.payable })

      }
      setCart([])
      setCustomerName('')
      setCashPaid('')
      setErrors([])
      setActiveProduct(null)
      setIsWholesale(false)   // ── WHOLESALE ── reset so the NEXT bill is retail by default
      setBillDiscount('')     // ── BILL DISCOUNT ── reset for next bill
      loadQuickSale()         // ── QUICK SALE ── refresh card stock levels
      setSuccessMsg(skipConfirm ? 'Bill Saved' : `Bill ${result.billNumber} saved!`)
      setTimeout(() => setSuccessMsg(''), 3000)
      await refreshTodayTotal()
      await refreshAlerts()
      focusSearch()
    } else {
      setErrors([result.message])
    }
  }

  // NEW
async function handleEndDay() {
  if (!window.confirm('Are you sure you want to end today?')) return
  navigate('/day-end')
}

  const variant = getActiveVariant()
  const currentPrice = activeProduct?.isPriceEdited
    ? (parseFloat(activeProduct.editedPrice) || 0)
    : (variant ? basePriceOf(variant) : 0)   // ── WHOLESALE ──
  const currentTotal = currentPrice * (activeProduct?.qty || 1)

  return (
    <div style={styles.page}>

      {/* ── TOP ROW ── */}
      <div style={styles.topRow}>

        {/* LEFT COLUMN — Add Items card + Quick Sale card stacked */}
        <div style={styles.leftCol}>

        {/* LEFT — Search + today sell + buttons */}
        <div className="card" style={styles.leftCard}>
          <h2 style={styles.panelTitle}>Add Items to Bill</h2>

          {/* Search */}
          <div style={{ position: 'relative' }}>
            <input
              ref={searchRef}
              className="input-search"
              placeholder="Search by Product ID or Name..."
              value={searchQuery}
              onChange={handleSearchChange}
              onKeyDown={handleSearchKeyDown}
              autoComplete="off"
              spellCheck={false}
            />

            {/* Status indicator */}
            <div style={styles.scanStatus}>
              <span style={{
                ...styles.scanDot,
                background: activeProduct ? '#f59e0b' : '#16a34a'
              }} />
              <span style={{ fontSize: '12px', color: '#6b7280' }}>
                {activeProduct ? 'Enter qty then press Enter' : 'Ready to scan'}
              </span>
            </div>

            {/* Dropdown */}
            {showDropdown && searchResults.length > 0 && (
              <div style={styles.dropdown}>
                {searchResults.map((row, i) => {
                  const pinned = isPinned(row.variant_id)
                  const highlighted = i === highlightedIndex   // ── KEYBOARD NAV ──
                  return (
                    /* NOTE: this is a <div>, not a <button>, because it now contains
                       the ⚡ Pin button — a <button> inside a <button> is invalid HTML
                       and the inner click never fires reliably. */
                    <div
                      key={row.variant_id ?? i}
                      ref={el => { dropRowRefs.current[i] = el }}
                      style={{ ...styles.dropRow, ...(highlighted ? styles.dropRowActive : {}) }}
                      onClick={() => showInRightPanel(row, searchResults)}
                      onMouseEnter={() => setHighlightedIndex(i)}
                      /* ── QUICK SALE ── right-click still works as a shortcut */
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        handleAddToQuickSale(row)
                      }}
                    >
                      <span style={styles.dropCode}>{row.product_code}</span>
                      <span style={styles.dropName}>{row.product_name}</span>
                      <span style={styles.dropVariant}>{row.variant_name}</span>
                      <span style={styles.dropPrice}>Rs.{parseFloat(row.selling_price).toFixed(2)}</span>
                      <span style={{ ...styles.dropStock, color: row.stock <= 0 ? '#dc2626' : row.stock <= 5 ? '#d97706' : '#16a34a' }}>
                        Stock:{formatQty(row.stock)}
                      </span>

                      {/* ── QUICK SALE ── visible pin button (works on any mouse) */}
                      <button
                        type="button"
                        style={{
                          ...styles.pinBtn,
                          ...(pinned ? styles.pinBtnOn : {})
                        }}
                        title={pinned ? 'Already in Quick Sale' : 'Add to Quick Sale'}
                        disabled={pinned}
                        onClick={(e) => {
                          e.stopPropagation()   // don't open the product panel
                          handleAddToQuickSale(row)
                        }}
                      >
                        {pinned ? '✓ Pinned' : '⚡ Pin'}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Errors */}
          {errors.length > 0 && (
            <div className="alert alert-error">
              {errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}

          {/* Success */}
          {successMsg && <div className="alert alert-success">{successMsg}</div>}

          {/* ── QUICK ADD ── add a product that is not in stock yet */}
          <button className="btn btn-primary btn-block" style={{ marginBottom: '10px' }}
                  onClick={() => setShowQuickAdd(true)}>
            ⚡ Quick Add
          </button>

          {/* Buttons */}
          <div style={{ display: 'flex', gap: '10px' }}>
            <button className="btn btn-info btn-block" onClick={() => setShowTodaySales(true)}>
              📊 Check Up to Now Sell
            </button>
            <button className="btn btn-danger btn-block" onClick={handleEndDay}>
              🔴 End Sell Today
            </button>
          </div>
        </div>

        {/* ── QUICK SALE ── one-tap cards for the shop's fastest-moving items */}
        <div className="card" style={styles.quickSaleCard}>
          <div style={styles.quickSaleHeader}>
            <div>
              <h2 style={styles.panelTitle}>⚡ Quick Sale</h2>
              <p style={{ fontSize: '12px', color: '#6b7280', margin: '2px 0 0' }}>
                Click a card to add 1 to the bill · Right-click a search result to pin a product here
              </p>
            </div>
            <span style={{
              ...styles.quickSaleCount,
              background: quickSale.length >= 12 ? '#fee2e2' : '#f3f4f6',
              color: quickSale.length >= 12 ? '#b91c1c' : '#6b7280'
            }}>
              {quickSale.length} / 12
            </span>
          </div>

          {quickSale.length === 0 ? (
            <div style={styles.quickSaleEmpty}>
              <span style={{ fontSize: '28px' }}>⚡</span>
              <p style={{ color: '#9ca3af', marginTop: '8px', fontSize: '13px' }}>
                No Quick Sale products yet.<br />
                Search for a product above, then <strong>right-click</strong> it to pin it here.
              </p>
            </div>
          ) : (
            <div style={styles.quickSaleGrid}>
              {quickSale.map(row => {
                const out = row.stock <= 0
                const low = !out && row.stock <= 5
                const price = basePriceOf(row)   // respects the wholesale toggle
                return (
                  <div
                    key={row.variant_id}
                    style={{
                      ...styles.qsCard,
                      ...(out ? styles.qsCardOut : {}),
                      ...(isWholesale && !out ? styles.qsCardWholesale : {})
                    }}
                    onClick={() => handleQuickSaleClick(row)}
                    title={out ? 'Out of stock' : `Add ${row.product_name} to bill`}
                  >
                    {/* remove button */}
                    <button
                      style={styles.qsRemove}
                      title="Remove from Quick Sale"
                      onClick={(e) => {
                        e.stopPropagation()   // don't add to cart when removing
                        handleRemoveQuickSale(row.variant_id)
                      }}
                    >✕</button>

                    <div style={styles.qsName}>{row.product_name}</div>
                    <div style={styles.qsVariant}>{row.variant_name}</div>

                    <div style={{
                      ...styles.qsPrice,
                      color: out ? '#9ca3af' : isWholesale ? '#b45309' : '#16a34a'
                    }}>
                      Rs. {price.toFixed(2)}
                    </div>

                    <div style={{
                      ...styles.qsStock,
                      color: out ? '#dc2626' : low ? '#d97706' : '#6b7280'
                    }}>
                      {out ? 'OUT OF STOCK' : `Stock: ${formatQty(row.stock)} ${row.unit}`}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        </div>
        {/* END LEFT COLUMN */}

        {/* RIGHT — Current Bill */}
        <div className="card" style={styles.rightCard}>
          <div style={styles.billHeader}>
            <h2 style={styles.panelTitle}>Current Bill</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              {/* ── PRINT SIZE ── receipt size for this bill */}
              <div style={styles.sizeToggle} title="Receipt print size">
                <button
                  style={{ ...styles.sizeBtn, ...(billPaperSize === '80mm' ? styles.sizeBtnOn : {}) }}
                  onClick={() => setBillPaperSize('80mm')}
                >80mm</button>
                <button
                  style={{ ...styles.sizeBtn, ...(billPaperSize === 'A4' ? styles.sizeBtnOn : {}) }}
                  onClick={() => setBillPaperSize('A4')}
                >A4</button>
              </div>
              <span style={{ fontSize: '12px', color: '#6b7280' }}>{clock}</span>
            </div>
          </div>

          {/* ── WHOLESALE ── Whole-bill wholesale toggle */}
          <label style={{
            ...styles.wholesaleBox,
            ...(isWholesale ? styles.wholesaleBoxOn : {})
          }}>
            <input
              type="checkbox"
              checked={isWholesale}
              onChange={e => toggleWholesale(e.target.checked)}
              style={{ width: '18px', height: '18px', cursor: 'pointer' }}
            />
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: '700', fontSize: '14px', color: isWholesale ? '#7c2d12' : '#374151' }}>
                🏷️ Wholesale Bill
              </div>
              <div style={{ fontSize: '11px', color: '#6b7280' }}>
                {isWholesale
                  ? 'All items priced at wholesale rate'
                  : 'Tick to price the whole bill at wholesale rates'}
              </div>
            </div>
            {isWholesale && (
              <span style={styles.wholesaleTag}>WHOLESALE</span>
            )}
          </label>

          {/* Active product form — shown inside right panel */}
          {activeProduct && variant && (
            <div style={styles.activeBox}>
              <div style={styles.activeHeader}>
                <div>
                  <span style={styles.activeName}>{activeProduct.productName}</span>
                  <span style={styles.activeCode}> — ID: {activeProduct.productCode}</span>
                </div>
                <button
                  style={styles.closeBtn}
                  onClick={() => { setActiveProduct(null); focusSearch() }}
                >✕</button>
              </div>

              {/* Variant dropdown */}
              <div style={styles.activeRow}>
                <label style={styles.activeLabel}>Variant:</label>
                <select
                  className="input"
                  value={activeProduct.selectedVariantId}
                  onChange={e => updateActive('selectedVariantId', parseInt(e.target.value))}
                  style={{ flex: 1 }}
                >
                  {activeProduct.variants.map(v => (
                    <option key={v.variant_id} value={v.variant_id}>
                      {v.variant_name} — Rs.{v.selling_price.toFixed(2)} (Stock: {v.stock})
                    </option>
                  ))}
                </select>
              </div>

              {/* Qty */}
              <div style={styles.activeRow}>
                <label style={styles.activeLabel}>Qty ({variant.unit}):</label>
                <input
                  ref={qtyRef}
                  className="input"
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={activeProduct.qty}
                  onChange={e => updateActive('qty', parseFloat(e.target.value) || '')}
                  onKeyDown={handleQtyKeyDown}
                  style={{ maxWidth: '110px' }}
                />
              </div>

              {/* Price */}
              <div style={styles.activeRow}>
                <label style={styles.activeLabel}>Price:</label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={activeProduct.isPriceEdited ? activeProduct.editedPrice : basePriceOf(variant)}
                    onChange={e => { updateActive('editedPrice', e.target.value); updateActive('isPriceEdited', true) }}
                    style={{ maxWidth: '110px' }}
                  />
                  {activeProduct.isPriceEdited && (
                    <span style={styles.editedTag}>✏️ Edited</span>
                  )}
                </div>
              </div>

              {/* Total preview */}
              <div style={styles.activeRow}>
                <label style={styles.activeLabel}>Total:</label>
                <span style={{ color: '#16a34a', fontWeight: '700', fontSize: '15px' }}>
                  Rs. {currentTotal.toFixed(2)}
                </span>
              </div>

              {/* Add to Cart button */}
              <button
                className="btn btn-primary btn-block"
                onClick={confirmAddToCart}
                style={{ marginTop: '6px' }}
              >
                + Add to Cart (or press Enter)
              </button>
            </div>
          )}

          {/* Cart items */}
          <div style={styles.cartArea} ref={cartAreaRef}>
            {cart.length === 0 && !activeProduct ? (
              <div style={styles.emptyCart}>
                <span style={{ fontSize: '36px' }}>🛒</span>
                <p style={{ color: '#9ca3af', marginTop: '8px', fontSize: '13px' }}>No items in cart</p>
              </div>
            ) : (
              <table style={styles.cartTable}>
                <thead>
                  <tr style={{ background: '#f9fafb' }}>
                    <th style={styles.cartTh}>Item</th>
                    <th style={{ ...styles.cartTh, textAlign: 'center' }}>Qty</th>
                    <th style={{ ...styles.cartTh, textAlign: 'right' }}>Price</th>
                    <th style={{ ...styles.cartTh, textAlign: 'right' }}>Total</th>
                    <th style={styles.cartTh}></th>
                  </tr>
                </thead>
                <tbody>
                  {cart.map(item => (
                    <CartRow
                      key={item.cartId}
                      item={item}
                      onRemove={removeFromCart}
                      onUpdateQty={updateCartQty}
                      onUpdatePrice={updateCartPrice}
                      onToggleWholesale={toggleItemWholesale}
                      onQtyEnter={focusSearch}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Customer */}
          <div style={styles.billField}>
            <label style={styles.billLabel}>Customer:</label>
            <input
              className="input"
              placeholder="Optional name"
              value={customerName}
              onChange={e => setCustomerName(e.target.value)}
            />
          </div>

          {/* ── BILL DISCOUNT ── whole-bill percentage discount */}
          <div style={styles.billField}>
            <label style={styles.billLabel}>Discount:</label>
            <input
              className="input"
              type="number"
              min="0"
              max="99"
              step="1"
              placeholder="%"
              value={billDiscount}
              onChange={e => {
                let v = e.target.value
                if (v !== '' && parseFloat(v) > 99) v = '99'
                if (v !== '' && parseFloat(v) < 0) v = ''
                setBillDiscount(v)
              }}
              style={{ textAlign: 'right' }}
            />
          </div>

          {/* Cash */}
          <div style={styles.billField}>
            <label style={styles.billLabel}>Cash:</label>
            <input
              ref={cashRef}
              className="input"
              type="number"
              step="0.01"
              placeholder="Amount received"
              value={cashPaid}
              onChange={e => setCashPaid(e.target.value)}
              onKeyDown={e => {
  if (e.key === 'Enter') {
    e.preventDefault()
    const cash = parseFloat(cashPaid)
    // ── BILL DISCOUNT ── validate against the discounted payable
    if (!cashPaid || isNaN(cash)) {
      setErrors(['Please enter cash amount.'])
      return
    }
    if (cash < payable) {
      setErrors([`Insufficient cash. Short by Rs. ${(payable - cash).toFixed(2)}`])
      return
    }
    handleSaveBill(false, true)  // save only, no print, no confirm
  }
}}
              style={{ textAlign: 'right' }}
            />
          </div>

          {/* ── BILL DISCOUNT ── shown only when a discount is set */}
          {discPct > 0 && (
            <>
              <div style={styles.changeRow}>
                <span style={{ color: '#6b7280', fontWeight: '600' }}>Old Total:</span>
                <span style={{ color: '#6b7280', fontWeight: '700', textDecoration: 'line-through' }}>{formatCurrency(grandTotal)}</span>
              </div>
              <div style={styles.changeRow}>
                <span style={{ color: '#ea580c', fontWeight: '600' }}>Discount ({discPct}%):</span>
                <span style={{ color: '#ea580c', fontWeight: '700' }}>− {formatCurrency(billDiscountAmount)}</span>
              </div>
            </>
          )}

          {/* Change */}
          <div style={styles.changeRow}>
            <span style={{ color: '#2563eb', fontWeight: '600' }}>Change:</span>
            <span style={{ color: '#2563eb', fontWeight: '700' }}>{formatCurrency(change)}</span>
          </div>

          {/* Total — shows the discounted price when a discount is applied,
              otherwise the normal grand total. (Summaries still use grandTotal.) */}
          <div style={styles.totalRow}>
            <span style={{ fontWeight: '700', fontSize: '16px' }}>Total</span>
            <span style={{ color: '#16a34a', fontWeight: '800', fontSize: '22px' }}>{formatCurrency(discPct > 0 ? payable : grandTotal)}</span>
          </div>

          {totalDiscount > 0 && (
            <div style={{ textAlign: 'right', fontSize: '12px', color: '#d97706', marginBottom: '4px' }}>
              Total Discount: {formatCurrency(totalDiscount)}
            </div>
          )}

          {/* Bill errors */}
          {errors.length > 0 && !activeProduct && (
            <div className="alert alert-error">
              {errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}

          {/* Action buttons */}
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-outline btn-sm" onClick={clearCart} style={{ minWidth: '65px' }}>
              Clear
            </button>
                          <button
                className="btn btn-warning btn-sm"
                onClick={() => setShowCustomerBill(true)}
                disabled={cart.length === 0}
              >
                👥 Add to Customer Bill
              </button>
                          {/* ── ORDERS ── hold this cart as an order (no stock change yet) */}
                          <button
                className="btn btn-sm"
                onClick={() => setShowOrderModal(true)}
                disabled={cart.length === 0}
                style={{ background: '#7c3aed', color: '#fff', whiteSpace: 'nowrap' }}
              >
                📋 Make as Order
              </button>
                          <button
              className="btn btn-primary btn-block btn-lg"
              onClick={() => handleSaveBill(false)}
              disabled={saving || cart.length === 0}
            >
              {saving ? 'Saving...' : '🖨️ Print Bill / Save Bill'}
            </button>
          </div>
          <div style={styles.hint}>Ctrl = direct print · Shift = focus cash</div>
        </div>
      </div>

      {/* ── BOTTOM ROW ── */}
      <div style={styles.bottomRow}>
        <div style={{ minWidth: 0 }}><LowStockAlert /></div>
        <div style={{ minWidth: 0 }}><ExpiryWarning /></div>
      </div>

      {showTodaySales && <TodaySalesModal onClose={() => setShowTodaySales(false)} />}

      {/* ── QUICK ADD ── on success the new product opens in the normal qty panel,
          so the cashier types the qty and presses Enter to put it in the cart. */}
      {showQuickAdd && (
        <QuickAddModal
          onClose={() => { setShowQuickAdd(false); focusSearch() }}
          onAdded={(row) => {
            setShowQuickAdd(false)
            showInRightPanel(row, [row])
          }}
        />
      )}

      {showCustomerBill && (
  <CustomerBillModal
    cart={cart}
    grandTotal={grandTotal}
    totalDiscount={totalDiscount}
    billedBy={user?.username}
    userId={user?.userId}
    isWholesale={isWholesale}
    billDiscountPercent={discPct}
    onClose={() => setShowCustomerBill(false)}
    onSuccess={async (result) => {
      setShowCustomerBill(false)
      setCart([])
      setCustomerName('')
      setCashPaid('')
      setBillDiscount('')
      setIsWholesale(false)
      setActiveProduct(null)
      setSuccessMsg(`Customer bill saved for ${result.customerName}`)
      setTimeout(() => setSuccessMsg(''), 3000)
      await refreshTodayTotal()
      await refreshAlerts()
      focusSearch()
    }}
  />
)}

      {/* ── ORDERS ── */}
      {showOrderModal && (
        <OrderModal
          cart={cart}
          grandTotal={grandTotal}
          totalDiscount={totalDiscount}
          isWholesale={isWholesale}
          createdBy={user?.username}
          onClose={() => setShowOrderModal(false)}
          onSuccess={async (result) => {
            setShowOrderModal(false)
            setCart([])
            setCustomerName('')
            setCashPaid('')
            setActiveProduct(null)
            setIsWholesale(false)
            window.api.clearCartDraft(user?.userId)
            setSuccessMsg(`📋 Order ${result.orderNumber} created`)
            setTimeout(() => setSuccessMsg(''), 3000)
            focusSearch()
          }}
        />
      )}
    </div>
  )
}

// ── ORDERS ── Modal: customer name, tel, delivery date+time, optional message
// ── QUICK ADD ── small window to create a product that is not in stock yet.
// Required: name, buying price, selling (your) price, unit. Optional: barcode.
// The product is saved under the "QUICK ADDED" category, variant "Standard",
// stock 100 (done in the backend), then handed back to the billing screen.
const QUICK_UNITS = ['unit', 'items', 'kg', 'liter', 'meter', 'g', 'ml', 'pcs']

function QuickAddModal({ onClose, onAdded }) {
  const [name, setName] = useState('')
  const [buyingPrice, setBuyingPrice] = useState('')
  const [sellingPrice, setSellingPrice] = useState('')
  const [unit, setUnit] = useState('unit')
  const [barcode, setBarcode] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const fieldRefs = useRef([])   // name, buying, selling, unit, barcode

  const handleAdd = async () => {
    if (saving) return
    setError('')
    if (!name.trim()) { setError('Product name is required'); return }
    const buy = parseFloat(buyingPrice)
    const sell = parseFloat(sellingPrice)
    if (!isFinite(buy) || buy < 0) { setError('Enter a valid buying price'); return }
    if (!isFinite(sell) || sell <= 0) { setError('Enter a valid selling price'); return }
    if (!window.api?.quickAddProduct) {
      setError('Quick Add is not available yet. Please restart the app.'); return
    }
    setSaving(true)
    const result = await window.api.quickAddProduct({
      name: name.trim(), buyingPrice: buy, sellingPrice: sell, unit, barcode: barcode.trim()
    })
    setSaving(false)
    if (result.success) onAdded(result.data)
    else setError(result.message || 'Could not add product')
  }

  // Enter moves to the next field; Enter on the last field (barcode) presses Add.
  const onEnterNext = (i) => (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const next = fieldRefs.current[i + 1]
    if (next) { next.focus(); if (next.select) next.select() }
    else handleAdd()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>⚡ Quick Add Product</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div className="form-group">
            <label className="form-label">Product Name *</label>
            <input className="input" value={name} autoFocus ref={el => fieldRefs.current[0] = el} onKeyDown={onEnterNext(0)}
              onChange={e => setName(e.target.value)} placeholder="Product name" />
          </div>

          <div style={{ display: 'flex', gap: '12px' }}>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">Buying Price *</label>
              <input className="input" type="number" min="0" step="0.01" value={buyingPrice}
                ref={el => fieldRefs.current[1] = el} onKeyDown={onEnterNext(1)} onChange={e => setBuyingPrice(e.target.value)} placeholder="0.00" />
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">Selling Price (Your Price) *</label>
              <input className="input" type="number" min="0" step="0.01" value={sellingPrice}
                ref={el => fieldRefs.current[2] = el} onKeyDown={onEnterNext(2)} onChange={e => setSellingPrice(e.target.value)} placeholder="0.00" />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Unit *</label>
            <select className="input" value={unit} onChange={e => setUnit(e.target.value)}
              ref={el => fieldRefs.current[3] = el} onKeyDown={onEnterNext(3)}>
              {QUICK_UNITS.map(u => (
                <option key={u} value={u}>{u.charAt(0).toUpperCase() + u.slice(1)}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Barcode (optional)</label>
            <input className="input" value={barcode} ref={el => fieldRefs.current[4] = el} onKeyDown={onEnterNext(4)}
              onChange={e => setBarcode(e.target.value)} placeholder="Scan or type barcode" />
          </div>

          <p style={{ fontSize: '11px', color: '#9ca3af', margin: '0 0 4px' }}>
            Saved to stock under the "QUICK ADDED" category with 100 in stock.
          </p>

          {error && <div className="alert alert-error" style={{ whiteSpace: 'pre-line' }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleAdd} disabled={saving}>
            {saving ? 'Adding...' : '➕ Add'}
          </button>
        </div>
      </div>
    </div>
  )
}

function OrderModal({ cart, grandTotal, totalDiscount, isWholesale, createdBy, onClose, onSuccess }) {
  const slNowForInput = () => {
    const sl = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
    return sl.toISOString().slice(0, 16)
  }

  const [customerName, setCustomerName] = useState('')
  const [customerTel, setCustomerTel] = useState('')
  const [deliveryAt, setDeliveryAt] = useState(slNowForInput())
  const [message, setMessage] = useState('')
  const [advancePaid, setAdvancePaid] = useState('')   // ── ADVANCE ── optional
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const advNum = parseFloat(advancePaid) || 0
  const balance = grandTotal - advNum

  const handleSave = async () => {
    setError('')
    if (!customerName.trim()) { setError('Customer name is required'); return }
    if (!deliveryAt) { setError('Delivery date & time is required'); return }
    if (advNum > grandTotal + 0.01) {
      setError(`Advance cannot exceed the order total (Rs. ${grandTotal.toFixed(2)})`); return
    }
    setSaving(true)
    const result = await window.api.createOrder({
      items: cart,
      customerName: customerName.trim(),
      customerTel: customerTel.trim(),
      deliveryAt: deliveryAt.replace('T', ' ') + ':00',
      message: message.trim(),
      isWholesale,
      advancePaid: advNum,   // ── ADVANCE ──
      createdBy
    })
    setSaving(false)
    if (result.success) onSuccess(result)
    else setError(result.message || 'Could not create order')
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2>📋 Make as Order</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div style={{ background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: '8px', padding: '12px', marginBottom: '16px' }}>
            <div style={{ fontSize: '12px', color: '#6b7280' }}>Order Total ({cart.length} items)</div>
            <div style={{ fontSize: '20px', fontWeight: '700', color: '#7c3aed' }}>
              Rs. {grandTotal.toFixed(2)}
            </div>
            <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '2px' }}>
              Stock is not reduced until the order is completed.
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Customer Name *</label>
            <input className="input" value={customerName} autoFocus
              onChange={e => setCustomerName(e.target.value)} placeholder="Customer name" />
          </div>

          <div className="form-group">
            <label className="form-label">Telephone No</label>
            <input className="input" value={customerTel}
              onChange={e => setCustomerTel(e.target.value)} placeholder="07X XXX XXXX" />
          </div>

          <div className="form-group">
            <label className="form-label">Delivery Date &amp; Time *</label>
            <input className="input" type="datetime-local" value={deliveryAt}
              onChange={e => setDeliveryAt(e.target.value)} />
          </div>

          <div className="form-group">
            <label className="form-label">Message (optional)</label>
            <textarea className="input" rows={2} value={message}
              onChange={e => setMessage(e.target.value)} placeholder="e.g. Call before delivery" />
          </div>

          {/* ── ADVANCE ── optional advance payment */}
          <div className="form-group">
            <label className="form-label">Advance Paid (Rs.) — optional</label>
            <input className="input" type="number" step="0.01" min="0" value={advancePaid}
              onChange={e => setAdvancePaid(e.target.value)} placeholder="0.00" />
          </div>

          {advNum > 0 && (
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '10px 12px', marginBottom: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                <span style={{ color: '#6b7280' }}>Order Total</span>
                <span>Rs. {grandTotal.toFixed(2)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                <span style={{ color: '#6b7280' }}>Advance Paid</span>
                <span style={{ color: '#16a34a', fontWeight: 700 }}>− Rs. {advNum.toFixed(2)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: 800, borderTop: '2px solid #86efac', marginTop: '4px', paddingTop: '4px' }}>
                <span>Balance Due</span>
                <span style={{ color: balance > 0 ? '#dc2626' : '#16a34a' }}>Rs. {balance.toFixed(2)}</span>
              </div>
            </div>
          )}

          {error && <div className="alert alert-error" style={{ whiteSpace: 'pre-line' }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}
            style={{ background: '#7c3aed', borderColor: '#7c3aed' }}>
            {saving ? 'Creating...' : '📋 Create Order'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Cart Row ──────────────────────────────────────────────────────────────────
function CartRow({ item, onRemove, onUpdateQty, onUpdatePrice, onToggleWholesale, onQtyEnter }) {
  const [editingPrice, setEditingPrice] = useState(false)
  const [tempPrice, setTempPrice] = useState('')

  // ── DECIMAL QTY ── local text so the user can type "1.", "0.5" etc freely;
  // kept in sync when qty changes from the +/- buttons or elsewhere.
  const [qtyText, setQtyText] = useState(String(item.qty))
  useEffect(() => { setQtyText(String(item.qty)) }, [item.qty])
  // round stepper results to 3 dp to avoid float noise (e.g. 1.1 - 1 = 0.0999…)
  const roundQty = (n) => Math.round(n * 1000) / 1000

  const startEdit = () => { setTempPrice(String(item.soldPrice)); setEditingPrice(true) }
  const saveEdit = () => {
    const p = parseFloat(tempPrice)
    if (!isNaN(p) && p > 0) onUpdatePrice(item.cartId, p)
    setEditingPrice(false)
  }

  return (
    <tr style={{ borderBottom: '1px solid #f3f4f6' }}>
      <td style={styles.cartTd}>
        <div style={{ fontWeight: '500', fontSize: '13px' }}>{item.productName}</div>
        <div style={{ fontSize: '11px', color: '#6b7280', display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{item.productCode}</span><span>·</span><span>{item.variantName}</span>
          {item.isPriceEdited && <span style={styles.discTag}>✏️ disc</span>}
          {item.isWholesaleItem && <span style={styles.wsTag}>🏷️ WS</span>}
        </div>
        {/* ── PER-ITEM WHOLESALE ── tick to price this line at wholesale */}
        <label style={styles.wsCheck} title="Use wholesale price for this item">
          <input
            type="checkbox"
            checked={!!item.isWholesaleItem}
            onChange={() => onToggleWholesale(item.cartId)}
            style={{ width: '13px', height: '13px' }}
          />
          <span>Wholesale price</span>
        </label>
      </td>
      <td style={{ ...styles.cartTd, textAlign: 'center' }}>
        <div style={styles.qtyControls}>
          <button style={styles.qtyBtn} onClick={() => onUpdateQty(item.cartId, roundQty(item.qty - 1))}>−</button>
          {/* ── DECIMAL QTY ── editable, accepts decimals (e.g. 1.5 kg, 0.596) */}
          <input
            type="number"
            step="any"
            min="0"
            value={qtyText}
            onChange={e => {
              setQtyText(e.target.value)
              const n = parseFloat(e.target.value)
              if (!isNaN(n) && n > 0) onUpdateQty(item.cartId, n)
            }}
            onBlur={() => {
              const n = parseFloat(qtyText)
              if (isNaN(n) || n <= 0) { setQtyText(String(item.qty)) }
              else { setQtyText(String(n)); onUpdateQty(item.cartId, n) }
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                // ── QTY ENTER ── commit the value, then jump back to search
                const n = parseFloat(qtyText)
                if (isNaN(n) || n <= 0) { setQtyText(String(item.qty)) }
                else { setQtyText(String(n)); onUpdateQty(item.cartId, n) }
                e.target.blur()
                onQtyEnter?.()
              }
            }}
            style={styles.qtyInput}
          />
          <button style={styles.qtyBtn} onClick={() => onUpdateQty(item.cartId, roundQty(item.qty + 1))}>+</button>
        </div>
      </td>
      <td style={{ ...styles.cartTd, textAlign: 'right' }}>
        {editingPrice ? (
          <input
            type="number" step="0.01" value={tempPrice}
            onChange={e => setTempPrice(e.target.value)}
            onBlur={saveEdit}
            onKeyDown={e => e.key === 'Enter' && saveEdit()}
            style={styles.priceInput} autoFocus
          />
        ) : (
          <span
            style={{ cursor: 'pointer', textDecoration: 'underline dotted', fontSize: '13px', color: item.isPriceEdited ? '#d97706' : '#111827' }}
            onClick={startEdit} title="Click to edit price"
          >
            Rs.{item.soldPrice.toFixed(2)}
          </span>
        )}
      </td>
      <td style={{ ...styles.cartTd, textAlign: 'right', fontWeight: '600', color: '#16a34a', fontSize: '13px' }}>
        Rs.{item.lineTotal.toFixed(2)}
      </td>
      <td style={styles.cartTd}>
        <button style={styles.removeBtn} onClick={() => onRemove(item.cartId)}>✕</button>
      </td>
    </tr>
  )
}


// ── Styles ────────────────────────────────────────────────────────────────────
const styles = {
  page: {
    display: 'flex', flexDirection: 'column', gap: '16px',
    padding: '16px', height: 'calc(100vh - 52px)',
    overflowY: 'auto', boxSizing: 'border-box'
  },
  topRow: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'start' },
  bottomRow: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'start' },
  leftCol: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 },
  leftCard: { padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' },
  rightCard: { padding: '20px', display: 'flex', flexDirection: 'column', gap: '8px' },
  panelTitle: { fontSize: '18px', fontWeight: '600', margin: 0 },
  billHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  sizeToggle: { display: 'flex', border: '1px solid #d1d5db', borderRadius: '6px', overflow: 'hidden' },
  sizeBtn: { padding: '3px 10px', fontSize: '11px', fontWeight: '700', border: 'none', background: '#fff', color: '#6b7280', cursor: 'pointer' },
  sizeBtnOn: { background: '#2563eb', color: '#fff' },

  scanStatus: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' },
  scanDot: { width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block' },

  dropdown: {
    position: 'absolute', top: 'calc(100% + 2px)', left: 0, right: 0,
    background: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
    zIndex: 9999,            // must sit above the Quick Sale card below it
    maxHeight: '260px', overflowY: 'auto'
  },
  dropRow: {
    display: 'flex', alignItems: 'center', gap: '8px', width: '100%',
    padding: '9px 12px', background: 'none', border: 'none',
    borderBottom: '1px solid #f3f4f6', cursor: 'pointer', textAlign: 'left'
  },
  // ── KEYBOARD NAV ── highlighted (arrow-selected or hovered) suggestion row
  dropRowActive: {
    background: '#eff6ff'
  },
  // ── QUICK SALE ── pin button inside each suggestion row
  pinBtn: {
    flexShrink: 0,
    fontSize: '11px', fontWeight: '700',
    padding: '4px 8px', borderRadius: '6px',
    border: '1px solid #f59e0b', background: '#fffbeb', color: '#b45309',
    cursor: 'pointer', whiteSpace: 'nowrap'
  },
  pinBtnOn: {
    border: '1px solid #d1d5db', background: '#f3f4f6',
    color: '#9ca3af', cursor: 'default'
  },
  dropCode:    { fontWeight: '700', fontSize: '12px', minWidth: '36px' },
  dropName:    { flex: 1, fontSize: '13px' },
  dropVariant: { fontSize: '11px', background: '#ede9fe', color: '#5b21b6', padding: '1px 6px', borderRadius: '99px' },
  dropPrice:   { fontWeight: '600', color: '#16a34a', fontSize: '12px', minWidth: '75px', textAlign: 'right' },
  dropStock:   { fontSize: '11px', minWidth: '55px', textAlign: 'right' },

  // Active product box — inside RIGHT panel
  activeBox: {
    background: '#f0fdf4', border: '1px solid #86efac',
    borderRadius: '8px', padding: '14px',
    display: 'flex', flexDirection: 'column', gap: '8px'
  },
  activeHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' },
  activeName: { fontWeight: '600', fontSize: '14px' },
  activeCode: { fontSize: '12px', color: '#6b7280' },
  closeBtn: { background: 'none', border: 'none', fontSize: '16px', cursor: 'pointer', color: '#6b7280' },
  activeRow: { display: 'flex', alignItems: 'center', gap: '10px' },
  activeLabel: { minWidth: '75px', fontSize: '13px', fontWeight: '500', color: '#374151' },
  editedTag: { fontSize: '10px', background: '#fef3c7', color: '#92400e', padding: '1px 6px', borderRadius: '99px' },

  todayBar: { background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 14px' },
  todayAmount: { fontSize: '18px', fontWeight: '700', color: '#2563eb' },

  cartArea: {
    minHeight: '120px', maxHeight: '260px', overflowY: 'auto',
    border: '1px solid #e5e7eb', borderRadius: '8px'
  },
  cartTable: { width: '100%', borderCollapse: 'collapse' },
  cartTh: {
    padding: '7px 10px', fontSize: '10px', fontWeight: '700',
    color: '#6b7280', borderBottom: '1px solid #e5e7eb',
    textTransform: 'uppercase', textAlign: 'left', position: 'sticky', top: 0, background: '#f9fafb'
  },
  cartTd: { padding: '7px 10px', verticalAlign: 'middle' },
  emptyCart: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '30px', color: '#9ca3af' },
  qtyControls: { display: 'flex', alignItems: 'center', gap: '4px', justifyContent: 'center' },
  qtyInput: { width: '52px', textAlign: 'center', fontWeight: '600', fontSize: '13px', padding: '2px 2px', border: '1px solid #d1d5db', borderRadius: '4px' },
  qtyBtn: { width: '20px', height: '20px', border: '1px solid #d1d5db', borderRadius: '4px', background: '#f9fafb', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  priceInput: { width: '75px', padding: '2px 6px', border: '1px solid #16a34a', borderRadius: '4px', fontSize: '12px', textAlign: 'right' },
  removeBtn: { background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '13px', padding: '2px 4px' },
  discTag: { fontSize: '10px', background: '#fef3c7', color: '#92400e', padding: '1px 4px', borderRadius: '99px' },
  wsTag: { fontSize: '10px', background: '#fef3c7', color: '#b45309', padding: '1px 4px', borderRadius: '99px', fontWeight: 700 },
  wsCheck: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: '#b45309', marginTop: '3px', cursor: 'pointer', userSelect: 'none' },

  // ── QUICK SALE ──
  quickSaleCard: { padding: '20px' },
  quickSaleHeader: {
    display: 'flex', justifyContent: 'space-between',
    alignItems: 'flex-start', marginBottom: '14px'
  },
  quickSaleCount: {
    fontSize: '12px', fontWeight: '700',
    padding: '4px 10px', borderRadius: '99px', whiteSpace: 'nowrap'
  },
  quickSaleEmpty: {
    display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', padding: '28px', textAlign: 'center',
    border: '2px dashed #e5e7eb', borderRadius: '10px'
  },
  quickSaleGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
    gap: '10px'
  },
  qsCard: {
    position: 'relative',
    border: '1px solid #e5e7eb',
    borderRadius: '10px',
    padding: '12px 10px 10px',
    background: '#fff',
    cursor: 'pointer',
    textAlign: 'center',
    transition: 'all 0.12s',
    minHeight: '96px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: '2px'
  },
  qsCardWholesale: { border: '1px solid #fcd34d', background: '#fffdf5' },
  qsCardOut: { background: '#f9fafb', opacity: 0.65, cursor: 'not-allowed' },
  qsRemove: {
    position: 'absolute', top: '4px', right: '4px',
    width: '20px', height: '20px', lineHeight: '1',
    border: 'none', borderRadius: '50%',
    background: '#f3f4f6', color: '#6b7280',
    fontSize: '11px', cursor: 'pointer', padding: 0
  },
  qsName: {
    fontWeight: '700', fontSize: '13px', color: '#111827',
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
  },
  qsVariant: { fontSize: '11px', color: '#6b7280' },
  qsPrice: { fontWeight: '800', fontSize: '16px', marginTop: '2px' },
  qsStock: { fontSize: '10px', fontWeight: '600' },

  billField: { display: 'flex', alignItems: 'center', gap: '10px' },

  // ── WHOLESALE ──
  wholesaleBox: {
    display: 'flex', alignItems: 'center', gap: '10px',
    padding: '10px 12px', borderRadius: '8px',
    border: '1px solid #e5e7eb', background: '#f9fafb',
    cursor: 'pointer', userSelect: 'none'
  },
  wholesaleBoxOn: {
    border: '2px solid #f59e0b', background: '#fffbeb'
  },
  wholesaleTag: {
    fontSize: '10px', fontWeight: '800', letterSpacing: '0.5px',
    background: '#f59e0b', color: '#fff',
    padding: '3px 8px', borderRadius: '99px'
  },
  billLabel: { fontWeight: '600', minWidth: '72px', fontSize: '14px' },
  changeRow: { display: 'flex', justifyContent: 'space-between', fontSize: '14px', padding: '4px 0' },
  totalRow: { display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderTop: '2px solid #e5e7eb', borderBottom: '2px solid #e5e7eb', marginBottom: '4px' },
  hint: { fontSize: '10px', color: '#9ca3af', textAlign: 'center', marginTop: '4px' }
}