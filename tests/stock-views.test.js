import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const backend = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  storage: { from: vi.fn() },
  auth: {
    getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
    onAuthStateChange: vi.fn(),
    updateUser: vi.fn(async () => ({ data: { user: { id: 'user-a' } }, error: null })),
    signOut: vi.fn(async () => ({ error: null }))
  }
}))

vi.mock('../Crash_Solution_Publicacion/src/lib/supabase.js', () => ({
  supabase: backend,
  isSupabaseConfigured: true
}))

import {
  appAuthState,
  handleLogout,
  renderStockScreen,
  resetAppRouter,
  setStockViewMode,
  switchActiveWorkshop
} from '../Crash_Solution_Publicacion/src/main.js'
import {
  DEFAULT_STOCK_VIEW_MODE,
  STOCK_VIEW_MODES,
  STOCK_VIEW_PREF_KEY_PREFIX,
  getStockViewPreferenceKey,
  normalizeStockViewMode,
  readStockViewPreference,
  saveStockViewPreference
} from '../Crash_Solution_Publicacion/src/lib/stock.js'
import { privateReadCache } from '../Crash_Solution_Publicacion/src/lib/scoped-cache.js'

const STYLES_CSS_PATH = resolve(process.cwd(), 'Crash_Solution_Publicacion/src/styles.css')

let stockRows
let compatRows
let movementRows
let workshopRows
let nextCreatedSeq

function buildInitialFixtures() {
  stockRows = [
    {
      id: 'item-1',
      workshop_id: 'w1',
      name: 'Barniz Bicapa 2K Alto Brillo Ultra Resistente Profesional',
      category: 'Pinturas',
      brand: 'PPG',
      sku: 'PPG-2K-01',
      description: 'Barniz bicapa transparente para cabina de pintura',
      unit: 'lt',
      location: 'Estante B · Caja 2',
      purchase_price: 18500,
      sale_price: 98765,
      quantity: 2,
      minimum_quantity: 3,
      notes: 'Mantener cerrado lejos del calor',
      archived_at: null,
      created_at: '2026-01-10T10:00:00Z'
    },
    {
      id: 'item-2',
      workshop_id: 'w1',
      name: 'Espejo Retrovisor Exterior Derecho Eléctrico',
      category: 'Repuestos',
      brand: 'Valeo',
      sku: 'ESP-VW-204R',
      description: 'Espejo eléctrico con desempañador y luz de giro',
      unit: 'un.',
      location: 'Pasillo 2 · Estante A',
      purchase_price: 42300,
      sale_price: 77777,
      quantity: 6,
      minimum_quantity: 2,
      notes: 'Proveedor oficial repuestos',
      archived_at: null,
      created_at: '2026-01-11T10:00:00Z'
    },
    {
      id: 'item-3',
      workshop_id: 'w1',
      name: 'Lija al Agua Grano 1500',
      category: 'Insumos',
      brand: '3M',
      sku: '3M-LJ-1500',
      description: 'Hoja abrasiva fina para pulido',
      unit: 'un.',
      location: 'Cajón 4',
      purchase_price: 1200,
      sale_price: 44444,
      quantity: 25,
      minimum_quantity: 10,
      notes: '',
      archived_at: null,
      created_at: '2026-01-12T10:00:00Z'
    },
    {
      id: 'item-archived',
      workshop_id: 'w1',
      name: 'Primer Discontinuado Viejo',
      category: 'Materiales',
      brand: 'Sherwin',
      sku: 'SH-OLD-99',
      description: 'Lote discontinuado',
      unit: 'lt',
      location: 'Depósito fondo',
      purchase_price: 9500,
      sale_price: 55555,
      quantity: 1,
      minimum_quantity: 2,
      notes: 'No volver a comprar',
      archived_at: '2026-01-01T00:00:00Z',
      created_at: '2025-12-01T10:00:00Z'
    },
    {
      id: 'item-w2-1',
      workshop_id: 'w2',
      name: 'Masilla Poliéster Universal Taller 2',
      category: 'Materiales',
      brand: 'Sikkens',
      sku: 'SIK-MAS-02',
      description: 'Masilla de relleno rápido',
      unit: 'kg',
      location: 'Estante Z',
      purchase_price: 15000,
      sale_price: 33333,
      quantity: 8,
      minimum_quantity: 2,
      notes: 'Stock exclusivo sucursal 2',
      archived_at: null,
      created_at: '2026-01-15T10:00:00Z'
    }
  ]

  compatRows = [
    {
      id: 'compat-1',
      stock_item_id: 'item-2',
      workshop_id: 'w1',
      vehicle_make: 'Volkswagen',
      vehicle_model: 'Vento',
      year_from: 2016,
      year_to: 2021,
      version: 'Highline',
      position: 'Delantero derecho'
    }
  ]

  movementRows = [
    {
      id: 'mov-1',
      workshop_id: 'w1',
      stock_item_id: 'item-1',
      quantity_change: 2,
      reason: 'Compra proveedor inicial',
      created_by: 'user-a',
      created_at: '2026-01-10T11:00:00Z'
    }
  ]

  workshopRows = [
    { id: 'w1', name: 'Taller Norte' },
    { id: 'w2', name: 'Taller Sur' }
  ]

  nextCreatedSeq = 1
}

