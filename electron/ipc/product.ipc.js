const { v4: uuidv4 } = require('uuid')

class ProductIPC {
  // ── STOCK CHANGE HISTORY ──
  // Compute the timestamp explicitly in JS (Sri Lanka time) instead of relying
  // on the stock_adjustments.created_at column DEFAULT expression. This matches
  // the pattern already used by order.ipc.js / invoice.ipc.js and avoids any
  // dependency on how a specific SQLite build evaluates DEFAULT (datetime(...))
  // expressions on this table.
  static slNowStr() {
    return new Date(Date.now() + 5.5 * 60 * 60 * 1000)
      .toISOString().replace('T', ' ').substring(0, 19)
  }

  static register(ipcMain, db, app) {
    ipcMain.handle('product:getAll', (_, filters) => ProductIPC.getAll(db, filters))
    ipcMain.handle('product:search', (_, query) => ProductIPC.search(db, query))
    // ── SCALE BARCODE ── look up a Kg variant by its 6-digit PLU code
    ipcMain.handle('product:findByScaleCode', (_, code6) => ProductIPC.findByScaleCode(db, code6))
    // ── EXACT BARCODE ── strict lookup for scanning (barcode only, no fuzzy match)
    ipcMain.handle('product:findByBarcode', (_, barcode) => ProductIPC.findByBarcode(db, barcode))
    // ── SCALE PLU ── write the "Scale PLU.txt" file to the desktop
    ipcMain.handle('product:exportPluFile', () => ProductIPC.exportPluFile(db, app))
    ipcMain.handle('product:add', (_, data) => ProductIPC.add(db, data))
    ipcMain.handle('product:update', (_, data) => ProductIPC.update(db, data))
    ipcMain.handle('product:remove', (_, id) => ProductIPC.remove(db, id))
    ipcMain.handle('product:generateBarcodes', (_, productId) => ProductIPC.generateBarcodes(db, productId))
    // ── SCALE BARCODE ── bulk-generate 6-digit codes for all Kg variants without one
    ipcMain.handle('product:generateScaleBarcodes', () => ProductIPC.generateScaleBarcodes(db))
    // ── SHORT BARCODES ── next free 6-digit codes for the product form
    ipcMain.handle('product:getNextBarcodes', (_, count) => ProductIPC.getNextBarcodes(db, count))
    ipcMain.handle('product:lookupBarcode', (_, barcode) => ProductIPC.lookupBarcode(db, barcode))
    ipcMain.handle('product:purgeBarcode', (_, barcode) => ProductIPC.purgeBarcode(db, barcode))
    // ── QUICK ADD ── create a one-off product from the billing screen
    ipcMain.handle('product:quickAdd', (_, data) => ProductIPC.quickAdd(db, data))
    ipcMain.handle('product:getExpiry', (_, variantId) => ProductIPC.getExpiry(db, variantId))
    ipcMain.handle('product:addExpiry', (_, data) => ProductIPC.addExpiry(db, data))
    ipcMain.handle('product:updateExpiry', (_, data) => ProductIPC.updateExpiry(db, data))
    ipcMain.handle('product:removeExpiry', (_, id) => ProductIPC.removeExpiry(db, id))
    ipcMain.handle('product:adjustStock', (_, data) => ProductIPC.adjustStock(db, data))
    ipcMain.handle('product:getStockHistory', (_, productId) => ProductIPC.getStockHistory(db, productId))
    ipcMain.handle('product:getVariantStockHistory', (_, variantId) => ProductIPC.getVariantStockHistory(db, variantId))
    ipcMain.handle('product:getLowStock', () => ProductIPC.getLowStock(db))
    ipcMain.handle('product:getExpiryWarnings', () => ProductIPC.getExpiryWarnings(db))
  }

