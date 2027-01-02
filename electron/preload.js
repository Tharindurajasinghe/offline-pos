const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('api', {
  // Auth
  login: (data) => ipcRenderer.invoke('auth:login', data),
  logout: (token) => ipcRenderer.invoke('auth:logout', token),
  verifyToken: (token) => ipcRenderer.invoke('auth:verify', token),
  checkTrial: () => ipcRenderer.invoke('auth:checkTrial'),
  activateSystem: (key) => ipcRenderer.invoke('auth:activate', key),
  activateSystemOnline: (key) => ipcRenderer.invoke('auth:activateOnline', key),   // ── ONLINE ACTIVATION ──
  getAppVersion: () => require('electron').ipcRenderer.invoke('app:getVersion'),

  // Categories
  getCategories: () => ipcRenderer.invoke('category:getAll'),
  addCategory: (data) => ipcRenderer.invoke('category:add', data),
  updateCategory: (data) => ipcRenderer.invoke('category:update', data),
  removeCategory: (id) => ipcRenderer.invoke('category:remove', id),

  // Products
  getProducts: (filters) => ipcRenderer.invoke('product:getAll', filters),
  searchProduct: (query) => ipcRenderer.invoke('product:search', query),

  // ── AUTO BACKUP ──
  getBackupStatus:   ()     => ipcRenderer.invoke('backup:getStatus'),
  saveBackupSettings:(data) => ipcRenderer.invoke('backup:saveSettings', data),
  chooseBackupFolder:()     => ipcRenderer.invoke('backup:chooseFolder'),
  runBackupNow:      ()     => ipcRenderer.invoke('backup:run'),
  findByScaleCode: (code6) => ipcRenderer.invoke('product:findByScaleCode', code6),   // ── SCALE BARCODE ──
  findByBarcode: (barcode) => ipcRenderer.invoke('product:findByBarcode', barcode),   // ── EXACT BARCODE ──
  generateScaleBarcodes: () => ipcRenderer.invoke('product:generateScaleBarcodes'),   // ── SCALE BARCODE ──
  getNextBarcodes: (count) => ipcRenderer.invoke('product:getNextBarcodes', count),   // ── SHORT BARCODES ──
  lookupBarcode: (barcode) => ipcRenderer.invoke('product:lookupBarcode', barcode),   // ADMIN BARCODE CLEANUP
  purgeBarcode: (barcode) => ipcRenderer.invoke('product:purgeBarcode', barcode),     // ADMIN BARCODE CLEANUP
  quickAddProduct: (data) => ipcRenderer.invoke('product:quickAdd', data),             // QUICK ADD (billing)
  exportPluFile: () => ipcRenderer.invoke('product:exportPluFile'),                    // ── SCALE PLU ──
  addProduct: (data) => ipcRenderer.invoke('product:add', data),
  updateProduct: (data) => ipcRenderer.invoke('product:update', data),
  removeProduct: (id) => ipcRenderer.invoke('product:remove', id),
  generateBarcodes: (productId) => ipcRenderer.invoke('product:generateBarcodes', productId),

  // Expiry dates
  getExpiryDates: (variantId) => ipcRenderer.invoke('product:getExpiry', variantId),
  addExpiryDate: (data) => ipcRenderer.invoke('product:addExpiry', data),
  updateExpiryDate: (data) => ipcRenderer.invoke('product:updateExpiry', data),
  removeExpiryDate: (id) => ipcRenderer.invoke('product:removeExpiry', id),

  // Stock
  adjustStock: (data) => ipcRenderer.invoke('product:adjustStock', data),
  getStockHistory: (productId) => ipcRenderer.invoke('product:getStockHistory', productId),   // ── STOCK CHANGE HISTORY ──
  getVariantStockHistory: (variantId) => ipcRenderer.invoke('product:getVariantStockHistory', variantId),   // ── STOCK CHANGE HISTORY (per variant) ──
  getLowStockItems: () => ipcRenderer.invoke('product:getLowStock'),
  getExpiryWarnings: () => ipcRenderer.invoke('product:getExpiryWarnings'),

  // Billing
  saveBill: (data) => ipcRenderer.invoke('billing:save', data),
  getBills: (filters) => ipcRenderer.invoke('billing:getAll', filters),
  getBillById: (id) => ipcRenderer.invoke('billing:getById', id),
  deleteBill: (id) => ipcRenderer.invoke('billing:delete', id),
  getTodaySales: () => ipcRenderer.invoke('billing:getTodaySales'),
  getTodayTotal: () => ipcRenderer.invoke('billing:getTodayTotal'),
  getCartDraft: (userId) => ipcRenderer.invoke('billing:getCartDraft', userId),
  saveCartDraft: (data) => ipcRenderer.invoke('billing:saveCartDraft', data),
  clearCartDraft: (userId) => ipcRenderer.invoke('billing:clearCartDraft', userId),

  // Summary
  getDailySummaries: () => ipcRenderer.invoke('summary:getDaily'),
  getMonthlySummaries: () => ipcRenderer.invoke('summary:getMonthly'),
  endDay: () => ipcRenderer.invoke('summary:endDay'),
  checkAutoEndDay: () => ipcRenderer.invoke('summary:checkAutoEnd'),
  getMonthlyItems: (monthLabel) => ipcRenderer.invoke('summary:getMonthlyItems', monthLabel),
  deleteDailySummary:   (dayLabel)   => ipcRenderer.invoke('summary:deleteDaily', dayLabel),     // ── DELETE SUMMARY ──
  deleteMonthlySummary: (monthLabel) => ipcRenderer.invoke('summary:deleteMonthly', monthLabel),


  // Barcodes
  getBarcodeProducts: () => ipcRenderer.invoke('barcode:getProducts'),
  printBarcodeLabel: (data) => ipcRenderer.invoke('barcode:print', data),

  // Admin
  getUsers: () => ipcRenderer.invoke('admin:getUsers'),
  addUser: (data) => ipcRenderer.invoke('admin:addUser', data),
  updateUser: (data) => ipcRenderer.invoke('admin:updateUser', data),
  removeUser: (id) => ipcRenderer.invoke('admin:removeUser', id),
  resetUserPassword: (data) => ipcRenderer.invoke('admin:resetPassword', data),
  getActivityLog: () => ipcRenderer.invoke('admin:getActivityLog'),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:getAll'),
  updateSetting: (data) => ipcRenderer.invoke('settings:update', data),
  uploadLogo: () => ipcRenderer.invoke('settings:uploadLogo'),
  backupDatabase: () => ipcRenderer.invoke('settings:backup'),
  restoreDatabase: () => ipcRenderer.invoke('settings:restore'),

  // Customer
  getAllCustomers:      ()     => ipcRenderer.invoke('customer:getAll'),
  searchCustomers:     (q)    => ipcRenderer.invoke('customer:search', q),
  getCustomerById:     (id)   => ipcRenderer.invoke('customer:getById', id),
  addCustomer:         (data) => ipcRenderer.invoke('customer:add', data),
  updateCustomer:      (data) => ipcRenderer.invoke('customer:update', data),
  removeCustomer:      (id)   => ipcRenderer.invoke('customer:remove', id),
  getCustomerBills:    (id)   => ipcRenderer.invoke('customer:getBills', id),
  addCustomerPayment:  (data) => ipcRenderer.invoke('customer:addPayment', data),
  getCustomerPayments: (id)   => ipcRenderer.invoke('customer:getPayments', id),
  saveCustomerBill:    (data) => ipcRenderer.invoke('customer:saveCustomerBill', data),
  getBillDetails: (billId) => ipcRenderer.invoke('billing:getBillDetails', billId),

  // ── QUICK SALE ──
  getQuickSale:    ()          => ipcRenderer.invoke('quicksale:getAll'),
  addQuickSale:    (variantId) => ipcRenderer.invoke('quicksale:add', variantId),
  removeQuickSale: (variantId) => ipcRenderer.invoke('quicksale:remove', variantId),

  // ── BILL DISCOUNT ── summary totals
  getDiscountByDay:   (dayLabel)   => ipcRenderer.invoke('billing:getDiscountByDay', dayLabel),
  getDiscountByMonth: (monthLabel) => ipcRenderer.invoke('billing:getDiscountByMonth', monthLabel),

  // ── RETURNS ──
  getReturnable:  (billId)     => ipcRenderer.invoke('return:getReturnable', billId),
  processReturn:  (data)       => ipcRenderer.invoke('return:process', data),
  getReturnsByDay:(dayLabel)   => ipcRenderer.invoke('return:getByDay', dayLabel),
  getReturnsByBill:(billId)    => ipcRenderer.invoke('return:getByBill', billId),   // ── RETURN ON BILL ──

  // ── EXPENSES ──
  addExpense:            (data)        => ipcRenderer.invoke('expense:add', data),
  getExpensesByDate:     (dayLabel)    => ipcRenderer.invoke('expense:getByDate', dayLabel),
  removeExpense:          (id)         => ipcRenderer.invoke('expense:remove', id),
  getExpenseTotalByDay:   (dayLabel)   => ipcRenderer.invoke('expense:getTotalByDay', dayLabel),
  getExpenseTotalByMonth: (monthLabel) => ipcRenderer.invoke('expense:getTotalByMonth', monthLabel),
  getReturnsByMonth:(monthLabel)=> ipcRenderer.invoke('return:getByMonth', monthLabel),

  // ── ORDERS ──
  createOrder:      (data) => ipcRenderer.invoke('order:create', data),
  getOrders:        ()    => ipcRenderer.invoke('order:getAll'),
  getOrderById:     (id)  => ipcRenderer.invoke('order:getById', id),
  deleteOrder:      (id)  => ipcRenderer.invoke('order:delete', id),
  completeOrder:    (id)  => ipcRenderer.invoke('order:complete', id),
  getOrderBadge:    ()    => ipcRenderer.invoke('order:badgeCount'),
  purgeExpiredOrders: ()  => ipcRenderer.invoke('order:purgeExpired'),

  // ── FOCUS FIX ──
  refocus: () => ipcRenderer.invoke('window:refocus'),
  ensureFocus: () => ipcRenderer.invoke('window:ensureFocus'),

  // invoice
  getAllInvoices:  (filters) => ipcRenderer.invoke('invoice:getAll', filters),
  getInvoiceById: (id)      => ipcRenderer.invoke('invoice:getById', id),
  addInvoice:     (data)    => ipcRenderer.invoke('invoice:add', data),
  updateInvoice:  (data)    => ipcRenderer.invoke('invoice:update', data),
  removeInvoice:  (id)      => ipcRenderer.invoke('invoice:remove', id),
  addInvoicePayment:  (data) => ipcRenderer.invoke('invoice:addPayment', data),
  getInvoicePayments: (id)   => ipcRenderer.invoke('invoice:getPayments', id),
})