function setupSupabaseMock() {
  backend.from.mockImplementation(table => {
    let operation = 'read'
    let values = null
    const filters = {}

    const execute = () => {
      if (table === 'stock_items') {
        if (operation === 'insert') {
          const created = {
            id: `item-created-${nextCreatedSeq++}`,
            archived_at: null,
            created_at: new Date().toISOString(),
            ...values
          }
          stockRows.push(created)
          return { data: { ...created }, error: null }
        }
        if (operation === 'update') {
          const target = stockRows.find(
            row =>
              String(row.id) === String(filters.id) &&
              (!filters.workshop_id || String(row.workshop_id) === String(filters.workshop_id))
          )
          if (target) Object.assign(target, values)
          return { data: target ? { ...target } : null, error: null }
        }
        const matched = stockRows
          .filter(row => !filters.workshop_id || String(row.workshop_id) === String(filters.workshop_id))
          .map(row => ({ ...row }))
        return { data: matched, error: null }
      }

      if (table === 'part_compatibility') {
        if (operation === 'delete') {
          compatRows = compatRows.filter(
            row =>
              !(
                String(row.stock_item_id) === String(filters.stock_item_id) &&
                String(row.workshop_id) === String(filters.workshop_id)
              )
          )
          return { data: [], error: null }
        }
        if (operation === 'insert') {
          const list = Array.isArray(values) ? values : [values]
          const inserted = list.map((entry, idx) => ({
            id: `compat-new-${Date.now()}-${idx}`,
            ...entry
          }))
          compatRows.push(...inserted)
          return { data: inserted, error: null }
        }
        const matched = compatRows
          .filter(row => !filters.workshop_id || String(row.workshop_id) === String(filters.workshop_id))
          .map(row => ({ ...row }))
        return { data: matched, error: null }
      }

      if (table === 'stock_movements') {
        const matched = movementRows
          .filter(row => !filters.workshop_id || String(row.workshop_id) === String(filters.workshop_id))
          .filter(row => !filters.stock_item_id || String(row.stock_item_id) === String(filters.stock_item_id))
          .map(row => ({ ...row }))
        return { data: matched, error: null }
      }

      if (table === 'workshops') {
        const matched = workshopRows.find(w => !filters.id || String(w.id) === String(filters.id)) || null
        return { data: matched ? { ...matched } : null, error: null }
      }

      return { data: [], error: null }
    }

    const query = {
      select: () => query,
      order: () => query,
      limit: () => query,
      eq: (field, value) => {
        filters[field] = value
        return query
      },
      insert: input => {
        operation = 'insert'
        values = input
        return query
      },
      update: input => {
        operation = 'update'
        values = input
        return query
      },
      delete: () => {
        operation = 'delete'
        return query
      },
      range: async (from = 0, to = 999) => {
        const res = execute()
        if (Array.isArray(res.data)) {
          return { data: res.data.slice(from, to + 1), error: res.error }
        }
        return res
      },
      single: async () => execute(),
      maybeSingle: async () => execute(),
      then: (resolvePromise, rejectPromise) => Promise.resolve(execute()).then(resolvePromise, rejectPromise)
    }

    return query
  })

  backend.rpc.mockImplementation(async (name, args) => {
    if (name === 'record_stock_movement') {
      const target = stockRows.find(row => String(row.id) === String(args.p_item_id))
      if (!target) return { data: null, error: new Error('Producto no encontrado') }
      target.quantity = Math.round((Number(target.quantity || 0) + Number(args.p_quantity || 0)) * 100) / 100
      movementRows.unshift({
        id: `mov-${Date.now()}`,
        workshop_id: target.workshop_id,
        stock_item_id: target.id,
        quantity_change: args.p_quantity,
        reason: args.p_reason,
        created_by: appAuthState.user?.id || 'user-a',
        created_at: new Date().toISOString()
      })
      return { data: { ...target }, error: null }
    }
    return { data: null, error: null }
  })
}

function resetAppStateForUser(userId = 'user-a', workshopId = 'w1') {
  Object.assign(appAuthState, {
    session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: userId } },
    user: { id: userId, email: `${userId}@taller.test` },
    activeWorkshopId: workshopId,
    activeWorkshopProfile: workshopRows.find(w => w.id === workshopId) || null,
    memberships: [
      { workshop_id: 'w1', role: 'owner', workshop: { id: 'w1', name: 'Taller Norte' } },
      { workshop_id: 'w2', role: 'owner', workshop: { id: 'w2', name: 'Taller Sur' } }
    ],
    editingStockItem: null,
    movementTargetItem: null,
    draftCompatibilities: [],
    stockItems: [],
    stockMovements: [],
    stockFilters: {
      search: '',
      category: '',
      brand: '',
      status: 'active',
      vehicleMake: '',
      vehicleModel: '',
      vehicleYear: ''
    },
    stockVisibleCount: 40,
    stockRenderFilterKey: '',
    stockViewMode: DEFAULT_STOCK_VIEW_MODE,
    stockViewModeUserId: null,
    expandedStockItemIds: new Set()
  })
}

function mountStockDom() {
  document.body.innerHTML = `
    <header id="appHeader"><nav id="headerNavActions"></nav></header>
    <main>
      <section id="jobsScreen" hidden></section>
      <section id="workScreen" hidden></section>
      <section id="profileScreen" hidden></section>
      <section id="adminScreen" hidden></section>
      <section id="settingsScreen" hidden></section>
      <section id="stockScreen"></section>
    </main>
  `
}

beforeEach(() => {
  localStorage.clear()
  privateReadCache.clear()
  resetAppRouter()
  vi.clearAllMocks()
  buildInitialFixtures()
  setupSupabaseMock()
  mountStockDom()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  resetAppStateForUser('user-a', 'w1')
})

afterEach(() => {
  localStorage.clear()
  privateReadCache.clear()
  resetAppRouter()
  window.location.hash = ''
  delete HTMLElement.prototype.scrollIntoView
})