  static getAll(db, filters = {}) {
    try {
      let query = `
        SELECT
          p.id, p.product_code, p.name as product_name, p.is_active,
          c.name as category_name, c.id as category_id,
          v.id as variant_id, v.name as variant_name, v.unit,
          v.stock, v.low_stock_threshold, v.buying_price,
          v.selling_price, v.normal_price, v.wholesale_price, v.barcode, v.plu_name, v.is_active as variant_active
        FROM products p
        JOIN categories c ON p.category_id = c.id
        JOIN variants v ON v.product_id = p.id
        WHERE p.is_active = 1 AND v.is_active = 1
      `
      const params = []

      if (filters.categoryId) {
        query += ' AND p.category_id = ?'
        params.push(filters.categoryId)
      }
      if (filters.search) {
        query += ' AND (p.name LIKE ? OR p.product_code LIKE ? OR v.name LIKE ? OR v.barcode LIKE ?)'
        const s = `%${filters.search.trim()}%`
        params.push(s, s, s, s)
      }
      if (filters.lowStock) {
        query += ' AND v.stock <= v.low_stock_threshold'
      }

      query += ' ORDER BY p.product_code ASC, v.name ASC'

      const rows = db.prepare(query).all(...params)
      return { success: true, data: rows }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static search(db, query) {
    try {
      if (!query || !query.trim()) return { success: true, data: [] }

      const q = query.trim()
      // ── PRODUCT + VARIANT NAME SEARCH ── ADDED on top of the original matching.
      // When several words are typed (e.g. "soap 100g"), every word must appear
      // somewhere in "product name + variant name", in any order. The original
      // conditions below are unchanged, so nothing that matched before is lost.
      const words = q.split(/\s+/).filter(Boolean).slice(0, 6)
      const wordSql = words.map(() => "((p.name || ' ' || v.name) LIKE ?)").join(' AND ')
      const rows = db.prepare(`
        SELECT
          p.id, p.product_code, p.name as product_name,
          c.name as category_name,
          v.id as variant_id, v.name as variant_name, v.unit,
          v.stock, v.buying_price, v.selling_price, v.normal_price, v.wholesale_price, v.barcode
        FROM products p
        JOIN categories c ON p.category_id = c.id
        JOIN variants v ON v.product_id = p.id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND (
            p.product_code = ? OR
            p.name LIKE ? OR
            v.name LIKE ? OR
            v.barcode = ? OR
            (${wordSql})
          )
        ORDER BY p.product_code ASC, v.name ASC
        LIMIT 20
      `).all(q, `%${q}%`, `%${q}%`, q, ...words.map(w => `%${w}%`))

      return { success: true, data: rows }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static add(db, { name, categoryId, variants }) {
    try {
      if (!name || !name.trim()) return { success: false, message: 'Product name is required' }
      if (!categoryId) return { success: false, message: 'Category is required' }
      if (!variants || variants.length === 0) return { success: false, message: 'At least one variant is required' }

      // Generate next product code
      const last = db.prepare(
        "SELECT product_code FROM products ORDER BY CAST(product_code AS INTEGER) DESC LIMIT 1"
      ).get()
      const nextNum = last ? parseInt(last.product_code) + 1 : 1
      const productCode = String(nextNum).padStart(4, '0')

      const addProduct = db.transaction(() => {
        const productResult = db.prepare(`
          INSERT INTO products (product_code, name, category_id)
          VALUES (?, ?, ?)
        `).run(productCode, name.trim(), categoryId)

        const productId = productResult.lastInsertRowid

        for (const v of variants) {
          // Validate barcode uniqueness if provided (ignore soft-deleted rows)
          if (v.barcode) {
            const barcodeExists = db.prepare(
              'SELECT id FROM variants WHERE barcode = ? AND is_active = 1'
            ).get(v.barcode)
            if (barcodeExists) throw new Error(`Barcode ${v.barcode} already exists`)
          }

          const variantResult = db.prepare(`
            INSERT INTO variants (product_id, name, unit, stock, low_stock_threshold, buying_price, selling_price, normal_price, wholesale_price, barcode, plu_name)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            productId,
            v.name || 'Standard',
            v.unit || 'unit',
            v.stock || 0,
            v.lowStockThreshold || 5,
            v.buyingPrice || 0,
            v.sellingPrice || 0,
            v.normalPrice || 0,      // ── NORMAL PRICE ──
            v.wholesalePrice || 0,   // ── WHOLESALE ──
            v.barcode || null,
            (v.pluName || '').trim()  // ── SCALE PLU NAME ──
          )

          // ── EXPIRY DATES ON CREATE ──
          // The form collects expiry dates locally (no variant id exists yet
          // until this INSERT runs), then sends them along with the variant.
          // Insert them now that we have a real variant id.
          if (Array.isArray(v.expiryDates)) {
            const variantId = variantResult.lastInsertRowid
            for (const ed of v.expiryDates) {
              const dateStr = typeof ed === 'string' ? ed : ed.expireDate
              if (!dateStr) continue
              db.prepare(
                'INSERT INTO variant_expiry_dates (variant_id, expire_date) VALUES (?, ?)'
              ).run(variantId, dateStr)
            }
          }
        }

        return productId
      })

      const productId = addProduct()
      return { success: true, productId, productCode }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static update(db, { productId, name, categoryId, variants, updatedBy }) {
    try {
      const updateAll = db.transaction(() => {
        if (name || categoryId) {
          db.prepare(`
            UPDATE products SET
              name = COALESCE(?, name),
              category_id = COALESCE(?, category_id)
            WHERE id = ?
          `).run(name || null, categoryId || null, productId)
        }

        // ── REMOVE-VARIANT FIX ── soft-delete any existing variant of this
        // product that the user removed in the form (i.e. it's no longer in the
        // submitted list). Soft delete keeps historical bills intact.
        const submittedIds = new Set(
          variants.filter(v => v.id).map(v => Number(v.id))
        )
        const existing = db.prepare(
          'SELECT id FROM variants WHERE product_id = ? AND is_active = 1'
        ).all(productId)
        for (const row of existing) {
          if (!submittedIds.has(Number(row.id))) {
            // Soft-delete AND free its barcode so the same code can be reused
            // (a removed variant shouldn't keep reserving its barcode).
            db.prepare('UPDATE variants SET is_active = 0, barcode = NULL WHERE id = ?').run(row.id)
          }
        }

        for (const v of variants) {
          if (v.id) {
            // Update existing variant
            if (v.barcode) {
              const barcodeExists = db.prepare(
                'SELECT id FROM variants WHERE barcode = ? AND id != ? AND is_active = 1'
              ).get(v.barcode, v.id)
              if (barcodeExists) throw new Error(`Barcode ${v.barcode} already exists`)
            }

            // ── STOCK CHANGE HISTORY ──
            // Capture the stock BEFORE this update so a direct edit in the
            // product form (not the separate Stock Adjust tool) is still
            // recorded: date/time, previous → new, and the delta.
            const before = db.prepare('SELECT stock FROM variants WHERE id = ?').get(v.id)
            const previousStock = before ? before.stock : 0
            const newStock = v.stock ?? 0

            db.prepare(`
              UPDATE variants SET
                name = ?, unit = ?, stock = ?, low_stock_threshold = ?,
                buying_price = ?, selling_price = ?, normal_price = ?, wholesale_price = ?, barcode = ?, plu_name = ?
              WHERE id = ?
            `).run(
              v.name || 'Standard',
              v.unit || 'unit',
              newStock,
              v.lowStockThreshold || 5,
              v.buyingPrice || 0,
              v.sellingPrice || 0,
              v.normalPrice || 0,      // ── NORMAL PRICE ──
              v.wholesalePrice || 0,   // ── WHOLESALE ──
              v.barcode || null,
              (v.pluName || '').trim(),  // ── SCALE PLU NAME ──
              v.id
            )

            if (newStock !== previousStock) {
              db.prepare(`
                INSERT INTO stock_adjustments (variant_id, adjustment, reason, adjusted_by, previous_stock, new_stock, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
              `).run(v.id, newStock - previousStock, 'Edited via product update', updatedBy || '', previousStock, newStock, ProductIPC.slNowStr())
            }

            // ── EXPIRY DATES ── reconcile the local list against the DB for
            // this existing variant: update rows that carry a real expiry id,
            // insert rows that don't (added locally before save), and delete
            // any saved date the user removed from the local list.
            if (Array.isArray(v.expiryDates)) {
              const keepIds = new Set()
              for (const ed of v.expiryDates) {
                if (typeof ed === 'string') {
                  db.prepare('INSERT INTO variant_expiry_dates (variant_id, expire_date) VALUES (?, ?)').run(v.id, ed)
                } else if (ed.id) {
                  db.prepare('UPDATE variant_expiry_dates SET expire_date = ? WHERE id = ?').run(ed.expireDate, ed.id)
                  keepIds.add(ed.id)
                } else if (ed.expireDate) {
                  const res = db.prepare('INSERT INTO variant_expiry_dates (variant_id, expire_date) VALUES (?, ?)').run(v.id, ed.expireDate)
                  keepIds.add(res.lastInsertRowid)
                }
              }
              const existing = db.prepare('SELECT id FROM variant_expiry_dates WHERE variant_id = ?').all(v.id)
              for (const row of existing) {
                if (!keepIds.has(row.id)) {
                  db.prepare('DELETE FROM variant_expiry_dates WHERE id = ?').run(row.id)
                }
              }
            }
          } else {
            // New variant added during update
            const variantResult = db.prepare(`
              INSERT INTO variants (product_id, name, unit, stock, low_stock_threshold, buying_price, selling_price, normal_price, wholesale_price, barcode, plu_name)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              productId,
              v.name || 'Standard',
              v.unit || 'unit',
              v.stock || 0,
              v.lowStockThreshold || 5,
              v.buyingPrice || 0,
              v.sellingPrice || 0,
              v.normalPrice || 0,      // ── NORMAL PRICE ──
              v.wholesalePrice || 0,   // ── WHOLESALE ──
              v.barcode || null,
              (v.pluName || '').trim()  // ── SCALE PLU NAME ──
            )

            // ── EXPIRY DATES ON CREATE (during edit) ──
            if (Array.isArray(v.expiryDates)) {
              const variantId = variantResult.lastInsertRowid
              for (const ed of v.expiryDates) {
                const dateStr = typeof ed === 'string' ? ed : ed.expireDate
                if (!dateStr) continue
                db.prepare(
                  'INSERT INTO variant_expiry_dates (variant_id, expire_date) VALUES (?, ?)'
                ).run(variantId, dateStr)
              }
            }
          }
        }
      })

      updateAll()
      return { success: true }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static remove(db, id) {
    try {
      db.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(id)
      // Soft-delete variants AND clear their barcodes, so the same barcodes can
      // be reused when re-adding the product (a deleted product shouldn't keep
      // reserving its codes). Rows are kept (inactive) so old bills still resolve.
      db.prepare('UPDATE variants SET is_active = 0, barcode = NULL WHERE product_id = ?').run(id)
      return { success: true }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // ── QUICK ADD (billing screen) ──
  // Creates a brand-new product on the spot for an item that is not in stock yet.
  //   • category  : "QUICK ADDED" (created automatically the first time)
  //   • product id: auto-generated, exactly like a normal product (via add())
  //   • variant   : "Standard", stock 100
  //   • barcode   : optional
  // Returns the new variant in the same shape as search(), so the billing
  // screen can put it straight into the qty panel / cart.
  static quickAdd(db, { name, buyingPrice, sellingPrice, unit, barcode } = {}) {
    try {
      const productName = String(name || '').trim()
      if (!productName) return { success: false, message: 'Product name is required' }

      const buy = parseFloat(buyingPrice)
      const sell = parseFloat(sellingPrice)
      if (!isFinite(buy) || buy < 0) return { success: false, message: 'Enter a valid buying price' }
      if (!isFinite(sell) || sell <= 0) return { success: false, message: 'Enter a valid selling price' }

      const ALLOWED_UNITS = ['unit', 'items', 'kg', 'liter', 'meter', 'g', 'ml', 'pcs']
      const u = String(unit || 'unit').trim().toLowerCase()
      if (!ALLOWED_UNITS.includes(u)) return { success: false, message: 'Select a valid unit' }

      const code = String(barcode || '').trim()
      if (code) {
        // Any variant row (live OR deleted) holding this barcode blocks it,
        // because variants.barcode is UNIQUE. Give a clear message for both.
        const holder = db.prepare(`
          SELECT p.name AS product_name, v.name AS variant_name,
                 (v.is_active = 1 AND p.is_active = 1) AS live
          FROM variants v JOIN products p ON p.id = v.product_id
          WHERE TRIM(v.barcode) = ?
          LIMIT 1
        `).get(code)
        if (holder) {
          return {
            success: false,
            message: holder.live
              ? `Barcode ${code} already belongs to ${holder.product_name} - ${holder.variant_name}`
              : `Barcode ${code} is stuck on a deleted product. Remove it in Admin > Barcode Cleanup first.`
          }
        }
      }

      // "QUICK ADDED" category — find it, or create it once.
      let cat = db.prepare("SELECT id FROM categories WHERE UPPER(name) = 'QUICK ADDED'").get()
      if (!cat) {
        const r = db.prepare('INSERT INTO categories (name) VALUES (?)').run('QUICK ADDED')
        cat = { id: r.lastInsertRowid }
      }

      // Reuse the normal add() so product-id generation and validation are identical.
      const added = ProductIPC.add(db, {
        name: productName,
        categoryId: cat.id,
        variants: [{
          name: 'Standard',
          unit: u,
          stock: 100,
          buyingPrice: buy,
          sellingPrice: sell,
          barcode: code || null
        }]
      })
      if (!added.success) return added

      const row = db.prepare(`
        SELECT
          p.id, p.product_code, p.name as product_name,
          c.name as category_name,
          v.id as variant_id, v.name as variant_name, v.unit,
          v.stock, v.buying_price, v.selling_price, v.normal_price, v.wholesale_price, v.barcode
        FROM products p
        JOIN categories c ON p.category_id = c.id
        JOIN variants v ON v.product_id = p.id
        WHERE p.id = ? AND v.is_active = 1
        LIMIT 1
      `).get(added.productId)
      return { success: true, data: row }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // ── ADMIN: STUCK BARCODE CLEANUP ──
  // Variants/products deleted in older versions kept their barcode (rows are
  // only soft-deleted so old bills still resolve) and, because variants.barcode
  // is UNIQUE, that barcode could never be used again. These two functions let
  // an admin find such a barcode and release it.
  //
  // lookupBarcode: lists every variant row holding this barcode and says whether
  //   it is LIVE (shown in the Store page - must not be released here) or
  //   DELETED (hidden - safe to release).
  static lookupBarcode(db, barcode) {
    try {
      const code = String(barcode ?? '').trim()
      if (!code) return { success: false, message: 'Enter a barcode' }
      const rows = db.prepare(`
        SELECT v.id AS variant_id, v.name AS variant_name, v.barcode,
               v.is_active AS variant_active,
               p.id AS product_id, p.name AS product_name, p.product_code,
               p.is_active AS product_active
        FROM variants v
        JOIN products p ON p.id = v.product_id
        WHERE TRIM(v.barcode) = ?
      `).all(code)
      const data = rows.map(r => ({
        variantId: r.variant_id,
        productName: r.product_name,
        productCode: r.product_code,
        variantName: r.variant_name,
        barcode: r.barcode,
        live: r.variant_active === 1 && r.product_active === 1
      }))
      return { success: true, data }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // purgeBarcode: permanently clears the barcode from DELETED variants only.
  //   The variant row itself is kept (old bills reference it) but it no longer
  //   holds the barcode, so the barcode is free for a new product. A barcode
  //   that belongs to a live product is refused - delete that product/variant
  //   from the Store page first.
  static purgeBarcode(db, barcode) {
    try {
      const code = String(barcode ?? '').trim()
      if (!code) return { success: false, message: 'Enter a barcode' }
      const live = db.prepare(`
        SELECT p.name AS product_name, v.name AS variant_name
        FROM variants v JOIN products p ON p.id = v.product_id
        WHERE TRIM(v.barcode) = ? AND v.is_active = 1 AND p.is_active = 1
      `).get(code)
      if (live) {
        return {
          success: false,
          message: `This barcode belongs to a live product (${live.product_name} - ${live.variant_name}). ` +
                   'Delete that product or variant from the Store page first.'
        }
      }
      const res = db.prepare(`
        UPDATE variants SET barcode = NULL
        WHERE TRIM(barcode) = ?
          AND (is_active = 0 OR product_id IN (SELECT id FROM products WHERE is_active = 0))
      `).run(code)
      if (res.changes === 0) return { success: false, message: 'Barcode not found in the database' }
      return { success: true, message: `Barcode ${code} deleted permanently. You can use it again.`, removed: res.changes }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // ── SHORT BARCODES ──
  // Return the next N free 6-digit product barcodes (200001+), without
  // assigning them. Used by the "Generate Barcode" button in the product form,
  // so codes are short AND guaranteed not to clash with existing barcodes or
  // with the Kg scale PLU range (000100-199999).
  static getNextBarcodes(db, count) {
    try {
      const n = Math.max(1, Math.min(50, parseInt(count) || 1))
      const used = new Set(
        db.prepare("SELECT barcode FROM variants WHERE barcode IS NOT NULL AND barcode != ''")
          .all().map(r => String(r.barcode))
      )
      let next = 200001
      for (const b of used) {
        if (/^\d{6}$/.test(b)) {
          const v = parseInt(b, 10)
          if (v >= 200000 && v >= next) next = v + 1
        }
      }
      const codes = []
      while (codes.length < n && next <= 999999) {
        const code = String(next)
        if (!used.has(code)) { codes.push(code); used.add(code) }
        next++
      }
      return { success: true, codes }
    } catch (err) {
      return { success: false, message: err.message, codes: [] }
    }
  }

  static generateBarcodes(db, productId) {
    try {
      const variants = db.prepare(
        'SELECT id, barcode FROM variants WHERE product_id = ? AND is_active = 1'
      ).all(productId)

      const updateBarcode = db.prepare(
        'UPDATE variants SET barcode = ? WHERE id = ?'
      )

      // ── SHORT BARCODES ──
      // Old codes looked like "POS1758123456789123" (19 chars) which printed as a
      // very wide barcode that didn't fit a label. Now: a short 6-digit numeric
      // code, sequential from 200001. That range stays clear of the Kg scale PLU
      // codes (which run from 000100 upward), so the two never collide.
      const used = new Set(
        db.prepare("SELECT barcode FROM variants WHERE barcode IS NOT NULL AND barcode != ''")
          .all().map(r => String(r.barcode))
      )
      let next = 200001
      for (const b of used) {
        if (/^\d{6}$/.test(b)) {
          const n = parseInt(b, 10)
          if (n >= 200000 && n >= next) next = n + 1
        }
      }

      const updated = []
      for (const v of variants) {
        if (!v.barcode) {
          while (used.has(String(next)) && next <= 999999) next++
          if (next > 999999) break        // 6-digit space exhausted
          const barcode = String(next)
          used.add(barcode)
          updateBarcode.run(barcode, v.id)
          updated.push({ variantId: v.id, barcode })
          next++
        }
      }

      return { success: true, updated }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static getExpiry(db, variantId) {
    try {
      const dates = db.prepare(
        'SELECT * FROM variant_expiry_dates WHERE variant_id = ? ORDER BY expire_date ASC'
      ).all(variantId)
      return { success: true, data: dates }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static addExpiry(db, { variantId, expireDate }) {
    try {
      const result = db.prepare(
        'INSERT INTO variant_expiry_dates (variant_id, expire_date) VALUES (?, ?)'
      ).run(variantId, expireDate)
      return { success: true, id: result.lastInsertRowid }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static updateExpiry(db, { id, expireDate }) {
    try {
      db.prepare(
        'UPDATE variant_expiry_dates SET expire_date = ? WHERE id = ?'
      ).run(expireDate, id)
      return { success: true }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static removeExpiry(db, id) {
    try {
      db.prepare('DELETE FROM variant_expiry_dates WHERE id = ?').run(id)
      return { success: true }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // ── STOCK CHANGE HISTORY ──
  // All stock changes for every variant of a product — from direct edits in
  // the product form AND from the separate Stock Adjust tool, since both
  // write to the same stock_adjustments table. Newest first.
  static getStockHistory(db, productId) {
    try {
      const rows = db.prepare(`
        SELECT
          sa.id, sa.variant_id, v.name AS variant_name,
          sa.previous_stock, sa.new_stock, sa.adjustment,
          sa.reason, sa.adjusted_by, sa.created_at
        FROM stock_adjustments sa
        JOIN variants v ON v.id = sa.variant_id
        WHERE v.product_id = ?
        ORDER BY sa.created_at DESC, sa.id DESC
      `).all(productId)
      return { success: true, data: rows }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // ── STOCK CHANGE HISTORY (per variant) ──
  // Same source data as getStockHistory, scoped to ONE variant — used by the
  // 📜 icon on each variant row.
  static getVariantStockHistory(db, variantId) {
    try {
      const rows = db.prepare(`
        SELECT
          sa.id, sa.variant_id, v.name AS variant_name,
          sa.previous_stock, sa.new_stock, sa.adjustment,
          sa.reason, sa.adjusted_by, sa.created_at
        FROM stock_adjustments sa
        JOIN variants v ON v.id = sa.variant_id
        WHERE sa.variant_id = ?
        ORDER BY sa.created_at DESC, sa.id DESC
        LIMIT 50
      `).all(variantId)
      return { success: true, data: rows }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static adjustStock(db, { variantId, adjustment, reason, adjustedBy }) {
    try {
      const before = db.prepare('SELECT stock FROM variants WHERE id = ?').get(variantId)
      const previousStock = before ? before.stock : 0

      db.prepare(
        'UPDATE variants SET stock = stock + ? WHERE id = ?'
      ).run(adjustment, variantId)

      const variant = db.prepare('SELECT stock FROM variants WHERE id = ?').get(variantId)

      db.prepare(`
        INSERT INTO stock_adjustments (variant_id, adjustment, reason, adjusted_by, previous_stock, new_stock, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(variantId, adjustment, reason || '', adjustedBy || '', previousStock, variant.stock, ProductIPC.slNowStr())

      return { success: true, newStock: variant.stock }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static getLowStock(db) {
    try {
      const rows = db.prepare(`
        SELECT
          p.product_code, p.name as product_name,
          c.name as category_name,
          v.id as variant_id, v.name as variant_name,
          v.stock, v.low_stock_threshold, v.unit
        FROM variants v
        JOIN products p ON v.product_id = p.id
        JOIN categories c ON p.category_id = c.id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND v.stock <= v.low_stock_threshold
        ORDER BY v.stock ASC
      `).all()
      return { success: true, data: rows }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static getExpiryWarnings(db) {
    try {
      const warningDays = 30
      const warningDate = new Date()
      warningDate.setDate(warningDate.getDate() + warningDays)
      const warningDateStr = warningDate.toISOString().split('T')[0]
      const todayStr = new Date().toISOString().split('T')[0]

      const rows = db.prepare(`
        SELECT
          p.product_code, p.name as product_name,
          c.name as category_name,
          v.id as variant_id, v.name as variant_name,
          e.id as expiry_id, e.expire_date
        FROM variant_expiry_dates e
        JOIN variants v ON e.variant_id = v.id
        JOIN products p ON v.product_id = p.id
        JOIN categories c ON p.category_id = c.id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND e.expire_date <= ?
        ORDER BY e.expire_date ASC
      `).all(warningDateStr)

      const withStatus = rows.map(r => ({
        ...r,
        status: r.expire_date < todayStr ? 'EXPIRED' : 'EXPIRING_SOON'
      }))

      return { success: true, data: withStatus }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }
  // ── SCALE BARCODE ──
  // Find the Kg variant whose barcode matches an exact 6-digit PLU code.
  // Only Kg variants qualify (scale items); returns the same shape as search
  // so the billing screen can add it to the cart directly.
  // ── EXACT BARCODE ──
  // Strict lookup by full barcode only (no name/code fuzzy matching). Used for
  // scanning so an unknown barcode can NEVER resolve to a different product.
  // Excludes Kg items (their 6-digit code is a scale PLU, handled separately).
  static findByBarcode(db, barcode) {
    try {
      const code = String(barcode || '').trim()
      if (!code) return { success: false }
      const row = db.prepare(`
        SELECT
          p.id, p.product_code, p.name as product_name,
          c.name as category_name,
          v.id as variant_id, v.name as variant_name, v.unit,
          v.stock, v.buying_price, v.selling_price, v.normal_price, v.wholesale_price, v.barcode
        FROM products p
        JOIN categories c ON p.category_id = c.id
        JOIN variants v ON v.product_id = p.id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND v.barcode = ?
          AND LOWER(v.unit) != 'kg'
        LIMIT 1
      `).get(code)
      if (!row) return { success: false }
      return { success: true, data: row }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  static findByScaleCode(db, code6) {
    try {
      const code = String(code6 || '').trim()
      if (!code) return { success: false, message: 'No code' }
      const row = db.prepare(`
        SELECT
          p.id, p.product_code, p.name as product_name,
          c.name as category_name,
          v.id as variant_id, v.name as variant_name, v.unit,
          v.stock, v.buying_price, v.selling_price, v.normal_price, v.wholesale_price, v.barcode
        FROM products p
        JOIN categories c ON p.category_id = c.id
        JOIN variants v ON v.product_id = p.id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND LOWER(v.unit) = 'kg'
          AND v.barcode = ?
        LIMIT 1
      `).get(code)
      if (!row) return { success: false, message: 'No scale product for this code' }
      return { success: true, data: row }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

  // ── SCALE PLU ──
  // Write "Scale PLU.txt" to the user's Desktop. One line per Kg variant:
  //   barcode#ProductName VariantName#price
  // (price = the selling / "your" price, no "Rs."). Overwrites if it exists.
  static exportPluFile(db, app) {
    try {
      const fs = require('fs')
      const path = require('path')

      const rows = db.prepare(`
        SELECT p.name as product_name, v.name as variant_name,
               v.barcode, v.selling_price, v.plu_name
        FROM products p
        JOIN variants v ON v.product_id = p.id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND LOWER(v.unit) = 'kg'
          AND v.barcode IS NOT NULL AND v.barcode != ''
        ORDER BY v.barcode ASC
      `).all()

      // ── SCALE PLU ── keep ONLY real scale PLU codes: exactly 6 numeric
      // digits. System-generated barcodes look like "POS1725..." and are
      // excluded, since those products aren't sold through the scale.
      const scaleRows = rows.filter(r => /^\d{6}$/.test(String(r.barcode).trim()))

      const lines = scaleRows.map(r => {
        // ── SCALE PLU NAME ── prefer the dedicated English scale name; some
        // scales can't print Sinhala. Fall back to product (+ variant) name.
        const pluName = (r.plu_name || '').trim()
        let name
        if (pluName) {
          name = pluName
        } else {
          const vn = (r.variant_name || '').trim()
          name = (vn && vn.toLowerCase() !== 'standard')
            ? `${r.product_name} ${vn}`.trim()
            : (r.product_name || '').trim()
        }
        const price = (parseFloat(r.selling_price) || 0).toFixed(2)
        return `${r.barcode}#${name}#${price}`
      })

      const desktop = app.getPath('desktop')
      const filePath = path.join(desktop, 'Scale PLU.txt')
      // trailing newline so each record is on its own line (scale import friendly)
      fs.writeFileSync(filePath, lines.join('\r\n') + (lines.length ? '\r\n' : ''), 'utf8')

      return { success: true, path: filePath, count: scaleRows.length }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }
  // ── SCALE BARCODE ──
  // Bulk-generate unique 6-digit codes for every Kg variant that has no barcode
  // yet. Rules: only unit = Kg; skip variants that already have a barcode;
  // exactly 6 digits; never duplicate any existing barcode.
  static generateScaleBarcodes(db) {
    try {
      // Kg variants with no barcode set
      const targets = db.prepare(`
        SELECT v.id, v.barcode
        FROM variants v
        JOIN products p ON p.id = v.product_id
        WHERE p.is_active = 1 AND v.is_active = 1
          AND LOWER(v.unit) = 'kg'
          AND (v.barcode IS NULL OR v.barcode = '')
      `).all()

      // All barcodes already in use (any unit) — so a new 6-digit code can't
      // collide with anything, scale or system.
      const used = new Set(
        db.prepare(`SELECT barcode FROM variants WHERE barcode IS NOT NULL AND barcode != ''`)
          .all().map(r => String(r.barcode))
      )

      const upd = db.prepare('UPDATE variants SET barcode = ? WHERE id = ?')
      let generated = 0
      let targetCount = targets.length

      // ── SEQUENTIAL ── assign codes in order starting at 000100 (000100,
      // 000101, 000102, …) so they're easy to read and match on the scale.
      // IMPORTANT: only continue past existing codes IN THE SCALE RANGE
      // (100–199999). General product barcodes live at 200001+, so they must
      // not push scale numbering out of its range.
      let next = 100
      for (const b of used) {
        if (/^\d{6}$/.test(b)) {
          const n = parseInt(b, 10)
          if (n >= 100 && n < 200000 && n >= next) next = n + 1
        }
      }

      const tx = db.transaction(() => {
        for (const v of targets) {
          while (used.has(String(next).padStart(6, '0')) && next < 200000) next++
          if (next >= 200000) break   // end of the scale code range (000100-199999)
          const code = String(next).padStart(6, '0')
          used.add(code)
          upd.run(code, v.id)
          generated++
          next++
        }

        // ── SHORT BARCODES (all non-scale units) ── every product that still
        // has no barcode, whatever its unit (items, unit, pcs, liter, …).
        // Range 200000-299999, completely separate from the Kg scale PLU range
        // above. Kg is EXCLUDED here — it is handled by the scale block above
        // and must keep its own 000100+ numbering untouched.
        const barTargets = db.prepare(`
          SELECT v.id
          FROM variants v
          JOIN products p ON p.id = v.product_id
          WHERE p.is_active = 1 AND v.is_active = 1
            AND LOWER(v.unit) != 'kg'
            AND (v.barcode IS NULL OR v.barcode = '')
        `).all()

        let nextBar = 200000
        for (const b of used) {
          if (/^\d{6}$/.test(b)) {
            const n = parseInt(b, 10)
            if (n >= 200000 && n < 300000 && n >= nextBar) nextBar = n + 1
          }
        }
        for (const v of barTargets) {
          while (used.has(String(nextBar)) && nextBar < 300000) nextBar++
          if (nextBar >= 300000) break   // end of the short-barcode range
          const code = String(nextBar)
          used.add(code)
          upd.run(code, v.id)
          generated++
          nextBar++
        }
        targetCount += barTargets.length
      })
      tx()

      return { success: true, generated, skipped: targetCount - generated }
    } catch (err) {
      return { success: false, message: err.message }
    }
  }

}

module.exports = ProductIPC