// ============================================================================
// 1. Preference persistence unit tests (src/lib/stock.js)
// ============================================================================
describe('1. Preferencia de vista de stock — unidad y persistencia (src/lib/stock.js)', () => {
  it('expone STOCK_VIEW_MODES congelado, DEFAULT_STOCK_VIEW_MODE y prefijo de clave', () => {
    expect(STOCK_VIEW_MODES).toEqual(['list', 'grid'])
    expect(Object.isFrozen(STOCK_VIEW_MODES)).toBe(true)
    expect(DEFAULT_STOCK_VIEW_MODE).toBe('list')
    expect(STOCK_VIEW_PREF_KEY_PREFIX).toBe('mitaller_stock_view_mode:')
  })

  it('normaliza modos válidos y cae a "list" ante valores desconocidos, vacíos o corruptos', () => {
    expect(normalizeStockViewMode('grid')).toBe('grid')
    expect(normalizeStockViewMode(' GRID ')).toBe('grid')
    expect(normalizeStockViewMode('list')).toBe('list')
    expect(normalizeStockViewMode('  LiSt  ')).toBe('list')
    expect(normalizeStockViewMode('cards')).toBe('list')
    expect(normalizeStockViewMode('')).toBe('list')
    expect(normalizeStockViewMode('   ')).toBe('list')
    expect(normalizeStockViewMode(null)).toBe('list')
    expect(normalizeStockViewMode(undefined)).toBe('list')
    expect(normalizeStockViewMode(123)).toBe('list')
    expect(normalizeStockViewMode({ mode: 'grid' })).toBe('list')
  })

  it('genera clave por usuario recortando espacios y devuelve null sin escribir clave anónima', () => {
    expect(getStockViewPreferenceKey('  user-42  ')).toBe('mitaller_stock_view_mode:user-42')
    expect(getStockViewPreferenceKey('')).toBeNull()
    expect(getStockViewPreferenceKey('   ')).toBeNull()
    expect(getStockViewPreferenceKey(null)).toBeNull()
    expect(getStockViewPreferenceKey(undefined)).toBeNull()

    const mockStorage = {
      getItem: vi.fn(),
      setItem: vi.fn()
    }
    expect(saveStockViewPreference('', 'grid', mockStorage)).toBe('grid')
    expect(saveStockViewPreference('   ', 'grid', mockStorage)).toBe('grid')
    expect(saveStockViewPreference(null, 'grid', mockStorage)).toBe('grid')
    expect(mockStorage.setItem).not.toHaveBeenCalled()
    expect(readStockViewPreference('', mockStorage)).toBe('list')
    expect(mockStorage.getItem).not.toHaveBeenCalled()
  })

  it('aísla preferencias por usuario, persiste entre recargas y resiste datos corruptos o errores de storage', () => {
    saveStockViewPreference('user-a', 'grid')
    saveStockViewPreference('user-b', 'list')

    expect(localStorage.getItem('mitaller_stock_view_mode:user-a')).toBe('grid')
    expect(localStorage.getItem('mitaller_stock_view_mode:user-b')).toBe('list')
    expect(readStockViewPreference('user-a')).toBe('grid')
    expect(readStockViewPreference('user-b')).toBe('list')
    expect(readStockViewPreference('user-c')).toBe('list')

    // Datos corruptos almacenados -> fallback seguro a 'list'
    localStorage.setItem('mitaller_stock_view_mode:user-corrupt', '{"broken":true}')
    expect(readStockViewPreference('user-corrupt')).toBe('list')

    // Storage que lanza excepciones (modo privado / cuota) -> nunca rompe y devuelve fallback
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      }
    }
    expect(() => saveStockViewPreference('user-a', 'grid', throwingStorage)).not.toThrow()
    expect(saveStockViewPreference('user-a', 'grid', throwingStorage)).toBe('grid')
    expect(readStockViewPreference('user-a', throwingStorage)).toBe('list')
    expect(readStockViewPreference('user-a', null)).toBe('list')
  })
})

// ============================================================================
// 2. Default view & segmented selector (#stockViewSwitcher)
// ============================================================================
describe('2. Vista por defecto y selector segmentado (#stockViewSwitcher)', () => {
  it('inicia en vista Lista por defecto, fuera de .stock-summary-stats, con ARIA, indicador e iconos SVG correctos', async () => {
    await renderStockScreen()

    const summaryStats = document.querySelector('.stock-summary-stats')
    expect(summaryStats.children).toHaveLength(2)

    const switcher = document.getElementById('stockViewSwitcher')
    expect(switcher).not.toBeNull()
    expect(summaryStats.contains(switcher)).toBe(false)
    expect(switcher.getAttribute('role')).toBe('radiogroup')
    expect(switcher.getAttribute('aria-labelledby')).toBe('stockViewModeLabel')
    expect(switcher.dataset.activeView).toBe('list')

    const indicator = switcher.querySelector('.stock-view-indicator')
    expect(indicator).not.toBeNull()
    expect(indicator.getAttribute('aria-hidden')).toBe('true')

    const listBtn = document.getElementById('stockViewListBtn')
    const gridBtn = document.getElementById('stockViewGridBtn')
    expect(listBtn.getAttribute('role')).toBe('radio')
    expect(listBtn.getAttribute('aria-checked')).toBe('true')
    expect(listBtn.getAttribute('tabindex')).toBe('0')
    expect(listBtn.classList.contains('is-active')).toBe(true)
    expect(listBtn.textContent.trim()).toBe('Lista')

    expect(gridBtn.getAttribute('role')).toBe('radio')
    expect(gridBtn.getAttribute('aria-checked')).toBe('false')
    expect(gridBtn.getAttribute('tabindex')).toBe('-1')
    expect(gridBtn.classList.contains('is-active')).toBe(false)
    expect(gridBtn.textContent.trim()).toBe('Cuadrícula')

    // Iconos SVG inline: lista + cuadrícula 2x2 con 4 <rect>
    const listSvg = listBtn.querySelector('svg.stock-view-icon-list')
    expect(listSvg).not.toBeNull()
    expect(listSvg.querySelectorAll('rect').length).toBeGreaterThanOrEqual(3)

    const gridSvg = gridBtn.querySelector('svg.stock-view-icon-grid')
    expect(gridSvg).not.toBeNull()
    expect(gridSvg.querySelectorAll('rect')).toHaveLength(4)

    const container = document.getElementById('stockItemsGrid')
    expect(container.classList.contains('stock-list')).toBe(true)
    expect(container.classList.contains('stock-view-list')).toBe(true)
    expect(container.dataset.stockView).toBe('list')
  })

  it('al hacer clic en Cuadrícula cambia atributos ARIA, clases, animación .is-view-entering y persiste en localStorage', async () => {
    await renderStockScreen()

    const switcher = document.getElementById('stockViewSwitcher')
    const listBtn = document.getElementById('stockViewListBtn')
    const gridBtn = document.getElementById('stockViewGridBtn')
    const container = document.getElementById('stockItemsGrid')

    gridBtn.click()

    expect(switcher.dataset.activeView).toBe('grid')
    expect(gridBtn.getAttribute('aria-checked')).toBe('true')
    expect(gridBtn.getAttribute('tabindex')).toBe('0')
    expect(gridBtn.classList.contains('is-active')).toBe(true)
    expect(listBtn.getAttribute('aria-checked')).toBe('false')
    expect(listBtn.getAttribute('tabindex')).toBe('-1')
    expect(listBtn.classList.contains('is-active')).toBe(false)

    expect(container.classList.contains('stock-grid')).toBe(true)
    expect(container.classList.contains('stock-view-grid')).toBe(true)
    expect(container.classList.contains('is-view-entering')).toBe(true)
    expect(container.dataset.stockView).toBe('grid')
    expect(localStorage.getItem('mitaller_stock_view_mode:user-a')).toBe('grid')

    // Al finalizar la animación se limpia la clase .is-view-entering
    container.dispatchEvent(new Event('animationend'))
    expect(container.classList.contains('is-view-entering')).toBe(false)

    // Volver a Lista vuelve a actualizar todo y persiste 'list'
    listBtn.click()
    expect(switcher.dataset.activeView).toBe('list')
    expect(container.classList.contains('stock-list')).toBe(true)
    expect(container.classList.contains('stock-view-list')).toBe(true)
    expect(container.classList.contains('is-view-entering')).toBe(true)
    expect(container.dataset.stockView).toBe('list')
    expect(localStorage.getItem('mitaller_stock_view_mode:user-a')).toBe('list')
  })
})

// ============================================================================
// 3. Vista Lista — Compact Expandable Rows
// ============================================================================
describe('3. Vista Lista — filas compactas expandibles y preservación de detalles', () => {
  it('muestra inicialmente filas contraídas con SOLO nombre + chevron y acciones fuera de foco por teclado', async () => {
    await renderStockScreen()

    const items = [...document.querySelectorAll('#stockItemsGrid .stock-list-item')]
    expect(items).toHaveLength(3) // 3 activos en w1 (el archivado no se muestra en estado 'active')

    const firstArticle = document.querySelector('[data-stock-item-id="item-1"]')
    expect(firstArticle.classList.contains('stock-card')).toBe(true)
    expect(firstArticle.classList.contains('low-stock')).toBe(true)
    expect(firstArticle.classList.contains('is-expanded')).toBe(false)

    const trigger = firstArticle.querySelector('.stock-list-trigger')
    expect(trigger).not.toBeNull()
    expect(trigger.children).toHaveLength(2)
    expect(trigger.children[0].classList.contains('stock-list-item-name')).toBe(true)
    expect(trigger.children[1].classList.contains('stock-list-chevron')).toBe(true)
    // El disparador compacto muestra únicamente el nombre del producto (sin precios, stock ni badges)
    expect(trigger.textContent.trim()).toBe('Barniz Bicapa 2K Alto Brillo Ultra Resistente Profesional')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    const panelId = trigger.getAttribute('aria-controls')
    const panel = document.getElementById(panelId)
    expect(panel).not.toBeNull()
    expect(panel.getAttribute('aria-hidden')).toBe('true')
    expect(panel.getAttribute('role')).toBe('region')
    expect(panel.getAttribute('aria-labelledby')).toBe(trigger.id)

    const collapsedActions = [...panel.querySelectorAll('.stock-card-actions button')]
    expect(collapsedActions).toHaveLength(3)
    for (const btn of collapsedActions) {
      expect(btn.getAttribute('tabindex')).toBe('-1')
    }
  })

  it('expande y contrae individualmente por clic y teclado (Enter y Space) permitiendo múltiples productos abiertos simultáneamente', async () => {
    await renderStockScreen()

    const art1 = document.querySelector('[data-stock-item-id="item-1"]')
    const art2 = document.querySelector('[data-stock-item-id="item-2"]')
    const art3 = document.querySelector('[data-stock-item-id="item-3"]')
    const trig1 = art1.querySelector('.stock-list-trigger')
    const trig2 = art2.querySelector('.stock-list-trigger')
    const trig3 = art3.querySelector('.stock-list-trigger')

    // Clic expande SOLO item-1
    trig1.click()
    expect(art1.classList.contains('is-expanded')).toBe(true)
    expect(trig1.getAttribute('aria-expanded')).toBe('true')
    expect(art1.querySelector('.stock-list-item-collapse').getAttribute('aria-hidden')).toBe('false')
    for (const btn of art1.querySelectorAll('.stock-card-actions button')) {
      expect(btn.hasAttribute('tabindex')).toBe(false)
    }
    expect(art2.classList.contains('is-expanded')).toBe(false)
    expect(art3.classList.contains('is-expanded')).toBe(false)

    // Teclado Enter expande item-2 manteniendo item-1 abierto
    trig2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(art1.classList.contains('is-expanded')).toBe(true)
    expect(art2.classList.contains('is-expanded')).toBe(true)
    expect(trig2.getAttribute('aria-expanded')).toBe('true')

    // Teclado Space expande item-3 manteniendo los 3 abiertos
    trig3.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    expect(art1.classList.contains('is-expanded')).toBe(true)
    expect(art2.classList.contains('is-expanded')).toBe(true)
    expect(art3.classList.contains('is-expanded')).toBe(true)

    // Contraer item-1 mantiene item-2 e item-3 abiertos y restaura tabindex="-1" en item-1
    trig1.click()
    expect(art1.classList.contains('is-expanded')).toBe(false)
    expect(trig1.getAttribute('aria-expanded')).toBe('false')
    expect(art1.querySelector('.stock-list-item-collapse').getAttribute('aria-hidden')).toBe('true')
    for (const btn of art1.querySelectorAll('.stock-card-actions button')) {
      expect(btn.getAttribute('tabindex')).toBe('-1')
    }
    expect(art2.classList.contains('is-expanded')).toBe(true)
    expect(art3.classList.contains('is-expanded')).toBe(true)

    // Filtrar y re-renderizar mantiene item-2 expandido por su ID estable
    const searchInput = document.getElementById('stockSearchInput')
    searchInput.value = 'Espejo'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    const filteredArt2 = document.querySelector('[data-stock-item-id="item-2"]')
    expect(filteredArt2).not.toBeNull()
    expect(filteredArt2.classList.contains('is-expanded')).toBe(true)
    expect(filteredArt2.querySelector('.stock-list-trigger').getAttribute('aria-expanded')).toBe('true')

    // Limpiar filtros mantiene item-2 e item-3 expandidos e item-1 contraído
    document.getElementById('clearStockFiltersBtn').click()
    expect(document.querySelector('[data-stock-item-id="item-1"]').classList.contains('is-expanded')).toBe(false)
    expect(document.querySelector('[data-stock-item-id="item-2"]').classList.contains('is-expanded')).toBe(true)
    expect(document.querySelector('[data-stock-item-id="item-3"]').classList.contains('is-expanded')).toBe(true)
  })

  it('preserva todos los detalles y acciones al expandir sin duplicar título y ocultando precio de venta y valorizaciones', async () => {
    await renderStockScreen()

    const art1 = document.querySelector('[data-stock-item-id="item-1"]')
    const art2 = document.querySelector('[data-stock-item-id="item-2"]')
    art1.querySelector('.stock-list-trigger').click()
    art2.querySelector('.stock-list-trigger').click()

    const body1 = art1.querySelector('.stock-list-item-body')
    const body2 = art2.querySelector('.stock-list-item-body')

    // No duplica el título del producto dentro del cuerpo expandido
    expect(body1.querySelector('.stock-card-title')).toBeNull()
    expect(body1.querySelector('h3')).toBeNull()
    expect(body2.querySelector('.stock-card-title')).toBeNull()

    // Todos los detalles del producto 1 (con alerta de stock bajo)
    expect(body1.textContent).toContain('Pinturas')
    expect(body1.textContent).toContain('PPG')
    expect(body1.textContent).toContain('PPG-2K-01')
    expect(body1.textContent).toContain('2 lt')
    expect(body1.textContent).toContain('Precio de compra')
    expect(body1.textContent).toContain('$ 18.500')
    expect(body1.textContent).toContain('Stock bajo (mín. 3)')
    expect(body1.textContent).toContain('Estante B · Caja 2')
    expect(body1.textContent).toContain('Barniz bicapa transparente para cabina de pintura')
    expect(body1.textContent).toContain('Mantener cerrado lejos del calor')
    expect(body1.querySelector('[data-mov-item="item-1"]').textContent).toContain('± Movimiento')
    expect(body1.querySelector('[data-edit-item="item-1"]').textContent).toContain('Editar')
    expect(body1.querySelector('[data-archive-item="item-1"]').textContent).toContain('Archivar')

    // Compatibilidades en producto 2
    expect(body2.textContent).toContain('Volkswagen Vento (2016–2021 · Highline · Delantero derecho)')
    expect(body2.textContent).toContain('$ 42.300')

    // Privacidad: sin precio de venta ni valorizaciones
    const screen = document.getElementById('stockScreen')
    expect(document.getElementById('stSalePrice')).toBeNull()
    expect(screen.textContent).not.toMatch(/precio.*venta|valorizad|cotización|valor total/i)
    expect(screen.textContent).not.toContain('98.765')
    expect(screen.textContent).not.toContain('98765')
    expect(screen.textContent).not.toContain('77.777')
    expect(screen.textContent).not.toContain('77777')
  })
})

// ============================================================================
// 4. Vista Cuadrícula — Cards
// ============================================================================
describe('4. Vista Cuadrícula — tarjetas no colapsables con información completa inmediata', () => {
  it('renderiza tarjetas .stock-card con .stock-card-title, cero .stock-list-trigger y sin precios de venta', async () => {
    await renderStockScreen()
    document.getElementById('stockViewGridBtn').click()

    const grid = document.getElementById('stockItemsGrid')
    expect(grid.querySelectorAll('.stock-list-trigger')).toHaveLength(0)
    expect(grid.querySelectorAll('.stock-list-item-collapse')).toHaveLength(0)

    const cards = [...grid.querySelectorAll('.stock-card[data-stock-view-item="grid"]')]
    expect(cards).toHaveLength(3)

    const card1 = grid.querySelector('[data-stock-item-id="item-1"]')
    const card2 = grid.querySelector('[data-stock-item-id="item-2"]')
    expect(card1.querySelector('.stock-card-title').textContent.trim()).toBe(
      'Barniz Bicapa 2K Alto Brillo Ultra Resistente Profesional'
    )
    expect(card1.classList.contains('low-stock')).toBe(true)
    expect(card1.textContent).toContain('Precio de compra')
    expect(card1.textContent).toContain('$ 18.500')
    expect(card1.textContent).toContain('Estante B · Caja 2')
    expect(card1.querySelector('[data-mov-item="item-1"]').hasAttribute('tabindex')).toBe(false)
    expect(card2.textContent).toContain('Volkswagen Vento')

    const screen = document.getElementById('stockScreen')
    expect(screen.textContent).not.toMatch(/precio.*venta|valorizad|cotización|valor total/i)
    expect(screen.textContent).not.toContain('98.765')
    expect(screen.textContent).not.toContain('77.777')
  })
})

// ============================================================================
// 5. Editing expanded item & preserving unsaved forms across view switches / toggles
// ============================================================================
describe('5. Edición de ítems expandidos y preservación de borradores sin guardar', () => {
  it('mantiene 100% intactos los cambios sin guardar en #stockItemForm al cambiar de vista, expandir filas y limpiar filtros', async () => {
    await renderStockScreen()

    // Expandir item-1 en Lista y pulsar Editar
    const art1 = document.querySelector('[data-stock-item-id="item-1"]')
    art1.querySelector('.stock-list-trigger').click()
    art1.querySelector('[data-edit-item="item-1"]').click()

    await vi.waitFor(() => {
      expect(document.getElementById('stockFormDetails').open).toBe(true)
      expect(document.getElementById('stName').value).toBe('Barniz Bicapa 2K Alto Brillo Ultra Resistente Profesional')
    })

    // Modificar campos sin guardar
    document.getElementById('stName').value = 'Barniz Editado Sin Guardar'
    document.getElementById('stPurchasePrice').value = '21900'
    document.getElementById('stNotes').value = 'Borrador importante que no debe perderse'

    // Cambiar Lista -> Cuadrícula -> Lista
    document.getElementById('stockViewGridBtn').click()
    expect(document.getElementById('stockFormDetails').open).toBe(true)
    expect(document.getElementById('stName').value).toBe('Barniz Editado Sin Guardar')
    expect(document.getElementById('stPurchasePrice').value).toBe('21900')
    expect(document.getElementById('stNotes').value).toBe('Borrador importante que no debe perderse')

    document.getElementById('stockViewListBtn').click()
    // Expandir y contraer otra fila en Lista
    const trig2 = document.querySelector('[data-stock-item-id="item-2"] .stock-list-trigger')
    trig2.click()
    trig2.click()

    // Aplicar filtro y luego pulsar Limpiar filtros
    const search = document.getElementById('stockSearchInput')
    search.value = 'Lija'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    document.getElementById('clearStockFiltersBtn').click()

    expect(document.getElementById('stockFormDetails').open).toBe(true)
    expect(document.getElementById('stName').value).toBe('Barniz Editado Sin Guardar')
    expect(document.getElementById('stPurchasePrice').value).toBe('21900')
    expect(document.getElementById('stNotes').value).toBe('Borrador importante que no debe perderse')
  })

  it('preserva borradores de #stockMovementForm al cambiar vista y al abrir/cerrar el formulario de producto', async () => {
    await renderStockScreen()

    // Abrir panel de movimiento para item-1
    document.querySelector('[data-stock-item-id="item-1"] .stock-list-trigger').click()
    document.querySelector('[data-mov-item="item-1"]').click()

    await vi.waitFor(() => {
      expect(document.getElementById('stockMovementPanel').hidden).toBe(false)
      expect(document.getElementById('stockMovementForm')).not.toBeNull()
    })

    // Cargar borrador de movimiento sin enviar
    document.getElementById('movDirection').value = 'out'
    document.getElementById('movQuantity').value = '1.5'
    document.getElementById('movReason').value = 'Uso parcial en patente AB 123 CD'

    // Cambiar Lista -> Cuadrícula -> Lista
    document.getElementById('stockViewGridBtn').click()
    document.getElementById('stockViewListBtn').click()
    expect(document.getElementById('movDirection').value).toBe('out')
    expect(document.getElementById('movQuantity').value).toBe('1.5')
    expect(document.getElementById('movReason').value).toBe('Uso parcial en patente AB 123 CD')

    // Abrir edición de otro producto (dispara renderStockScreen con preserveMovementForm: true)
    document.querySelector('[data-edit-item="item-2"]').click()
    await vi.waitFor(() => expect(document.getElementById('stName').value).toContain('Espejo'))
    expect(document.getElementById('stockMovementPanel').hidden).toBe(false)
    expect(document.getElementById('movDirection').value).toBe('out')
    expect(document.getElementById('movQuantity').value).toBe('1.5')
    expect(document.getElementById('movReason').value).toBe('Uso parcial en patente AB 123 CD')

    // Cancelar edición de producto también mantiene el borrador de movimiento
    document.getElementById('cancelEditStockBtn').click()
    await vi.waitFor(() => expect(document.getElementById('cancelEditStockBtn')).toBeNull())
    expect(document.getElementById('movQuantity').value).toBe('1.5')
    expect(document.getElementById('movReason').value).toBe('Uso parcial en patente AB 123 CD')
  })

  it('preserva borrador de alta de nuevo producto al abrir y cerrar el panel de Movimientos', async () => {
    await renderStockScreen()

    const details = document.getElementById('stockFormDetails')
    details.open = true
    document.getElementById('stName').value = 'Nuevo Producto Borrador'
    document.getElementById('stPurchasePrice').value = '9900'
    document.getElementById('stNotes').value = 'Nota del borrador de alta'

    // Abrir movimiento en item-2
    document.querySelector('[data-mov-item="item-2"]').click()
    await vi.waitFor(() => expect(document.getElementById('stockMovementPanel').hidden).toBe(false))

    expect(document.getElementById('stockFormDetails').open).toBe(true)
    expect(document.getElementById('stName').value).toBe('Nuevo Producto Borrador')
    expect(document.getElementById('stPurchasePrice').value).toBe('9900')
    expect(document.getElementById('stNotes').value).toBe('Nota del borrador de alta')

    // Cerrar panel de movimiento
    document.getElementById('closeMovementPanelBtn').click()
    await vi.waitFor(() => expect(document.getElementById('stockMovementPanel').hidden).toBe(true))

    expect(document.getElementById('stockFormDetails').open).toBe(true)
    expect(document.getElementById('stName').value).toBe('Nuevo Producto Borrador')
    expect(document.getElementById('stPurchasePrice').value).toBe('9900')
    expect(document.getElementById('stNotes').value).toBe('Nota del borrador de alta')
  })
})

// ============================================================================
// 6. Keyboard navigation & accessibility on #stockViewSwitcher
// ============================================================================
describe('6. Navegación por teclado y accesibilidad en #stockViewSwitcher', () => {
  it('soporta ArrowRight, ArrowLeft, ArrowDown, ArrowUp, Home y End actualizando foco, aria-checked y roving tabindex', async () => {
    await renderStockScreen()

    const switcher = document.getElementById('stockViewSwitcher')
    const listBtn = document.getElementById('stockViewListBtn')
    const gridBtn = document.getElementById('stockViewGridBtn')

    const fireKey = (target, key) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }

    listBtn.focus()
    expect(document.activeElement).toBe(listBtn)

    // ArrowRight: list -> grid
    fireKey(listBtn, 'ArrowRight')
    expect(switcher.dataset.activeView).toBe('grid')
    expect(document.activeElement).toBe(gridBtn)
    expect(gridBtn.getAttribute('aria-checked')).toBe('true')
    expect(gridBtn.getAttribute('tabindex')).toBe('0')
    expect(listBtn.getAttribute('aria-checked')).toBe('false')
    expect(listBtn.getAttribute('tabindex')).toBe('-1')

    // ArrowLeft: grid -> list
    fireKey(gridBtn, 'ArrowLeft')
    expect(switcher.dataset.activeView).toBe('list')
    expect(document.activeElement).toBe(listBtn)
    expect(listBtn.getAttribute('aria-checked')).toBe('true')
    expect(listBtn.getAttribute('tabindex')).toBe('0')

    // ArrowDown: list -> grid
    fireKey(listBtn, 'ArrowDown')
    expect(switcher.dataset.activeView).toBe('grid')
    expect(document.activeElement).toBe(gridBtn)

    // ArrowUp: grid -> list
    fireKey(gridBtn, 'ArrowUp')
    expect(switcher.dataset.activeView).toBe('list')
    expect(document.activeElement).toBe(listBtn)

    // End -> última opción (grid)
    fireKey(listBtn, 'End')
    expect(switcher.dataset.activeView).toBe('grid')
    expect(document.activeElement).toBe(gridBtn)
    expect(gridBtn.getAttribute('aria-checked')).toBe('true')

    // Home -> primera opción (list)
    fireKey(gridBtn, 'Home')
    expect(switcher.dataset.activeView).toBe('list')
    expect(document.activeElement).toBe(listBtn)
    expect(listBtn.getAttribute('aria-checked')).toBe('true')
  })
})

// ============================================================================
// 7. Per-user isolation & session/workshop lifecycle
// ============================================================================
describe('7. Aislamiento por usuario y ciclo de vida de sesión y taller', () => {
  it('aísla la preferencia entre user-a y user-b tras cierre de sesión y la recupera al volver user-a', async () => {
    await renderStockScreen()
    expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe('list')

    // Usuario A cambia a Cuadrícula
    document.getElementById('stockViewGridBtn').click()
    expect(localStorage.getItem('mitaller_stock_view_mode:user-a')).toBe('grid')
    expect(appAuthState.stockViewMode).toBe('grid')

    // Logout real: limpia memoria pero conserva preferencia persistida de user-a en localStorage
    await handleLogout()
    expect(appAuthState.user).toBeNull()
    expect(appAuthState.stockViewMode).toBe('list')
    expect(appAuthState.stockViewModeUserId).toBeNull()
    expect(localStorage.getItem('mitaller_stock_view_mode:user-a')).toBe('grid')

    // Inicia sesión Usuario B: debe recibir 'list' por defecto (no hereda 'grid' de user-a)
    mountStockDom()
    resetAppStateForUser('user-b', 'w1')
    await renderStockScreen()
    expect(document.getElementById('stockViewSwitcher').dataset.activeView).toBe('list')
    expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe('list')
    expect(localStorage.getItem('mitaller_stock_view_mode:user-b')).toBeNull()

    // Vuelve Usuario A: recupera 'grid' automáticamente desde localStorage
    resetAppStateForUser('user-a', 'w1')
    await renderStockScreen()
    expect(document.getElementById('stockViewSwitcher').dataset.activeView).toBe('grid')
    expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe('grid')
    expect(document.getElementById('stockViewGridBtn').getAttribute('aria-checked')).toBe('true')
  })

  it('mantiene la preferencia de vista del usuario al cambiar de taller pero limpia los ítems expandidos (aislamiento por taller)', async () => {
    window.location.hash = '#/stock'
    await renderStockScreen()

    // Expandir un ítem en Lista dentro de Taller 1 (w1)
    document.querySelector('[data-stock-item-id="item-1"] .stock-list-trigger').click()
    expect(appAuthState.expandedStockItemIds.has('item-1')).toBe(true)

    // Cambiar a Cuadrícula para user-a
    setStockViewMode('grid')
    expect(appAuthState.stockViewMode).toBe('grid')

    // Cambiar al Taller 2 (w2) estando en Stock
    const switched = await switchActiveWorkshop('w2')
    expect(switched).toBe(true)

    // Mantiene preferencia 'grid' del mismo usuario, limpia expandedStockItemIds y carga stock de w2
    expect(appAuthState.stockViewMode).toBe('grid')
    expect(appAuthState.expandedStockItemIds.size).toBe(0)
    expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe('grid')
    expect(document.querySelector('[data-stock-item-id="item-w2-1"]')).not.toBeNull()
    expect(document.querySelector('[data-stock-item-id="item-1"]')).toBeNull()

    // Al volver a w1 y cambiar a Lista, item-1 está contraído (no arrastró expansión previa al cambio de taller)
    await switchActiveWorkshop('w1')
    expect(appAuthState.stockViewMode).toBe('grid')
    setStockViewMode('list')
    const item1AfterReturn = document.querySelector('[data-stock-item-id="item-1"]')
    expect(item1AfterReturn).not.toBeNull()
    expect(item1AfterReturn.classList.contains('is-expanded')).toBe(false)
  })
})

// ============================================================================
// 8. Search, filter, archive/restore, active count & pagination in BOTH views
// ============================================================================
describe('8. Búsqueda, filtros, archivo/restauración, contador activo y paginación en AMBAS vistas', () => {
  for (const mode of ['list', 'grid']) {
    it(`aplica filtros combinados, archivo/restauración y contador activo exacto en vista "${mode}"`, async () => {
      await renderStockScreen()
      setStockViewMode(mode)

      const visibleIds = () =>
        [...document.querySelectorAll('#stockItemsGrid [data-stock-item-id]')].map(el => el.dataset.stockItemId)

      expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe(mode)
      expect(document.getElementById('activeProductsCount').textContent).toBe('3')
      expect(visibleIds()).toEqual(['item-1', 'item-2', 'item-3'])

      // Búsqueda por texto
      const search = document.getElementById('stockSearchInput')
      search.value = 'Barniz'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      expect(visibleIds()).toEqual(['item-1'])

      // Limpiar filtros
      document.getElementById('clearStockFiltersBtn').click()
      expect(visibleIds()).toEqual(['item-1', 'item-2', 'item-3'])

      // Filtro por categoría
      const cat = document.getElementById('stockCategoryFilter')
      cat.value = 'Insumos'
      cat.dispatchEvent(new Event('change', { bubbles: true }))
      expect(visibleIds()).toEqual(['item-3'])
      document.getElementById('clearStockFiltersBtn').click()

      // Filtro de stock bajo
      const status = document.getElementById('stockStatusFilter')
      status.value = 'low'
      status.dispatchEvent(new Event('change', { bubbles: true }))
      expect(visibleIds()).toEqual(['item-1'])

      // Filtro de archivados
      status.value = 'archived'
      status.dispatchEvent(new Event('change', { bubbles: true }))
      expect(visibleIds()).toEqual(['item-archived'])
      expect(document.getElementById('activeProductsCount').textContent).toBe('3')

      // Filtro por compatibilidad de vehículo
      document.getElementById('clearStockFiltersBtn').click()
      const make = document.getElementById('stockVehMakeFilter')
      make.value = 'Volkswagen'
      make.dispatchEvent(new Event('input', { bubbles: true }))
      const year = document.getElementById('stockVehYearFilter')
      year.value = '2019'
      year.dispatchEvent(new Event('input', { bubbles: true }))
      expect(visibleIds()).toEqual(['item-2'])
      document.getElementById('clearStockFiltersBtn').click()

      // Archivar item-3 actualiza contador activo de 3 -> 2 y mantiene la vista activa
      document.querySelector('[data-archive-item="item-3"]').click()
      await vi.waitFor(() => expect(document.getElementById('activeProductsCount').textContent).toBe('2'))
      expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe(mode)
      expect(visibleIds()).toEqual(['item-1', 'item-2'])

      // Ver archivados y restaurar item-3 vuelve el contador activo a 3
      const statusAfterArchive = document.getElementById('stockStatusFilter')
      statusAfterArchive.value = 'archived'
      statusAfterArchive.dispatchEvent(new Event('change', { bubbles: true }))
      const restoreBtn = document.querySelector('[data-archive-item="item-3"]')
      expect(restoreBtn.textContent.trim()).toBe('Restaurar')
      expect(document.querySelector('[data-mov-item="item-3"]').disabled).toBe(true)

      restoreBtn.click()
      await vi.waitFor(() => expect(document.getElementById('activeProductsCount').textContent).toBe('3'))
      expect(document.getElementById('stockItemsGrid').dataset.stockView).toBe(mode)
    })

    it(`pagina con "Mostrar más productos" cuando hay más de 40 ítems en vista "${mode}"`, async () => {
      stockRows = Array.from({ length: 45 }, (_, idx) => ({
        id: `bulk-${idx + 1}`,
        workshop_id: 'w1',
        name: `Producto Bulk ${String(idx + 1).padStart(2, '0')}`,
        category: 'Materiales',
        brand: 'Genérica',
        sku: `BLK-${idx + 1}`,
        description: '',
        unit: 'un.',
        location: 'Estante General',
        purchase_price: 1000 + idx,
        sale_price: 99999,
        quantity: 10,
        minimum_quantity: 2,
        notes: '',
        archived_at: null,
        created_at: '2026-01-10T10:00:00Z'
      }))

      await renderStockScreen({ force: true })
      setStockViewMode(mode)

      expect(document.querySelectorAll('#stockItemsGrid [data-stock-item-id]')).toHaveLength(40)
      const loadMoreBtn = document.querySelector('#stockItemsGrid .list-load-more')
      expect(loadMoreBtn).not.toBeNull()
      expect(loadMoreBtn.textContent).toContain('Mostrar más productos (40 de 45)')

      loadMoreBtn.click()
      expect(document.querySelectorAll('#stockItemsGrid [data-stock-item-id]')).toHaveLength(45)
      expect(document.querySelector('#stockItemsGrid .list-load-more')).toBeNull()
    })
  }
})

// ============================================================================
// 9. Responsive Desktop/Android & Reduced-Motion CSS verification
// ============================================================================
describe('9. CSS responsivo Desktop/Android y prefers-reduced-motion (src/styles.css)', () => {
  const css = readFileSync(STYLES_CSS_PATH, 'utf8')

  it('define animación del indicador deslizante con transform: translateX(100%)', () => {
    expect(css).toMatch(
      /\.stock-view-segmented\[data-active-view="grid"\]\s+\.stock-view-indicator\s*\{[^}]*transform:\s*translateX\(100%\)/s
    )
  })

  it('define @keyframes stockViewEnter utilizando opacity y transform', () => {
    const match = css.match(/@keyframes\s+stockViewEnter\s*\{[\s\S]*?\n\}/)
    expect(match).not.toBeNull()
    expect(match[0]).toMatch(/opacity:\s*0/)
    expect(match[0]).toMatch(/opacity:\s*1/)
    expect(match[0]).toMatch(/transform:\s*translateY\([^)]+\)/)
  })

  it('implementa acordeón suave con grid-template-rows 0fr -> 1fr, opacity y visibility', () => {
    expect(css).toMatch(
      /\.stock-list-item-collapse\s*\{[^}]*grid-template-rows:\s*0fr;[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/s
    )
    expect(css).toMatch(
      /\.stock-list-item\.is-expanded\s+\.stock-list-item-collapse\s*\{[^}]*grid-template-rows:\s*1fr;[^}]*opacity:\s*1;[^}]*visibility:\s*visible;/s
    )
  })

  it('permite salto limpio de nombres largos con overflow-wrap: anywhere', () => {
    expect(css).toMatch(/\.stock-list-item-name\s*\{[^}]*overflow-wrap:\s*anywhere;/s)
    expect(css).toMatch(/\.stock-card-title\s*\{[^}]*overflow-wrap:\s*anywhere;/s)
  })

  it('incluye reglas móviles/Android en @media (max-width: 680px) para toolbar, selector y fila expandible', () => {
    const mediaMatches = [...css.matchAll(/@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\n\}/g)].map(m => m[0])
    const stockMobileBlock = mediaMatches.find(block => block.includes('.stock-view-toolbar'))
    expect(stockMobileBlock).toBeDefined()
    expect(stockMobileBlock).toContain('.stock-view-toolbar')
    expect(stockMobileBlock).toContain('.stock-view-segmented')
    expect(stockMobileBlock).toContain('.stock-list-trigger')
  })

  it('desactiva transiciones y animaciones en @media (prefers-reduced-motion: reduce) para los controles de stock', () => {
    const reducedMatches = [...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g)].map(
      m => m[0]
    )
    const stockReducedBlock = reducedMatches.find(block => block.includes('.stock-view-indicator'))
    expect(stockReducedBlock).toBeDefined()
    expect(stockReducedBlock).toContain('.stock-view-indicator')
    expect(stockReducedBlock).toContain('#stockItemsGrid.is-view-entering')
    expect(stockReducedBlock).toContain('.stock-list-item-collapse')
    expect(stockReducedBlock).toContain('.stock-list-chevron')
    expect(stockReducedBlock).toMatch(/transition:\s*none\s*!important/)
    expect(stockReducedBlock).toMatch(/animation:\s*none\s*!important/)
  })
})
