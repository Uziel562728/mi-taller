import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'

const backend = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  storage: { from: vi.fn() },
  auth: {
    getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
    onAuthStateChange: vi.fn(),
    updateUser: vi.fn(async () => ({ data: { user: { id: 'u-demo' } }, error: null })),
    signOut: vi.fn(async () => ({ error: null }))
  }
}))

vi.mock('../Crash_Solution_Publicacion/src/lib/supabase.js', () => ({
  supabase: backend,
  isSupabaseConfigured: true
}))

import {
  FALLBACK_BUDGET_CATEGORY,
  BUDGET_CATEGORIES,
  MANUAL_BUDGET_CATEGORIES,
  normalizeBudgetCategory,
  getBudgetCategoryLabel,
  resolveQuoteLineCategory,
  groupNonChapaPinturaQuoteLines,
  getActiveSummaryQuoteLines,
  normalizeWorkIntervention,
  describeQuoteLine,
  syncBudgetFromInspection,
  computeDetailedBudgetTotals,
  computeSummaryBudgetTotals,
  computeBudgetTotalsByMode,
  buildSummaryPresentationLines,
  checkBudgetModesConsistency,
  resolveBudgetMode,
  resolvePaintType,
  resolveBudgetObservations,
  formatArQuantity,
  formatUnitForQuantity,
  formatQuantityWithUnit
} from '../Crash_Solution_Publicacion/src/lib/piece-budget.js'

import {
  validateBudgetForDelivery,
  buildBudgetWhatsappMessage,
  formatArsCurrency,
  formatVehicleDisplayLabel
} from '../Crash_Solution_Publicacion/src/lib/budget-messages.js'

import {
  createBudgetJsPdfDocument,
  generateBudgetPdfBytes,
  generateBudgetPdfBlob,
  verifyPdfBytesIntegrity
} from '../Crash_Solution_Publicacion/src/lib/budget-delivery.js'

import {
  computeJobContentHash,
  setOfflineSessionOwner,
  saveOfflineJob,
  getOfflineJobsForScope,
  explicitPurgeLocalWorkshopData
} from '../Crash_Solution_Publicacion/src/lib/offline-sync.js'

import {
  appAuthState,
  wireEnhancedBudgetAndSettings
} from '../Crash_Solution_Publicacion/src/main.js'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const DEMO_SHOP = {
  id: 'ws-demo-modes',
  name: 'Crash Solution Taller Integral',
  legal_name: 'Crash Solution S.R.L.',
  tax_id: '30-71234567-9',
  phone: '011 4855-0100',
  whatsapp: '+54 9 11 5555-8800',
  email: 'presupuestos@crashsolution.com.ar',
  address: 'Av. Warnes 1450, CABA',
  logo_url: TINY_PNG_DATA_URL,
  signature_url: TINY_PNG_DATA_URL
}

/**
 * Crea el presupuesto demo obligatorio con los 9 conceptos requeridos:
 * 1. Chapa (Modo B por pieza: 3 días = $150.000; Modo A manual: 4 días × $55.000 = $220.000)
 * 2. Pintura (Modo B por pieza: 3,5 paños = $290.000; Modo A manual: 4,5 paños × $82.000 = $369.000)
 * 3. Pulido (inspección Capot · Pulido -> Otros trabajos o servicios: $35.000)
 * 4. Pastillas de freno como repuesto (inspección Pastillas delanteras · Reemplazar -> Repuestos: $68.000)
 * 5. Mano de obra de cambio de pastillas (manual -> Otros trabajos o servicios: $32.000)
 * 6. Reparación del motor (inspección Block / motor · Reparar -> Otros trabajos o servicios: $180.000)
 * 7. Cambio de parabrisas tercerizado (inspección Parabrisas · Reemplazar con category='tercerizados': $240.000)
 * 8. Lavado (manual -> Otros trabajos o servicios: $25.000)
 * 9. Otro concepto manual (manual -> Otros conceptos: 2 × $15.000 = $30.000)
 *
 * Totales comunes no Chapa/Pintura (idénticos en Modo A y Modo B):
 * - Repuestos: $68.000
 * - Otros trabajos o servicios: $35.000 + $32.000 + $180.000 + $25.000 = $272.000
 * - Servicios tercerizados: $240.000
 * - Otros conceptos: $30.000
 * - otherSubtotal = $610.000 (7 renglones)
 *
 * Con Descuento 10% e IVA 21%:
 * - Modo B: Subtotal $1.050.000 | Desc $105.000 | Neto $945.000 | IVA $198.450 | Total $1.143.450
 * - Modo A: Subtotal $1.199.000 | Desc $119.900 | Neto $1.079.100 | IVA $226.611 | Total $1.305.711
 */
function createDemoBudgetJob({ budgetMode = 'detailed', paintType = 'Tricapa' } = {}) {
  const job = {
    id: 'job-demo-9-concepts',
    number: 'OT-00900',
    status: 'Enviado',
    area: 'Parte delantera',
    vehicleType: 'auto',
    customParts: {},
    budgetMode,
    paintType,
    rec: {
      cliente: 'Martín Álvarez',
      telefono: '11 5555 9012',
      patente: 'AG 901 CS',
      marca: 'Toyota',
      modelo: 'Corolla',
      anio: '2023',
      km: '42500',
      localidad: 'CABA',
      direccion: 'Av. Cabildo 2100',
      motivo: 'Choque lateral derecho, mantenimiento de frenos, motor y parabrisas'
    },
    inspection: {
      'Lado derecho|||Puerta delantera derecha': {
        status: 'danado',
        works: ['Chapa', 'Pintura'],
        note: 'Bollo profundo',
        photos: []
      },
      'Parte delantera|||Guardabarros delantero derecho': {
        status: 'danado',
        works: ['Chapa'],
        note: '',
        photos: []
      },
      'Parte delantera|||Capot': {
        status: 'danado',
        works: ['Pintura', 'Pulido'],
        note: 'Pulido de terminación',
        photos: []
      },
      'Tren delantero / Suspensión / Freno|||Pastillas delanteras': {
        status: 'danado',
        works: ['Reponer'],
        note: 'Juego de pastillas de freno delanteras',
        photos: []
      },
      'Motor|||Block / motor': {
        status: 'danado',
        works: ['Reparar'],
        note: 'Reparación de pérdida y soporte de motor',
        photos: []
      },
      'Parte delantera|||Parabrisas': {
        status: 'danado',
        works: ['Reponer'],
        note: 'Cambio de parabrisas por vidriería externa',
        photos: []
      }
    },
    pieceQuotes: {},
    summaryBudget: {
      chapaDays: 4,
      chapaDayPrice: 55000,
      pinturaPanels: 4.5,
      pinturaPanelPrice: 82000
    },
    quote: [
      {
        id: 'm-mo-pastillas',
        source: null,
        category: 'otros_trabajos',
        description: 'Mano de obra de cambio de pastillas de freno',
        qty: 1,
        unit: 'trabajo',
        price: 32000
      },
      {
        id: 'm-lavado',
        source: null,
        category: 'otros_trabajos',
        description: 'Lavado integral exterior e interior',
        qty: 1,
        unit: 'un.',
        price: 25000
      },
      {
        id: 'm-otro',
        source: null,
        category: 'otros_conceptos',
        description: 'Gestión de grúa y traslado de vehículo',
        qty: 2,
        unit: 'un.',
        price: 15000
      }
    ],
    discount: 10,
    tax: 21,
    observations: 'Incluye cabina presurizada, garantía de color 12 meses y entrega en 5 días hábiles.',
    document: {
      date: '2026-12-15',
      validDays: 15,
      budgetMode,
      paintType,
      terms: 'Incluye cabina presurizada, garantía de color 12 meses y entrega en 5 días hábiles.',
      observations: 'Incluye cabina presurizada, garantía de color 12 meses y entrega en 5 días hábiles.'
    }
  }

  syncBudgetFromInspection(job)

  const findPieceLine = (pieceName, workType) =>
    job.quote.find(q => q.pieceName === pieceName && q.workType === workType)

  // 1. Chapa (Modo B: 2 × 50.000 + 1 × 50.000 = $150.000)
  const puertaChapa = findPieceLine('Puerta delantera derecha', 'Chapa')
  puertaChapa.qty = 2
  puertaChapa.price = 50000

  const guardabarrosChapa = findPieceLine('Guardabarros delantero derecho', 'Chapa')
  guardabarrosChapa.qty = 1
  guardabarrosChapa.price = 50000

  // 2. Pintura (Modo B: 1.5 × 80.000 + 2 × 85.000 = $290.000)
  const puertaPintura = findPieceLine('Puerta delantera derecha', 'Pintura')
  puertaPintura.qty = 1.5
  puertaPintura.price = 80000

  const capotPintura = findPieceLine('Capot', 'Pintura')
  capotPintura.qty = 2
  capotPintura.price = 85000

  // 3. Pulido (Capot · Pulido -> Otros trabajos o servicios: $35.000)
  const capotPulido = findPieceLine('Capot', 'Pulido')
  capotPulido.qty = 1
  capotPulido.price = 35000

  // 4. Pastillas de freno como repuesto (-> Repuestos: $68.000)
  const pastillasRepuesto = findPieceLine('Pastillas delanteras', 'Reemplazar')
  pastillasRepuesto.qty = 1
  pastillasRepuesto.price = 68000

  // 6. Reparación del motor (-> Otros trabajos o servicios: $180.000)
  const motorReparar = findPieceLine('Block / motor', 'Reparar')
  motorReparar.qty = 1
  motorReparar.price = 180000

  // 7. Cambio de parabrisas tercerizado (categoría explícita asignada por usuario -> Servicios tercerizados: $240.000)
  const parabrisasTercerizado = findPieceLine('Parabrisas', 'Reemplazar')
  parabrisasTercerizado.category = 'tercerizados'
  parabrisasTercerizado.qty = 1
  parabrisasTercerizado.price = 240000

  // Persistir valores y categoría explícita en pieceQuotes
  syncBudgetFromInspection(job)
  return job
}

/**
 * Extrae texto legible de un documento jsPDF (decodificando secuencias octales/escapadas de WinAnsi)
 * para verificar con exactitud qué contenido se renderizó en el PDF generado.
 */
function extractPdfSearchableText(doc) {
  const pages = Array.isArray(doc?.internal?.pages) ? doc.internal.pages : []
  const raw = pages
    .filter(Array.isArray)
    .map(p => p.join('\n'))
    .join('\n')

  return raw
    .replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
}

function createIndexJsdom() {
  const html = readFileSync(resolve('Crash_Solution_Publicacion/index.html'), 'utf8')
  return new JSDOM(html, {
    url: 'http://localhost:5173/',
    runScripts: 'dangerously',
    beforeParse(win) {
      win.scrollTo = () => {}
      win.HTMLElement.prototype.scrollIntoView = () => {}
      win.print = vi.fn()
      win.confirm = () => true
      win.open = vi.fn()
    }
  })
}

describe('1. Taxonomía de categorías, resolución solo lectura y protección Pulido-first', () => {
  it('expone las 6 categorías canónicas congeladas en orden fijo y el subconjunto manual de 4 categorías', () => {
    expect(FALLBACK_BUDGET_CATEGORY).toBe('otros_conceptos')
    expect(Object.isFrozen(BUDGET_CATEGORIES)).toBe(true)
    expect(Object.isFrozen(MANUAL_BUDGET_CATEGORIES)).toBe(true)

    expect(BUDGET_CATEGORIES.map(c => c.key)).toEqual([
      'chapa',
      'pintura',
      'repuestos',
      'otros_trabajos',
      'tercerizados',
      'otros_conceptos'
    ])
    expect(MANUAL_BUDGET_CATEGORIES.map(c => c.key)).toEqual([
      'repuestos',
      'otros_trabajos',
      'tercerizados',
      'otros_conceptos'
    ])
    expect(getBudgetCategoryLabel('repuestos')).toBe('Repuestos')
    expect(getBudgetCategoryLabel('otros_trabajos')).toBe('Otros trabajos o servicios')
    expect(getBudgetCategoryLabel('tercerizados')).toBe('Servicios tercerizados')
    expect(getBudgetCategoryLabel('otros_conceptos')).toBe('Otros conceptos')
    expect(getBudgetCategoryLabel('categoria_desconocida_xyz')).toBe('Otros conceptos')
  })

  it('normaliza alias en español (acentos/mayúsculas) y devuelve null ante valores desconocidos sin mutar datos', () => {
    expect(normalizeBudgetCategory('Repuesto')).toBe('repuestos')
    expect(normalizeBudgetCategory('  REPUESTOS ')).toBe('repuestos')
    expect(normalizeBudgetCategory('Mano de obra')).toBe('otros_trabajos')
    expect(normalizeBudgetCategory('Mecánica')).toBe('otros_trabajos')
    expect(normalizeBudgetCategory('Pulido')).toBe('otros_trabajos')
    expect(normalizeBudgetCategory('Lavado')).toBe('otros_trabajos')
    expect(normalizeBudgetCategory('Servicios tercerizados')).toBe('tercerizados')
    expect(normalizeBudgetCategory('terceros')).toBe('tercerizados')
    expect(normalizeBudgetCategory('Otros conceptos')).toBe('otros_conceptos')
    expect(normalizeBudgetCategory('cristaleria_old')).toBeNull()
    expect(normalizeBudgetCategory('')).toBeNull()
  })

  it('protege Pulido contra clasificación errónea como Chapa o Pintura (incluyendo "Capot · Pulido de pintura" con pieceKey)', () => {
    const pulidoMeta = normalizeWorkIntervention('Pulido')
    expect(pulidoMeta.workType).toBe('Pulido')
    expect(pulidoMeta.workLabel).toBe('Pulido')
    expect(pulidoMeta.unit).toBe('un.')

    // Edge case crítico: descripción con "pintura" y pieceKey presente, sin workType ni category
    const pulidoPinturaLine = Object.freeze({
      id: 'edge-pulido-1',
      pieceKey: 'Parte delantera|||Capot',
      source: 'Parte delantera|||Capot',
      description: 'Capot · Pulido de pintura',
      qty: 1,
      price: 42000
    })
    const info = describeQuoteLine(pulidoPinturaLine)
    expect(info.workType).toBe('Pulido')
    expect(info.category).toBe('otros_trabajos')
    expect(info.categoryLabel).toBe('Otros trabajos o servicios')
    expect(info.isChapaOrPintura).toBe(false)

    // También cuando viene como línea manual sin pieceKey
    const manualPulido = Object.freeze({
      id: 'edge-pulido-2',
      source: null,
      workType: 'Pulido',
      description: 'Pulido completo de chapa y pintura',
      qty: 1,
      price: 55000
    })
    const manualInfo = describeQuoteLine(manualPulido)
    expect(manualInfo.category).toBe('otros_trabajos')
    expect(manualInfo.isChapaOrPintura).toBe(false)
  })

  it('clasifica Reparación del motor en Otros trabajos o servicios (NO Repuestos), mantiene Pastillas separadas de Mano de obra y no muta categorías históricas desconocidas', () => {
    const motorLine = Object.freeze({
      id: 'l-motor',
      pieceKey: 'Motor|||Block / motor',
      workType: 'Reparar',
      description: 'Block / motor · Reparar',
      qty: 1,
      price: 180000
    })
    expect(describeQuoteLine(motorLine).category).toBe('otros_trabajos')

    const pastillasRep = Object.freeze({
      id: 'l-past-rep',
      pieceKey: 'Tren delantero / Suspensión / Freno|||Pastillas delanteras',
      workType: 'Reemplazar',
      description: 'Pastillas delanteras · Reemplazar',
      qty: 1,
      price: 68000
    })
    expect(describeQuoteLine(pastillasRep).category).toBe('repuestos')

    const manoObraPastillas = Object.freeze({
      id: 'l-past-mo',
      source: null,
      category: 'otros_trabajos',
      description: 'Mano de obra de cambio de pastillas',
      qty: 1,
      price: 32000
    })
    expect(describeQuoteLine(manoObraPastillas).category).toBe('otros_trabajos')

    // Categoría histórica no reconocida -> fallback solo lectura a Otros conceptos sin mutar el objeto
    const legacyUnknown = Object.freeze({
      id: 'l-old',
      source: null,
      category: 'cristaleria_old',
      description: 'Sellado de luneta histórico',
      qty: 1,
      price: 40000
    })
    const resolved = resolveQuoteLineCategory(legacyUnknown)
    expect(resolved).toEqual({
      category: 'otros_conceptos',
      categoryLabel: 'Otros conceptos',
      isFallback: true,
      rawCategory: 'cristaleria_old'
    })
    const desc = describeQuoteLine(legacyUnknown)
    expect(desc.category).toBe('otros_conceptos')
    expect(desc.isCategoryFallback).toBe(true)
    expect(desc.rawCategory).toBe('cristaleria_old')
    expect(legacyUnknown.category).toBe('cristaleria_old')
  })
})

describe('2. Presupuesto demo completo (9 conceptos) — Modo B, Modo A, paridad de conceptos comunes, descuentos e IVA', () => {
  it('Modo B incluye los 9 conceptos completos (11 líneas individuales) con pieza/descripción, trabajo/categoría, cantidad, unidad (Chapa en días, Pintura en paños), precio unitario y subtotal', () => {
    const job = createDemoBudgetJob({ budgetMode: 'detailed' })
    expect(job.quote).toHaveLength(11)

    const described = job.quote.map(q => describeQuoteLine(q))

    // Verificar Chapa en días y Pintura en paños
    const chapaLines = described.filter(d => d.category === 'chapa')
    const pinturaLines = described.filter(d => d.category === 'pintura')
    expect(chapaLines).toHaveLength(2)
    chapaLines.forEach(d => expect(d.unit).toBe('días'))
    expect(pinturaLines).toHaveLength(2)
    pinturaLines.forEach(d => expect(d.unit).toBe('paños'))

    // Verificar que los 7 conceptos no Chapa/Pintura están presentes y en su categoría exacta
    const nonCPLines = described.filter(d => !d.isChapaOrPintura)
    expect(nonCPLines).toHaveLength(7)

    const byDesc = name => described.find(d => d.displayDescription.includes(name))
    expect(byDesc('Capot · Pulido')).toMatchObject({ category: 'otros_trabajos', qty: 1, unit: 'un.', price: 35000, subtotal: 35000 })
    expect(byDesc('Pastillas delanteras · Reemplazar')).toMatchObject({ category: 'repuestos', qty: 1, unit: 'un.', price: 68000, subtotal: 68000 })
    expect(byDesc('Mano de obra de cambio de pastillas')).toMatchObject({ category: 'otros_trabajos', qty: 1, unit: 'trabajo', price: 32000, subtotal: 32000 })
    expect(byDesc('Block / motor · Reparar')).toMatchObject({ category: 'otros_trabajos', qty: 1, unit: 'un.', price: 180000, subtotal: 180000 })
    expect(byDesc('Parabrisas · Reemplazar')).toMatchObject({ category: 'tercerizados', qty: 1, unit: 'un.', price: 240000, subtotal: 240000 })
    expect(byDesc('Lavado integral')).toMatchObject({ category: 'otros_trabajos', qty: 1, unit: 'un.', price: 25000, subtotal: 25000 })
    expect(byDesc('Gestión de grúa')).toMatchObject({ category: 'otros_conceptos', qty: 2, unit: 'un.', price: 15000, subtotal: 30000 })

    // Totales exactos Modo B (10% descuento + 21% IVA)
    const det = computeDetailedBudgetTotals(job)
    expect(det.mode).toBe('detailed')
    expect(det.chapaDays).toBe(3)
    expect(det.chapaSubtotal).toBe(150000)
    expect(det.pinturaPanels).toBe(3.5)
    expect(det.pinturaSubtotal).toBe(290000)
    expect(det.otherSubtotal).toBe(610000)
    expect(det.chapaSubtotal + det.pinturaSubtotal + det.otherSubtotal).toBe(det.subtotal)

    expect(det.categoryTotals.repuestos.subtotal).toBe(68000)
    expect(det.categoryTotals.otros_trabajos.subtotal).toBe(272000)
    expect(det.categoryTotals.tercerizados.subtotal).toBe(240000)
    expect(det.categoryTotals.otros_conceptos.subtotal).toBe(30000)

    expect(det.subtotal).toBe(1050000)
    expect(det.discount).toBe(105000)
    expect(det.net).toBe(945000)
    expect(det.tax).toBe(198450)
    expect(det.total).toBe(1143450)
    expect(det.grandTotal).toBe(1143450)
  })

  it('Modo A agrupa los 7 conceptos no Chapa/Pintura en sus 4 categorías sin perder ni duplicar ninguno y calcula descuentos e IVA exactos', () => {
    const job = createDemoBudgetJob({ budgetMode: 'summary' })
    const sum = computeSummaryBudgetTotals(job)

    expect(sum.mode).toBe('summary')
    expect(sum.chapaDays).toBe(4)
    expect(sum.chapaSubtotal).toBe(220000)
    expect(sum.pinturaPanels).toBe(4.5)
    expect(sum.pinturaSubtotal).toBe(369000)
    expect(sum.otherSubtotal).toBe(610000)
    expect(sum.chapaSubtotal + sum.pinturaSubtotal + sum.otherSubtotal).toBe(sum.subtotal)

    // Subtotales automáticos por categoría
    expect(sum.nonChapaPinturaGroups.map(g => [g.category, g.itemCount, g.subtotal])).toEqual([
      ['repuestos', 1, 68000],
      ['otros_trabajos', 4, 272000],
      ['tercerizados', 1, 240000],
      ['otros_conceptos', 1, 30000]
    ])

    // Cero pérdida y cero duplicación: suma de ítems = 7 y todos los IDs únicos
    const allGroupedItems = sum.nonChapaPinturaGroups.flatMap(g => g.items)
    expect(allGroupedItems).toHaveLength(7)
    expect(new Set(allGroupedItems.map(i => i.id)).size).toBe(7)

    // Descuento 10% + IVA 21%
    expect(sum.subtotal).toBe(1199000)
    expect(sum.discount).toBe(119900)
    expect(sum.net).toBe(1079100)
    expect(sum.tax).toBe(226611)
    expect(sum.total).toBe(1305711)
    expect(sum.grandTotal).toBe(1305711)

    // buildSummaryPresentationLines: 2 líneas summary (Chapa, Pintura) + 4 grupos de categoría
    const presentation = buildSummaryPresentationLines(job)
    expect(presentation).toHaveLength(6)
    expect(presentation[0]).toMatchObject({ isSummaryLine: true, category: 'chapa', qty: 4, unit: 'días', price: 55000, subtotal: 220000 })
    expect(presentation[1]).toMatchObject({ isSummaryLine: true, category: 'pintura', qty: 4.5, unit: 'paños', price: 82000, subtotal: 369000 })
    const catGroups = presentation.filter(r => r.isCategoryGroup)
    expect(catGroups).toHaveLength(4)
    expect(catGroups.reduce((acc, g) => acc + g.subtotal, 0)).toBe(610000)
    expect(catGroups.reduce((acc, g) => acc + g.items.length, 0)).toBe(7)
  })

  it('permite diferencia legítima en Chapa/Pintura entre Modo A y Modo B mientras garantiza 100% de paridad en otherSubtotal y en cada categoría común', () => {
    const job = createDemoBudgetJob({ budgetMode: 'summary' })
    const sum = computeBudgetTotalsByMode(job, 'summary')
    const det = computeBudgetTotalsByMode(job, 'detailed')

    // Diferencia legítima en Chapa y Pintura -> total general distinto
    expect(sum.chapaSubtotal).not.toBe(det.chapaSubtotal)
    expect(sum.pinturaSubtotal).not.toBe(det.pinturaSubtotal)
    expect(sum.total).toBe(1305711)
    expect(det.total).toBe(1143450)
    expect(sum.total).not.toBe(det.total)

    // Paridad 100% en conceptos comunes (otherSubtotal + cada categoría individual)
    expect(sum.otherSubtotal).toBe(det.otherSubtotal)
    for (const key of ['repuestos', 'otros_trabajos', 'tercerizados', 'otros_conceptos']) {
      expect(sum.categoryTotals[key].subtotal).toBe(det.categoryTotals[key].subtotal)
      expect(sum.categoryTotals[key].itemCount).toBe(det.categoryTotals[key].itemCount)
    }

    // checkBudgetModesConsistency reporta la diferencia limpiamente con commonOtherMatch: true
    const consistency = checkBudgetModesConsistency(job)
    expect(consistency.bothPopulated).toBe(true)
    expect(consistency.hasBothModesData).toBe(true)
    expect(consistency.consistent).toBe(false)
    expect(consistency.commonOtherMatch).toBe(true)
    expect(consistency.otherSubtotalSummary).toBe(610000)
    expect(consistency.otherSubtotalDetailed).toBe(610000)
    expect(consistency.summaryTotal).toBe(1305711)
    expect(consistency.detailedTotal).toBe(1143450)
    expect(consistency.difference).toBe(162261)
  })

  it('aplica correctamente distintas combinaciones de descuento e IVA (solo IVA, solo descuento, y 0/0) en ambos modos', () => {
    const jobOnlyTax = createDemoBudgetJob({ budgetMode: 'summary' })
    jobOnlyTax.discount = 0
    jobOnlyTax.tax = 21
    const sumTax = computeSummaryBudgetTotals(jobOnlyTax)
    expect(sumTax.discount).toBe(0)
    expect(sumTax.net).toBe(1199000)
    expect(sumTax.tax).toBe(251790)
    expect(sumTax.total).toBe(1450790)

    const jobOnlyDiscount = createDemoBudgetJob({ budgetMode: 'detailed' })
    jobOnlyDiscount.discount = 15
    jobOnlyDiscount.tax = 0
    const detDisc = computeDetailedBudgetTotals(jobOnlyDiscount)
    expect(detDisc.discount).toBe(157500)
    expect(detDisc.net).toBe(892500)
    expect(detDisc.tax).toBe(0)
    expect(detDisc.total).toBe(892500)
  })
})

describe('3. Integración DOM real (index.html en JSDOM) — Paso 2 Pulido, cambio bidireccional sin pérdidas, edición en vivo y persistencia', () => {
  it('incluye Pulido en Paso 2, conserva los 9 conceptos al alternar detailed -> summary -> detailed -> summary sin inventar cantidades, actualiza subtotales en vivo sin perder foco y persiste cambios de categoría', () => {
    const dom = createIndexJsdom()
    const win = dom.window
    const doc = win.document

    try {
      const demo = createDemoBudgetJob({ budgetMode: 'detailed', paintType: 'Tricapa' })
      // Agregar además una pieza de inspección no Chapa/Pintura sin tocar (0/0) para confirmar que NO inventa cantidades
      demo.inspection['Lado izquierdo|||Espejo retrovisor izquierdo'] = {
        status: 'danado',
        works: ['Reponer'],
        note: '',
        photos: []
      }
      syncBudgetFromInspection(demo)

      win.store.shop = { ...DEMO_SHOP }
      win.store.jobs = [demo]
      win.openJob(demo.id, 'inspection')

      // 1. Paso 2 incluye 'Pulido' como intervención seleccionable en pieceHtml
      win.selectZone('Parte delantera')
      const pulidoCheckbox = doc.querySelector('input[data-work="Pulido"][data-key="Parte delantera|||Capot"]')
      expect(pulidoCheckbox).not.toBeNull()
      expect(pulidoCheckbox.checked).toBe(true)

      // 2. Ir al Paso 3 en Modo B (detailed)
      win.showStep('budget')
      expect(win.resolveBudgetMode(win.active)).toBe('detailed')
      expect(doc.querySelectorAll('.piece-quote-group').length).toBeGreaterThanOrEqual(6)
      expect(doc.getElementById('grandTotal').textContent).toContain('1.143.450')

      // Verificar que #categoryTotalsBreakdown muestra las 4 categorías activas en Modo B
      const breakdownB = doc.getElementById('categoryTotalsBreakdown')
      expect(breakdownB.hidden).toBe(false)
      expect(breakdownB.querySelector('[data-total-category="repuestos"]').textContent).toContain('68.000')
      expect(breakdownB.querySelector('[data-total-category="otros_trabajos"]').textContent).toContain('272.000')
      expect(breakdownB.querySelector('[data-total-category="tercerizados"]').textContent).toContain('240.000')
      expect(breakdownB.querySelector('[data-total-category="otros_conceptos"]').textContent).toContain('30.000')
      expect(doc.getElementById('otherTotalRow').hidden).toBe(true)

      // 3. Cambiar a Modo A (detailed -> summary)
      win.setBudgetMode('summary')
      expect(win.active.budgetMode).toBe('summary')
      expect(doc.querySelectorAll('.piece-quote-group')).toHaveLength(0)
      expect(doc.getElementById('summaryBudgetCard')).not.toBeNull()

      const summaryGroups = doc.querySelectorAll('.summary-category-group')
      expect(summaryGroups).toHaveLength(4)
      expect(doc.querySelector('[data-category-subtotal="repuestos"]').textContent).toContain('68.000')
      expect(doc.querySelector('[data-category-subtotal="otros_trabajos"]').textContent).toContain('272.000')
      expect(doc.querySelector('[data-category-subtotal="tercerizados"]').textContent).toContain('240.000')
      expect(doc.querySelector('[data-category-subtotal="otros_conceptos"]').textContent).toContain('30.000')
      expect(doc.getElementById('grandTotal').textContent).toContain('1.305.711')

      // #categoryTotalsBreakdown en Modo A coincide 100% con Modo B
      const breakdownA = doc.getElementById('categoryTotalsBreakdown')
      expect(breakdownA.hidden).toBe(false)
      expect(breakdownA.querySelector('[data-total-category="repuestos"]').textContent).toContain('68.000')
      expect(breakdownA.querySelector('[data-total-category="otros_trabajos"]').textContent).toContain('272.000')
      expect(breakdownA.querySelector('[data-total-category="tercerizados"]').textContent).toContain('240.000')
      expect(breakdownA.querySelector('[data-total-category="otros_conceptos"]').textContent).toContain('30.000')

      // Aviso compacto de diferencia entre modos visible
      const notice = doc.getElementById('budgetModeConsistencyNotice')
      expect(notice.hidden).toBe(false)
      expect(notice.classList.contains('budget-mode-notice')).toBe(true)
      expect(notice.textContent).toContain('Totales distintos entre modos:')

      // Pieza de inspección no tocada (Espejo 0/0) conserva inputs vacíos "" sin inventar cantidad
      const espejoIdx = win.active.quote.findIndex(q => q.pieceName === 'Espejo retrovisor izquierdo')
      expect(espejoIdx).toBeGreaterThan(-1)
      expect(win.active.quote[espejoIdx].qty).toBe(0)
      expect(win.active.quote[espejoIdx].price).toBe(0)
      expect(doc.querySelector(`input[data-line="${espejoIdx}"][data-field="qty"]`).value).toBe('')
      expect(doc.querySelector(`input[data-line="${espejoIdx}"][data-field="price"]`).value).toBe('')

      // 4. Alternar summary -> detailed -> summary sin perder ningún concepto ni sobrescribir datos
      const snapshotBeforeRoundTrip = JSON.parse(
        JSON.stringify({
          quoteLen: win.active.quote.length,
          summaryBudget: win.active.summaryBudget,
          pieceQuotes: win.active.pieceQuotes
        })
      )
      win.setBudgetMode('detailed')
      expect(doc.querySelectorAll('.piece-quote-group').length).toBeGreaterThanOrEqual(6)
      expect(doc.getElementById('grandTotal').textContent).toContain('1.143.450')

      win.setBudgetMode('summary')
      expect(doc.querySelectorAll('.piece-quote-group')).toHaveLength(0)
      expect(doc.getElementById('grandTotal').textContent).toContain('1.305.711')
      expect(win.active.quote).toHaveLength(snapshotBeforeRoundTrip.quoteLen)
      expect(win.active.summaryBudget.chapaDays).toBe(4)
      expect(win.active.summaryBudget.pinturaPanels).toBe(4.5)
      expect(win.active.pieceQuotes['Parte delantera|||Parabrisas::Reemplazar'].category).toBe('tercerizados')
      expect(win.active.quote[espejoIdx].qty).toBe(0)
      expect(win.active.quote[espejoIdx].price).toBe(0)

      // 5. Edición en vivo de qty/price en Modo A actualiza [data-category-subtotal] y #grandTotal SIN perder foco
      const lavadoIdx = win.active.quote.findIndex(q => q.id === 'm-lavado')
      const lavadoPriceInput = doc.querySelector(`input[data-line="${lavadoIdx}"][data-field="price"]`)
      lavadoPriceInput.focus()
      expect(doc.activeElement).toBe(lavadoPriceInput)

      // Subir Lavado de $25.000 a $45.000 (+$20.000 en otros_trabajos -> $292.000)
      lavadoPriceInput.value = '45000'
      lavadoPriceInput.dispatchEvent(new win.Event('input', { bubbles: true }))
      expect(doc.activeElement).toBe(lavadoPriceInput) // Foco preservado!
      expect(doc.querySelector('[data-category-subtotal="otros_trabajos"]').textContent).toContain('292.000')
      // Nuevo Subtotal A = 1.219.000 | Desc 10% = 121.900 | Neto = 1.097.100 | IVA 21% = 230.391 | Total = 1.327.491
      expect(doc.getElementById('grandTotal').textContent).toContain('1.327.491')

      // 6. Cambiar la categoría <select> de Pastillas delanteras (inspección) a 'tercerizados' mueve la fila al grupo y persiste en pieceQuotes
      const pastillasIdx = win.active.quote.findIndex(q => q.pieceName === 'Pastillas delanteras')
      const pastillasSelect = doc.querySelector(`select[data-line="${pastillasIdx}"][data-field="category"]`)
      pastillasSelect.value = 'tercerizados'
      pastillasSelect.dispatchEvent(new win.Event('change', { bubbles: true }))

      expect(win.active.quote[pastillasIdx].category).toBe('tercerizados')
      expect(win.active.pieceQuotes['Tren delantero / Suspensión / Freno|||Pastillas delanteras::Reemplazar'].category).toBe(
        'tercerizados'
      )
      // Servicios tercerizados ahora incluye Parabrisas ($240.000) + Pastillas ($68.000) = $308.000
      const tercerizadosCard = doc.querySelector('[data-category-group="tercerizados"]')
      expect(tercerizadosCard.textContent).toContain('Pastillas delanteras')
      expect(doc.querySelector('[data-category-subtotal="tercerizados"]').textContent).toContain('308.000')
      // Y al volver a Modo B, el cambio de categoría sigue intacto
      win.setBudgetMode('detailed')
      expect(win.active.quote[pastillasIdx].category).toBe('tercerizados')
      expect(doc.getElementById('categoryTotalsBreakdown').querySelector('[data-total-category="tercerizados"]').textContent).toContain(
        '308.000'
      )
    } finally {
      win.close()
    }
  })

  it('addQuoteLine y quoteValid en JSDOM: agrega renglón manual en Modo A con categoría y unidad por defecto, permite 0/0 de inspección y rechaza price > 0 con qty === 0', () => {
    const dom = createIndexJsdom()
    const win = dom.window
    const doc = win.document

    try {
      const job = {
        id: 'job-dom-valid',
        number: 'OT-00901',
        status: 'Borrador',
        area: 'Motor',
        vehicleType: 'auto',
        customParts: {},
        budgetMode: 'summary',
        paintType: '',
        rec: { cliente: 'Laura Benítez', patente: 'AG 112 LB', marca: 'VW', modelo: 'Taos', anio: '2024' },
        inspection: {
          'Motor|||Block / motor': { status: 'danado', works: ['Reparar'], note: '', photos: [] },
          'Lado derecho|||Espejo retrovisor derecho': { status: 'danado', works: ['Reponer'], note: '', photos: [] }
        },
        pieceQuotes: {},
        summaryBudget: { chapaDays: 0, chapaDayPrice: 0, pinturaPanels: 0, pinturaPanelPrice: 0 },
        quote: [],
        discount: 0,
        tax: 0,
        document: { date: '2026-12-15', validDays: 15, terms: '' }
      }

      win.store.jobs = [job]
      win.openJob(job.id, 'budget')

      // Cargar precio al motor (solo inspección no Chapa/Pintura) y dejar Espejo en 0/0
      const motorIdx = win.active.quote.findIndex(q => q.pieceName === 'Block / motor')
      const espejoIdx = win.active.quote.findIndex(q => q.pieceName === 'Espejo retrovisor derecho')
      win.active.quote[motorIdx].qty = 1
      win.active.quote[motorIdx].price = 180000
      win.renderBudget()

      // Válido en Modo A con 0 chapa, 0 pintura y un placeholder 0/0 de inspección
      expect(win.quoteValid()).toBe(true)

      // Poner price > 0 y qty === 0 en Espejo -> debe ser rechazado por quoteValid
      win.active.quote[espejoIdx].price = 55000
      win.active.quote[espejoIdx].qty = 0
      expect(win.quoteValid()).toBe(false)

      // Restablecer Espejo a 0/0 y agregar línea manual con addQuoteLine()
      win.active.quote[espejoIdx].price = 0
      win.addQuoteLine()
      const newLine = win.active.quote[win.active.quote.length - 1]
      expect(newLine.category).toBe('otros_trabajos')
      expect(newLine.unit).toBe('un.')
      expect(newLine.qty).toBe(1)

      const newIdx = win.active.quote.length - 1
      const descInput = doc.querySelector(`input[data-line="${newIdx}"][data-field="description"]`)
      const priceInput = doc.querySelector(`input[data-line="${newIdx}"][data-field="price"]`)
      descInput.value = 'Lavado de chasis'
      descInput.dispatchEvent(new win.Event('input', { bubbles: true }))
      priceInput.value = '20000'
      priceInput.dispatchEvent(new win.Event('input', { bubbles: true }))

      expect(doc.querySelector('[data-category-subtotal="otros_trabajos"]').textContent).toContain('200.000')
      expect(doc.getElementById('grandTotal').textContent).toContain('200.000')
      expect(win.quoteValid()).toBe(true)
    } finally {
      win.close()
    }
  })
})

describe('4. Guardado, recarga, reapertura y compatibilidad offline (IndexedDB y hash de contenido)', () => {
  beforeEach(async () => {
    await explicitPurgeLocalWorkshopData({ confirmUnsyncedDeletion: true })
  })

  it('conserva todos los 9 conceptos, budgetMode, summaryBudget, pieceQuotes (con category), discount, tax, paintType y observations tras serialización JSON y syncBudgetFromInspection', () => {
    const original = createDemoBudgetJob({ budgetMode: 'summary', paintType: 'Tricapa' })
    const reloaded = JSON.parse(JSON.stringify(original))

    syncBudgetFromInspection(reloaded)

    expect(resolveBudgetMode(reloaded)).toBe('summary')
    expect(resolvePaintType(reloaded)).toBe('Tricapa')
    expect(resolveBudgetObservations(reloaded)).toContain('garantía de color 12 meses')
    expect(reloaded.discount).toBe(10)
    expect(reloaded.tax).toBe(21)
    expect(reloaded.summaryBudget).toMatchObject({
      chapaDays: 4,
      chapaDayPrice: 55000,
      pinturaPanels: 4.5,
      pinturaPanelPrice: 82000
    })
    expect(reloaded.quote).toHaveLength(11)
    expect(reloaded.pieceQuotes['Parte delantera|||Parabrisas::Reemplazar'].category).toBe('tercerizados')

    // Desmarcar y volver a marcar Parabrisas en inspección restaura qty, price y category='tercerizados' desde pieceQuotes
    reloaded.inspection['Parte delantera|||Parabrisas'].works = []
    syncBudgetFromInspection(reloaded)
    expect(reloaded.quote.some(q => q.pieceName === 'Parabrisas')).toBe(false)

    reloaded.inspection['Parte delantera|||Parabrisas'].works = ['Reponer']
    syncBudgetFromInspection(reloaded)
    const restoredParabrisas = reloaded.quote.find(q => q.pieceName === 'Parabrisas')
    expect(restoredParabrisas).toMatchObject({
      qty: 1,
      price: 240000,
      category: 'tercerizados'
    })

    expect(computeSummaryBudgetTotals(reloaded).total).toBe(1305711)
    expect(computeDetailedBudgetTotals(reloaded).total).toBe(1143450)
  })

  it('persiste en IndexedDB offline y computeJobContentHash detecta cambios en category, summaryBudget y budgetMode', async () => {
    const userId = 'u-offline-modes'
    const workshopId = 'ws-offline-modes'
    setOfflineSessionOwner(userId)

    const job = createDemoBudgetJob({ budgetMode: 'summary', paintType: 'Bicapa' })
    await saveOfflineJob({
      userId,
      workshopId,
      job,
      syncStatus: 'pending'
    })

    const stored = await getOfflineJobsForScope(userId, workshopId)
    expect(stored).toHaveLength(1)
    const saved = stored[0]
    expect(saved.budgetMode).toBe('summary')
    expect(saved.paintType).toBe('Bicapa')
    expect(saved.summaryBudget.chapaDays).toBe(4)
    expect(saved.pieceQuotes['Parte delantera|||Parabrisas::Reemplazar'].category).toBe('tercerizados')
    expect(computeSummaryBudgetTotals(saved).total).toBe(1305711)

    // Verificar sensibilidad de computeJobContentHash a category, summaryBudget y budgetMode
    const baseHash = computeJobContentHash(job)

    const changedMode = JSON.parse(JSON.stringify(job))
    changedMode.budgetMode = 'detailed'
    expect(computeJobContentHash(changedMode)).not.toBe(baseHash)

    const changedSummary = JSON.parse(JSON.stringify(job))
    changedSummary.summaryBudget.chapaDays = 5
    expect(computeJobContentHash(changedSummary)).not.toBe(baseHash)

    const changedCategory = JSON.parse(JSON.stringify(job))
    const lavado = changedCategory.quote.find(q => q.id === 'm-lavado')
    lavado.category = 'otros_conceptos'
    expect(computeJobContentHash(changedCategory)).not.toBe(baseHash)
  })
})

describe('5. Paridad de entrega — WhatsApp, PDF (jsPDF), Impresión A4 y validación', () => {
  function assertStrictWhatsappUtf8Hygiene(text) {
    expect(text).not.toMatch(/[\uD800-\uDFFF]/) // Cero surrogates/emojis problemáticos
    expect(text).not.toMatch(/[\u00A0\u202F\t]/) // Cero NBSP / tabs
    expect(text).not.toContain('\u2212') // Cero signo menos Unicode
    expect(text).not.toContain('\uFFFD') // Cero carácter de reemplazo corrupto
    expect(text).not.toMatch(/https?:\/\//i) // Cero URLs públicas
  }

  it('WhatsApp refleja exactamente Modo A y Modo B con todas las categorías, ítems reales, descuentos, IVA, Bicapa/Tricapa, observaciones e higiene UTF-8 estricta', () => {
    const jobA = createDemoBudgetJob({ budgetMode: 'summary', paintType: 'Tricapa' })
    const waA = buildBudgetWhatsappMessage(jobA, DEMO_SHOP)
    assertStrictWhatsappUtf8Hygiene(waA)

    // Encabezado, taller, CUIT, cliente, vehículo, pintura y observaciones
    expect(waA).toContain('Crash Solution Taller Integral')
    expect(waA).toContain('Crash Solution S.R.L.')
    expect(waA).toContain('CUIT 30-71234567-9')
    expect(waA).toContain('Martín Álvarez')
    expect(waA).toContain('*Vehículo:* Toyota Corolla 2023')
    expect(waA).toContain('*Patente:* AG 901 CS')
    expect(waA).not.toContain('(AG 901 CS)')
    expect(waA).toContain('*Tipo de pintura:* Tricapa')
    expect(waA).toContain('Incluye cabina presurizada, garantía de color 12 meses')

    // Modo A: Chapa + Pintura + 4 encabezados de categoría con subtotal + los 7 ítems reales
    expect(waA).toContain('*Resumen de trabajos y repuestos:*')
    expect(waA).toContain('Trabajo de chapa (Total días) (4 días x $ 55.000,00): $ 220.000,00')
    expect(waA).toContain('Trabajo de pintura (Total paños) (4,5 paños x $ 82.000,00): $ 369.000,00')
    expect(waA).toContain('*Repuestos (Subtotal: $ 68.000,00):*')
    expect(waA).toContain('Pastillas delanteras · Reemplazar: $ 68.000,00')
    expect(waA).toContain('*Otros trabajos o servicios (Subtotal: $ 272.000,00):*')
    expect(waA).toContain('Capot · Pulido: $ 35.000,00')
    expect(waA).toContain('Block / motor · Reparar: $ 180.000,00')
    expect(waA).toContain('Mano de obra de cambio de pastillas de freno: $ 32.000,00')
    expect(waA).toContain('Lavado integral exterior e interior: $ 25.000,00')
    expect(waA).toContain('*Servicios tercerizados (Subtotal: $ 240.000,00):*')
    expect(waA).toContain('Parabrisas · Reemplazar: $ 240.000,00')
    expect(waA).toContain('*Otros conceptos (Subtotal: $ 30.000,00):*')
    expect(waA).toContain('Gestión de grúa y traslado de vehículo (2 un. x $ 15.000,00): $ 30.000,00')

    // Totales Modo A
    expect(waA).toContain('Resumen Chapa (4 días): $ 220.000,00')
    expect(waA).toContain('Resumen Pintura (4,5 paños): $ 369.000,00')
    expect(waA).toContain('Repuestos: $ 68.000,00')
    expect(waA).toContain('Otros trabajos o servicios: $ 272.000,00')
    expect(waA).toContain('Servicios tercerizados: $ 240.000,00')
    expect(waA).toContain('Otros conceptos: $ 30.000,00')
    expect(waA).toContain('Subtotal: $ 1.199.000,00')
    expect(waA).toContain('Descuento (10%): - $ 119.900,00')
    expect(waA).toContain('Impuestos (21%): + $ 226.611,00')
    expect(waA).toContain('*TOTAL PRESUPUESTADO: $ 1.305.711,00*')

    // Modo B (con Bicapa para validar ambos sistemas de pintura)
    const jobB = createDemoBudgetJob({ budgetMode: 'detailed', paintType: 'Bicapa' })
    const waB = buildBudgetWhatsappMessage(jobB, DEMO_SHOP)
    assertStrictWhatsappUtf8Hygiene(waB)

    expect(waB).toContain('*Detalle de trabajos y repuestos:*')
    expect(waB).toContain('*Tipo de pintura:* Bicapa')
    expect(waB).toContain('Puerta delantera derecha · Chapa (2 días x $ 50.000,00): $ 100.000,00')
    expect(waB).toContain('Guardabarros delantero derecho · Chapa (1 día x $ 50.000,00): $ 50.000,00')
    expect(waB).toContain('Puerta delantera derecha · Pintura (1,5 paños x $ 80.000,00): $ 120.000,00')
    expect(waB).toContain('Capot · Pintura (2 paños x $ 85.000,00): $ 170.000,00')
    expect(waB).toContain('Capot · Pulido (1 un. x $ 35.000,00): $ 35.000,00')
    expect(waB).toContain('Pastillas delanteras · Reemplazar (1 un. x $ 68.000,00): $ 68.000,00')
    expect(waB).toContain('Block / motor · Reparar (1 un. x $ 180.000,00): $ 180.000,00')
    expect(waB).toContain('Parabrisas · Reemplazar (1 un. x $ 240.000,00): $ 240.000,00')
    expect(waB).toContain('Mano de obra de cambio de pastillas de freno (1 trabajo x $ 32.000,00): $ 32.000,00')
    expect(waB).toContain('Lavado integral exterior e interior (1 un. x $ 25.000,00): $ 25.000,00')
    expect(waB).toContain('Gestión de grúa y traslado de vehículo (2 un. x $ 15.000,00): $ 30.000,00')

    // Paridad exacta de totales por categoría en WhatsApp Modo B
    expect(waB).toContain('Resumen Chapa (3 días): $ 150.000,00')
    expect(waB).toContain('Resumen Pintura (3,5 paños): $ 290.000,00')
    expect(waB).toContain('Repuestos: $ 68.000,00')
    expect(waB).toContain('Otros trabajos o servicios: $ 272.000,00')
    expect(waB).toContain('Servicios tercerizados: $ 240.000,00')
    expect(waB).toContain('Otros conceptos: $ 30.000,00')
    expect(waB).toContain('Subtotal: $ 1.050.000,00')
    expect(waB).toContain('Descuento (10%): - $ 105.000,00')
    expect(waB).toContain('Impuestos (21%): + $ 198.450,00')
    expect(waB).toContain('*TOTAL PRESUPUESTADO: $ 1.143.450,00*')
  })

  it('PDF (jsPDF) genera bytes/blobs válidos (%PDF-) en Modo A y Modo B con conceptos, categorías, subtotales, descuentos/IVA, logo, taller/CUIT, cliente/vehículo/año, Bicapa/Tricapa, observaciones y firma del emisor', () => {
    // Modo A (Tricapa)
    const jobA = createDemoBudgetJob({ budgetMode: 'summary', paintType: 'Tricapa' })
    const docA = createBudgetJsPdfDocument(jobA, DEMO_SHOP)
    const bytesA = generateBudgetPdfBytes(jobA, DEMO_SHOP)
    const blobA = generateBudgetPdfBlob(jobA, DEMO_SHOP)

    expect(verifyPdfBytesIntegrity(bytesA).valid).toBe(true)
    expect(blobA.type).toBe('application/pdf')
    expect(blobA.size).toBeGreaterThan(1500)

    const rawBytesStrA = new TextDecoder('latin1').decode(bytesA)
    expect(rawBytesStrA).toContain('/Subtype /Image') // Logo y firma incrustados

    const textA = extractPdfSearchableText(docA)
    expect(textA).toContain('CRASH SOLUTION TALLER INTEGRAL')
    expect(textA).toContain('Crash Solution S.R.L.')
    expect(textA).toContain('CUIT: 30-71234567-9')
    expect(textA).toContain('Martín Álvarez')
    expect(textA).toContain('Toyota Corolla 2023')
    expect(textA).toContain('AG 901 CS')
    expect(textA).toContain('Tricapa')
    expect(textA).toContain('Trabajo de chapa (Total días)')
    expect(textA).toContain('Trabajo de pintura (Total paños)')
    expect(textA).toContain('Repuestos')
    expect(textA).toContain('Otros trabajos o servicios')
    expect(textA).toContain('Servicios tercerizados')
    expect(textA).toContain('Otros conceptos')
    expect(textA).toContain('Pastillas delanteras')
    expect(textA).toContain('Capot · Pulido')
    expect(textA).toContain('Block / motor · Reparar')
    expect(textA).toContain('Parabrisas · Reemplazar')
    expect(textA).toContain('Lavado integral exterior e interior')
    expect(textA).toContain('Mano de obra de cambio de pastillas de freno')
    expect(textA).toContain('Gestión de grúa y traslado de vehículo')
    expect(textA).toContain('68.000,00')
    expect(textA).toContain('272.000,00')
    expect(textA).toContain('240.000,00')
    expect(textA).toContain('30.000,00')
    expect(textA).toContain('1.199.000,00')
    expect(textA).toContain('119.900,00')
    expect(textA).toContain('226.611,00')
    expect(textA).toContain('1.305.711,00')
    expect(textA).toContain('garantía de color 12 meses')
    expect(textA).toContain('FIRMA Y SELLO DEL TALLER EMISOR')

    // Modo B (Bicapa)
    const jobB = createDemoBudgetJob({ budgetMode: 'detailed', paintType: 'Bicapa' })
    const docB = createBudgetJsPdfDocument(jobB, DEMO_SHOP)
    const bytesB = generateBudgetPdfBytes(jobB, DEMO_SHOP)
    const blobB = generateBudgetPdfBlob(jobB, DEMO_SHOP)

    expect(verifyPdfBytesIntegrity(bytesB).valid).toBe(true)
    expect(blobB.type).toBe('application/pdf')
    expect(blobB.size).toBeGreaterThan(1500)

    const textB = extractPdfSearchableText(docB)
    expect(textB).toContain('Bicapa')
    expect(textB).toContain('Puerta delantera derecha · Chapa')
    expect(textB).toContain('Guardabarros delantero derecho · Chapa')
    expect(textB).toContain('Puerta delantera derecha · Pintura')
    expect(textB).toContain('Capot · Pintura')
    expect(textB).toContain('Capot · Pulido')
    expect(textB).toContain('Repuestos')
    expect(textB).toContain('Otros trabajos o servicios')
    expect(textB).toContain('Servicios tercerizados')
    expect(textB).toContain('Otros conceptos')
    expect(textB).toContain('1.050.000,00')
    expect(textB).toContain('105.000,00')
    expect(textB).toContain('198.450,00')
    expect(textB).toContain('1.143.450,00')
    expect(textB).toContain('FIRMA Y SELLO DEL TALLER EMISOR')
  })

  it('Print A4 (main.js printBudget) renderiza .pdf-category-row + .pdf-category-detail en Modo A y líneas detalladas + subtotales por categoría en Modo B coincidiendo con UI y PDF', () => {
    document.body.innerHTML = `
      <div id="notice" hidden></div>
      <div id="quoteLines"></div>
      <input id="discount" value="10" />
      <input id="tax" value="21" />
      <input id="quoteDate" value="2026-12-15" />
      <input id="validDays" value="15" />
      <textarea id="terms">Incluye cabina presurizada, garantía de color 12 meses y entrega en 5 días hábiles.</textarea>
      <section id="printDocument"></section>
    `
    window.__dev19PrintWrapped = false
    window.__dev25WhatsappWrapped = false
    window.print = vi.fn()
    window.quoteValid = vi.fn(() => true)
    window.saveLocal = vi.fn(() => true)
    window.money = vi.fn(v => formatArsCurrency(v))
    window.safeDate = vi.fn(s => s || '15/12/2026')
    window.expiry = vi.fn(() => '30/12/2026')
    window.store = { shop: { ...DEMO_SHOP }, jobs: [] }
    appAuthState.activeWorkshopProfile = { ...DEMO_SHOP }

    wireEnhancedBudgetAndSettings()

    // 1. Print A4 en Modo A
    const jobA = createDemoBudgetJob({ budgetMode: 'summary', paintType: 'Tricapa' })
    window.active = jobA
    window.printBudget()

    const printDoc = document.getElementById('printDocument')
    const catRows = printDoc.querySelectorAll('tr.pdf-category-row')
    const detailRows = printDoc.querySelectorAll('tr.pdf-category-detail')
    expect(catRows).toHaveLength(4)
    expect(detailRows).toHaveLength(7)

    const htmlA = printDoc.innerHTML
    expect(htmlA).toContain('Trabajo de chapa (Total días)')
    expect(htmlA).toContain('Trabajo de pintura (Total paños)')
    expect(htmlA).toContain('Repuestos')
    expect(htmlA).toContain('Otros trabajos o servicios')
    expect(htmlA).toContain('Servicios tercerizados')
    expect(htmlA).toContain('Otros conceptos')
    expect(htmlA).toContain('Tricapa')
    expect(htmlA).toContain('FIRMA Y SELLO DEL TALLER EMISOR')

    const totalBoxA = printDoc.querySelector('.pdf-total').textContent
    expect(totalBoxA).toContain('Resumen Chapa (4 días)')
    expect(totalBoxA).toContain('220.000,00')
    expect(totalBoxA).toContain('Resumen Pintura (4,5 paños)')
    expect(totalBoxA).toContain('369.000,00')
    expect(totalBoxA).toContain('68.000,00')
    expect(totalBoxA).toContain('272.000,00')
    expect(totalBoxA).toContain('240.000,00')
    expect(totalBoxA).toContain('30.000,00')
    expect(totalBoxA).toContain('1.305.711,00')

    // 2. Print A4 en Modo B
    const jobB = createDemoBudgetJob({ budgetMode: 'detailed', paintType: 'Bicapa' })
    window.active = jobB
    window.printBudget()

    expect(printDoc.querySelectorAll('tr.pdf-category-row')).toHaveLength(0)
    expect(printDoc.querySelectorAll('tbody tr')).toHaveLength(11)
    expect(printDoc.querySelectorAll('.pdf-item-category')).toHaveLength(7)

    const totalBoxB = printDoc.querySelector('.pdf-total').textContent
    expect(totalBoxB).toContain('Resumen Chapa (3 días)')
    expect(totalBoxB).toContain('150.000,00')
    expect(totalBoxB).toContain('Resumen Pintura (3,5 paños)')
    expect(totalBoxB).toContain('290.000,00')
    expect(totalBoxB).toContain('68.000,00')
    expect(totalBoxB).toContain('272.000,00')
    expect(totalBoxB).toContain('240.000,00')
    expect(totalBoxB).toContain('30.000,00')
    expect(totalBoxB).toContain('1.143.450,00')
  })

  it('validación de entrega en Modo A permite placeholders de inspección 0/0 cuando existen otros conceptos, rechaza price > 0 con qty === 0 y acepta presupuestos solo con inspección no Chapa/Pintura', () => {
    // 1. Placeholder de inspección 0/0 NO bloquea Modo A cuando existen otros conceptos
    const withPlaceholder = createDemoBudgetJob({ budgetMode: 'summary' })
    withPlaceholder.inspection['Lado izquierdo|||Espejo retrovisor izquierdo'] = {
      status: 'danado',
      works: ['Reponer']
    }
    syncBudgetFromInspection(withPlaceholder)
    expect(validateBudgetForDelivery(withPlaceholder).valid).toBe(true)

    // 2. Línea con price > 0 && qty === 0 SÍ es rechazada en Modo A
    const invalidZeroQty = JSON.parse(JSON.stringify(withPlaceholder))
    const espejo = invalidZeroQty.quote.find(q => q.pieceName === 'Espejo retrovisor izquierdo')
    espejo.qty = 0
    espejo.price = 45000
    const activeLines = getActiveSummaryQuoteLines(invalidZeroQty)
    expect(activeLines.some(q => q.pieceName === 'Espejo retrovisor izquierdo')).toBe(true)
    expect(validateBudgetForDelivery(invalidZeroQty).valid).toBe(false)

    // 3. Presupuesto Modo A únicamente con inspección no Chapa/Pintura (0 días chapa, 0 paños pintura) SÍ es válido
    const inspectionOnlyNonCP = {
      id: 'job-noncp-only',
      budgetMode: 'summary',
      rec: { cliente: 'Sofía Méndez', patente: 'AF 882 KL' },
      inspection: {
        'Motor|||Block / motor': { status: 'danado', works: ['Reparar'] }
      },
      summaryBudget: { chapaDays: 0, chapaDayPrice: 0, pinturaPanels: 0, pinturaPanelPrice: 0 },
      quote: [],
      pieceQuotes: {}
    }
    syncBudgetFromInspection(inspectionOnlyNonCP)
    inspectionOnlyNonCP.quote[0].qty = 1
    inspectionOnlyNonCP.quote[0].price = 180000
    expect(validateBudgetForDelivery(inspectionOnlyNonCP).valid).toBe(true)
    expect(computeSummaryBudgetTotals(inspectionOnlyNonCP).total).toBe(180000)

    // 4. Modo A con 0 chapa, 0 pintura y solo placeholder 0/0 SÍ se rechaza
    const emptySummary = JSON.parse(JSON.stringify(inspectionOnlyNonCP))
    emptySummary.quote[0].qty = 0
    emptySummary.quote[0].price = 0
    expect(validateBudgetForDelivery(emptySummary).valid).toBe(false)
  })
})

describe('6. Presupuestos históricos y cero mutación silenciosa', () => {
  it('presupuesto legado sin budgetMode usa detailed por defecto y conserva línea histórica combinada "Chapa y pintura" en Otros conceptos sin pérdida', () => {
    const legacyJob = {
      id: 'job-legacy-combined',
      rec: { cliente: 'Héctor Morales', patente: 'AA 123 BB', marca: 'Renault', modelo: 'Sandero' },
      inspection: {
        'Parte trasera|||Portón trasero': { status: 'danado', works: ['Chapa', 'Pintura'] }
      },
      quote: [
        {
          id: 'hist-combined',
          source: 'Parte trasera|||Portón trasero',
          description: 'Portón trasero · Chapa y pintura',
          qty: 1,
          price: 185000
        }
      ],
      discount: 0,
      tax: 0
    }

    expect(resolveBudgetMode(legacyJob)).toBe('detailed')
    syncBudgetFromInspection(legacyJob)
    expect(legacyJob.quote).toHaveLength(1)

    const desc = describeQuoteLine(legacyJob.quote[0])
    expect(desc.category).toBe('otros_conceptos')
    expect(desc.categoryLabel).toBe('Otros conceptos')
    expect(desc.subtotal).toBe(185000)
    expect(legacyJob.quote[0].category).toBeUndefined() // Cero mutación silenciosa

    const det = computeDetailedBudgetTotals(legacyJob)
    const sum = computeSummaryBudgetTotals(legacyJob)
    expect(det.total).toBe(185000)
    expect(det.categoryTotals.otros_conceptos.subtotal).toBe(185000)
    expect(sum.otherSubtotal).toBe(185000)
    expect(sum.categoryTotals.otros_conceptos.subtotal).toBe(185000)
  })

  it('mantiene intacta la categoría histórica no reconocida "cristaleria_old" (cero mutación silenciosa) tanto en piece-budget.js como tras renderizar en JSDOM y sincronizar desde main.js', () => {
    const historicalLine = {
      id: 'hist-unknown-cat',
      source: null,
      category: 'cristaleria_old',
      description: 'Burlete y sellado de cristal histórico',
      qty: 1,
      price: 52000
    }
    const job = {
      id: 'job-hist-readonly',
      number: 'OT-00088',
      status: 'Aprobado',
      rec: { cliente: 'Elena Ruiz', patente: 'AC 404 ER', marca: 'Chevrolet', modelo: 'Cruze', anio: '2020' },
      inspection: {},
      pieceQuotes: {},
      summaryBudget: { chapaDays: 0, chapaDayPrice: 0, pinturaPanels: 0, pinturaPanelPrice: 0 },
      quote: [historicalLine],
      discount: 0,
      tax: 0,
      document: { date: '2026-06-01', validDays: 15, terms: '' }
    }

    // 1. Motor de cálculo (piece-budget.js) — lectura pura, cero mutación
    expect(resolveQuoteLineCategory(historicalLine).category).toBe('otros_conceptos')
    expect(groupNonChapaPinturaQuoteLines(job.quote).byCategory.otros_conceptos.subtotal).toBe(52000)
    expect(computeDetailedBudgetTotals(job).total).toBe(52000)
    expect(computeSummaryBudgetTotals(job).total).toBe(52000)
    syncBudgetFromInspection(job)
    expect(job.quote[0].category).toBe('cristaleria_old')

    // 2. Renderizado real en index.html (Modo B y Modo A) — cero mutación silenciosa
    const dom = createIndexJsdom()
    const win = dom.window
    try {
      const domJob = JSON.parse(JSON.stringify(job))
      win.store.jobs = [domJob]
      win.openJob(domJob.id, 'budget')
      expect(win.active.quote[0].category).toBe('cristaleria_old')
      expect(win.document.getElementById('grandTotal').textContent).toContain('52.000')

      win.setBudgetMode('summary')
      expect(win.active.quote[0].category).toBe('cristaleria_old')
      expect(win.document.querySelector('[data-category-subtotal="otros_conceptos"]').textContent).toContain('52.000')
    } finally {
      win.close()
    }

    // 3. Sincronización desde DOM en main.js (printBudget -> syncActiveJobFromDom) — sin userModified NO sobreescribe
    document.body.innerHTML = `
      <div id="notice" hidden></div>
      <div id="quoteLines">
        <select data-line="0" data-field="category">
          <option value="otros_conceptos" selected>Otros conceptos</option>
        </select>
        <input data-line="0" data-field="qty" value="1" />
        <input data-line="0" data-field="price" value="52000" />
      </div>
      <input id="discount" value="0" />
      <input id="tax" value="0" />
      <input id="quoteDate" value="2026-06-01" />
      <input id="validDays" value="15" />
      <textarea id="terms"></textarea>
      <section id="printDocument"></section>
    `
    window.__dev19PrintWrapped = false
    window.print = vi.fn()
    window.quoteValid = vi.fn(() => true)
    window.saveLocal = vi.fn(() => true)
    window.money = vi.fn(v => formatArsCurrency(v))
    window.safeDate = vi.fn(s => s || '01/06/2026')
    window.expiry = vi.fn(() => '16/06/2026')
    window.store = { shop: { ...DEMO_SHOP }, jobs: [] }
    appAuthState.activeWorkshopProfile = { ...DEMO_SHOP }

    wireEnhancedBudgetAndSettings()
    const mainJob = JSON.parse(JSON.stringify(job))
    window.active = mainJob
    window.printBudget()

    // Wait: el select del DOM tiene value="otros_conceptos" y NO tiene dataset.userModified='true'.
    // syncActiveJobFromDom debe respetar la categoría histórica no reconocida sin sobrescribirla.
    expect(mainJob.quote[0].category).toBe('cristaleria_old')

    // También una línea histórica SIN campo category debe permanecer sin category (undefined) tras printBudget
    const untaggedJob = JSON.parse(JSON.stringify(job))
    delete untaggedJob.quote[0].category
    window.active = untaggedJob
    window.printBudget()
    expect(untaggedJob.quote[0].category).toBeUndefined()
  })
})

describe('Regresiones de presentación (singular/plural, pie PDF A4 y datos del vehículo)', () => {
  it('formatea singular/plural y decimales argentinos sin alterar cálculos en engine, pantalla, PDF, impresión A4 y WhatsApp', () => {
    expect(formatUnitForQuantity('días', 1)).toBe('día')
    expect(formatUnitForQuantity('días', 2)).toBe('días')
    expect(formatUnitForQuantity('días', 1.5)).toBe('días')
    expect(formatUnitForQuantity('paños', 1)).toBe('paño')
    expect(formatUnitForQuantity('paños', 2)).toBe('paños')
    expect(formatUnitForQuantity('paños', 2.5)).toBe('paños')
    expect(formatUnitForQuantity('un.', 1)).toBe('un.')
    expect(formatUnitForQuantity('un.', 3)).toBe('un.')
    expect(formatQuantityWithUnit(1, 'días')).toBe('1 día')
    expect(formatQuantityWithUnit(2, 'días')).toBe('2 días')
    expect(formatQuantityWithUnit(1.5, 'días')).toBe('1,5 días')
    expect(formatQuantityWithUnit(1, 'paños')).toBe('1 paño')
    expect(formatQuantityWithUnit(2, 'paños')).toBe('2 paños')
    expect(formatQuantityWithUnit(2.5, 'paños')).toBe('2,5 paños')

    const jobSingularA = {
      id: 'job-sing-a',
      number: 'OT-00501',
      status: 'Borrador',
      budgetMode: 'summary',
      rec: { cliente: 'Lucas Paz', patente: 'AF 101 AA', marca: 'Ford', modelo: 'Focus', anio: '2020' },
      inspection: {},
      summaryBudget: { chapaDays: 1, chapaDayPrice: 50000, pinturaPanels: 1, pinturaPanelPrice: 80000 },
      quote: [],
      discount: 0,
      tax: 0,
      document: { date: '2026-12-20', validDays: 15, terms: '' }
    }
    const totalsA = computeBudgetTotalsByMode(jobSingularA)
    expect(totalsA.chapaSubtotal).toBe(50000)
    expect(totalsA.pinturaSubtotal).toBe(80000)
    expect(totalsA.total).toBe(130000)

    const summaryLinesA = buildSummaryPresentationLines(jobSingularA)
    expect(summaryLinesA[0].qtyWithUnit).toBe('1 día')
    expect(summaryLinesA[1].qtyWithUnit).toBe('1 paño')

    const waA = buildBudgetWhatsappMessage(jobSingularA, DEMO_SHOP)
    expect(waA).toContain('(1 día x $ 50.000,00): $ 50.000,00')
    expect(waA).toContain('(1 paño x $ 80.000,00): $ 80.000,00')
    expect(waA).toContain('Resumen Chapa (1 día): $ 50.000,00')
    expect(waA).toContain('Resumen Pintura (1 paño): $ 80.000,00')
    expect(waA).not.toContain('1 días')
    expect(waA).not.toContain('1 paños')

    const pdfTextA = extractPdfSearchableText(createBudgetJsPdfDocument(jobSingularA, DEMO_SHOP))
    expect(pdfTextA).toContain('1 día')
    expect(pdfTextA).toContain('1 paño')
    expect(pdfTextA).toContain('Resumen Chapa (1 día):')
    expect(pdfTextA).toContain('Resumen Pintura (1 paño):')
    expect(pdfTextA).not.toContain('1 días')
    expect(pdfTextA).not.toContain('1 paños')

    // Verificar decimales y plural en Modo B
    const jobDetailedDec = {
      id: 'job-dec-b',
      number: 'OT-00502',
      status: 'Borrador',
      budgetMode: 'detailed',
      rec: { cliente: 'Ana Torres', patente: 'AG 202 BB', marca: 'VW', modelo: 'Golf', anio: '2022' },
      inspection: {
        'Lado izquierdo|||Puerta delantera izquierda': { status: 'danado', works: ['Chapa', 'Pintura'] },
        'Parte delantera|||Capot': { status: 'danado', works: ['Chapa', 'Pintura'] }
      },
      quote: [
        {
          id: 'l1',
          source: 'Lado izquierdo|||Puerta delantera izquierda',
          pieceKey: 'Lado izquierdo|||Puerta delantera izquierda',
          pieceName: 'Puerta delantera izquierda',
          workType: 'Chapa',
          workLabel: 'Chapa',
          unit: 'días',
          description: 'Puerta delantera izquierda · Chapa',
          qty: 1,
          price: 60000
        },
        {
          id: 'l2',
          source: 'Parte delantera|||Capot',
          pieceKey: 'Parte delantera|||Capot',
          pieceName: 'Capot',
          workType: 'Chapa',
          workLabel: 'Chapa',
          unit: 'días',
          description: 'Capot · Chapa',
          qty: 1.5,
          price: 60000
        },
        {
          id: 'l3',
          source: 'Lado izquierdo|||Puerta delantera izquierda',
          pieceKey: 'Lado izquierdo|||Puerta delantera izquierda',
          pieceName: 'Puerta delantera izquierda',
          workType: 'Pintura',
          workLabel: 'Pintura',
          unit: 'paños',
          description: 'Puerta delantera izquierda · Pintura',
          qty: 1,
          price: 90000
        },
        {
          id: 'l4',
          source: 'Parte delantera|||Capot',
          pieceKey: 'Parte delantera|||Capot',
          pieceName: 'Capot',
          workType: 'Pintura',
          workLabel: 'Pintura',
          unit: 'paños',
          description: 'Capot · Pintura',
          qty: 2.5,
          price: 90000
        }
      ],
      discount: 0,
      tax: 0,
      document: { date: '2026-12-20', validDays: 15, terms: '' }
    }
    const totalsB = computeBudgetTotalsByMode(jobDetailedDec)
    expect(totalsB.chapaDays).toBe(2.5)
    expect(totalsB.pinturaPanels).toBe(3.5)
    expect(totalsB.total).toBe(465000)

    const waB = buildBudgetWhatsappMessage(jobDetailedDec, DEMO_SHOP)
    expect(waB).toContain('(1 día x $ 60.000,00)')
    expect(waB).toContain('(1,5 días x $ 60.000,00)')
    expect(waB).toContain('(1 paño x $ 90.000,00)')
    expect(waB).toContain('(2,5 paños x $ 90.000,00)')
    expect(waB).toContain('Resumen Chapa (2,5 días):')
    expect(waB).toContain('Resumen Pintura (3,5 paños):')
    expect(waB).not.toContain('1 días')
    expect(waB).not.toContain('1 paños')

    const pdfTextB = extractPdfSearchableText(createBudgetJsPdfDocument(jobDetailedDec, DEMO_SHOP))
    expect(pdfTextB).toContain('1 día')
    expect(pdfTextB).toContain('1,5 días')
    expect(pdfTextB).toContain('1 paño')
    expect(pdfTextB).toContain('2,5 paños')
    expect(pdfTextB).toContain('Resumen Chapa (2,5 días):')
    expect(pdfTextB).toContain('Resumen Pintura (3,5 paños):')

    // Pantalla real (JSDOM index.html)
    const dom = createIndexJsdom()
    const win = dom.window
    const doc = win.document
    win.store.shop = { ...DEMO_SHOP }
    win.store.jobs = [JSON.parse(JSON.stringify(jobSingularA))]
    win.openJob('job-sing-a', 'budget')
    expect(doc.getElementById('chapaTotalLabel').textContent).toBe('Total Chapa (1 día)')
    expect(doc.getElementById('pinturaTotalLabel').textContent).toBe('Total Pintura (1 paño)')

    // Impresión A4 vía index.html fallback y main.js wrapper
    win.print = vi.fn()
    win.printBudget()
    const fallbackPrintHtml = doc.getElementById('printDocument').innerHTML
    expect(fallbackPrintHtml).toContain('1 día')
    expect(fallbackPrintHtml).toContain('1 paño')
    expect(fallbackPrintHtml).toContain('Resumen Chapa (1 día)')
    expect(fallbackPrintHtml).toContain('Resumen Pintura (1 paño)')
    expect(fallbackPrintHtml).not.toContain('1 días')
    expect(fallbackPrintHtml).not.toContain('1 paños')

    // Cambiar a 2 días / 2 paños en pantalla
    const cInput = doc.getElementById('summaryChapaDays')
    const pInput = doc.getElementById('summaryPinturaPanels')
    cInput.value = '2'
    cInput.dispatchEvent(new win.Event('input', { bubbles: true }))
    pInput.value = '2'
    pInput.dispatchEvent(new win.Event('input', { bubbles: true }))
    expect(doc.getElementById('chapaTotalLabel').textContent).toBe('Total Chapa (2 días)')
    expect(doc.getElementById('pinturaTotalLabel').textContent).toBe('Total Pintura (2 paños)')

    // Main.js printBudget con Modo B (1 día, 1,5 días, 1 paño, 2,5 paños)
    document.body.innerHTML = `<div id="notice" hidden></div><section id="printDocument"></section>`
    window.__dev19PrintWrapped = false
    window.print = vi.fn()
    window.quoteValid = vi.fn(() => true)
    window.saveLocal = vi.fn(() => true)
    window.money = vi.fn(v => formatArsCurrency(v))
    window.safeDate = vi.fn(s => s || '20/12/2026')
    window.expiry = vi.fn(() => '04/01/2027')
    window.store = { shop: { ...DEMO_SHOP }, jobs: [] }
    appAuthState.activeWorkshopProfile = { ...DEMO_SHOP }
    wireEnhancedBudgetAndSettings()

    window.active = jobDetailedDec
    window.printBudget()
    const mainPrintHtmlB = document.getElementById('printDocument').innerHTML
    expect(mainPrintHtmlB).toContain('1 día')
    expect(mainPrintHtmlB).toContain('1,5 días')
    expect(mainPrintHtmlB).toContain('1 paño')
    expect(mainPrintHtmlB).toContain('2,5 paños')
    expect(mainPrintHtmlB).toContain('Resumen Chapa (2,5 días)')
    expect(mainPrintHtmlB).toContain('Resumen Pintura (3,5 paños)')
    expect(mainPrintHtmlB).not.toContain('1 días')
    expect(mainPrintHtmlB).not.toContain('1 paños')
  })

  it('ajusta el pie de página comercial del PDF en múltiples líneas dentro del ancho A4 sin truncarlo ni superponerlo con la firma', () => {
    const longShop = {
      name: 'Crash Solution Chapa Pintura y Estética Vehicular Integral',
      legal_name: 'Crash Solution Servicios Automotores Avanzados Sociedad de Responsabilidad Limitada',
      tax_id: '30-71234567-9',
      address: 'Av. Warnes 1450 PB Local 12, Villa Crespo, Ciudad Autónoma de Buenos Aires, República Argentina',
      phone: '+54 11 4855-0100 Interno 204',
      whatsapp: '+54 9 11 5555-8899',
      email: 'presupuestos.corporativos@crashsolution-tallerintegral.com.ar'
    }
    const job = createDemoBudgetJob({ budgetMode: 'summary', paintType: 'Bicapa' })
    const pdfDoc = createBudgetJsPdfDocument(job, longShop)

    // Verificar que el texto comercial completo no se recorta a 135 caracteres
    const fullText = extractPdfSearchableText(pdfDoc)
    expect(fullText).toContain('presupuestos.corporativos@crashsolution-tallerintegral.com.ar')
    expect(fullText).toContain('República Argentina')

    // Verificar geometría real del pie de página y de la firma dentro de A4 (ancho útil = 180 mm)
    const contentWidth = 180
    const footerSummary = [
      longShop.name,
      longShop.legal_name,
      'CUIT 30-71234567-9',
      longShop.address,
      `Tel: ${longShop.phone}`,
      `WhatsApp: ${longShop.whatsapp}`,
      longShop.email
    ].join(' · ')
    pdfDoc.setFont('helvetica', 'normal')
    pdfDoc.setFontSize(7.6)
    const wrapped = pdfDoc.splitTextToSize(footerSummary, contentWidth)
    expect(wrapped.length).toBeGreaterThanOrEqual(2)
    for (const line of wrapped) {
      expect(pdfDoc.getTextWidth(line)).toBeLessThanOrEqual(contentWidth + 0.01)
    }

    // Extraer coordenadas Y reales de la firma y de la primera línea del pie en el stream de contenido PDF (`x y Td`)
    const pageCount = pdfDoc.getNumberOfPages()
    expect(pageCount).toBeGreaterThanOrEqual(1)
    const lastPageStream = pdfDoc.internal.pages[pageCount].join('\n')
    const lineTextMatches = [...lastPageStream.matchAll(/([\d.]+) ([\d.]+) Td\s*\(([^)]*)\)\s*Tj/g)]
    const sigMatch = lineTextMatches.find(m => m[3].includes('FIRMA Y SELLO DEL TALLER EMISOR'))
    const footerLineMatches = lineTextMatches.filter(m =>
      Number(m[2]) < 100 &&
      (m[3].includes('Crash Solution Chapa Pintura') ||
        m[3].includes('presupuestos.corporativos@') ||
        m[3].includes('Presupuesto estimativo sujeto'))
    )
    expect(sigMatch).toBeTruthy()
    expect(footerLineMatches.length).toBeGreaterThanOrEqual(3)
    // En coordenadas PDF (eje Y de abajo hacia arriba), la firma debe estar claramente por encima del pie
    const sigY = Number(sigMatch[2])
    const highestFooterY = Math.max(...footerLineMatches.map(m => Number(m[2])))
    expect(sigY).toBeGreaterThan(highestFooterY + 12)
    // Verificar que las líneas del pie comiencen en el margen izquierdo (15 mm ≈ 42.52 pt) y no se trunquen
    for (const m of footerLineMatches) {
      expect(Number(m[1])).toBeCloseTo(42.52, 0)
    }
    const pdfBytes = generateBudgetPdfBytes(job, longShop)
    expect(verifyPdfBytesIntegrity(pdfBytes).valid).toBe(true)
  })

  it('muestra datos del vehículo coherentemente en WhatsApp, PDF e impresión A4 sin repetir la patente ni inventar datos', () => {
    // 1. Solo patente (caso reportado: AS566GHHG)
    expect(formatVehicleDisplayLabel({ patente: 'AS566GHHG' })).toBe('No especificado')
    // 2. Marca y modelo sin año
    expect(formatVehicleDisplayLabel({ marca: 'Renault', modelo: 'Kangoo', patente: 'AA 111 BB' })).toBe('Renault Kangoo')
    // 3. Año y patente sin marca/modelo
    expect(formatVehicleDisplayLabel({ anio: '2021', patente: 'AS566GHHG' })).toBe('No especificado')
    // 4. Marca, modelo y año completos
    expect(formatVehicleDisplayLabel({ marca: 'Toyota', modelo: 'Corolla', anio: '2020', patente: 'AF 901 CD' })).toBe('Toyota Corolla 2020')

    const makePlateOnlyJob = () => ({
      id: 'job-plate-only',
      number: 'OT-00509',
      status: 'Borrador',
      budgetMode: 'summary',
      rec: { cliente: 'Carlos Díaz', patente: 'AS566GHHG', marca: '', modelo: '', anio: '' },
      inspection: {},
      summaryBudget: { chapaDays: 1, chapaDayPrice: 50000, pinturaPanels: 0, pinturaPanelPrice: 0 },
      quote: [],
      discount: 0,
      tax: 0,
      document: { date: '2026-12-20', validDays: 15, terms: '' }
    })

    const plateOnlyJob = makePlateOnlyJob()
    const waPlateOnly = buildBudgetWhatsappMessage(plateOnlyJob, DEMO_SHOP)
    expect(waPlateOnly).toContain('*Vehículo:* No especificado')
    expect(waPlateOnly).toContain('*Patente:* AS566GHHG')
    expect(waPlateOnly).not.toContain('(AS566GHHG)')
    expect(waPlateOnly.match(/AS566GHHG/g)).toHaveLength(1)

    const pdfPlateOnly = extractPdfSearchableText(createBudgetJsPdfDocument(plateOnlyJob, DEMO_SHOP))
    expect(pdfPlateOnly).toContain('No especificado')
    expect(pdfPlateOnly).toContain('Patente: AS566GHHG')
    expect(pdfPlateOnly).not.toContain('(AS566GHHG)')
    expect(pdfPlateOnly.match(/AS566GHHG/g)).toHaveLength(1)

    // Impresión A4 en main.js
    document.body.innerHTML = `<div id="notice" hidden></div><section id="printDocument"></section>`
    window.__dev19PrintWrapped = false
    window.print = vi.fn()
    window.quoteValid = vi.fn(() => true)
    window.saveLocal = vi.fn(() => true)
    window.money = vi.fn(v => formatArsCurrency(v))
    window.safeDate = vi.fn(s => s || '20/12/2026')
    window.expiry = vi.fn(() => '04/01/2027')
    window.store = { shop: { ...DEMO_SHOP }, jobs: [] }
    appAuthState.activeWorkshopProfile = { ...DEMO_SHOP }
    wireEnhancedBudgetAndSettings()

    window.active = plateOnlyJob
    window.printBudget()
    const printPlateOnly = document.getElementById('printDocument').innerHTML
    expect(printPlateOnly).toContain('<b>No especificado</b>')
    expect(printPlateOnly).toContain('Patente: <b>AS566GHHG</b>')
    expect(printPlateOnly).not.toContain('(AS566GHHG)')
    expect(printPlateOnly.match(/AS566GHHG/g)).toHaveLength(1)

    // Caso año + patente sin marca/modelo: no repite patente y sí conserva Año
    const yearPlateJob = makePlateOnlyJob()
    yearPlateJob.rec.anio = '2021'
    const waYearPlate = buildBudgetWhatsappMessage(yearPlateJob, DEMO_SHOP)
    expect(waYearPlate).toContain('*Vehículo:* No especificado')
    expect(waYearPlate).toContain('*Año:* 2021')
    expect(waYearPlate).toContain('*Patente:* AS566GHHG')
    expect(waYearPlate).not.toContain('(AS566GHHG)')

    // Caso completo: marca + modelo + año + patente (no repite patente en Vehículo)
    const fullJob = makePlateOnlyJob()
    fullJob.rec = { cliente: 'Carlos Díaz', patente: 'AS566GHHG', marca: 'Toyota', modelo: 'Corolla', anio: '2020' }
    const waFull = buildBudgetWhatsappMessage(fullJob, DEMO_SHOP)
    expect(waFull).toContain('*Vehículo:* Toyota Corolla 2020')
    expect(waFull).toContain('*Año:* 2020')
    expect(waFull).toContain('*Patente:* AS566GHHG')
    expect(waFull).not.toContain('(AS566GHHG)')
    expect(waFull.match(/AS566GHHG/g)).toHaveLength(1)

    const pdfFull = extractPdfSearchableText(createBudgetJsPdfDocument(fullJob, DEMO_SHOP))
    expect(pdfFull).toContain('Toyota Corolla 2020')
    expect(pdfFull).toContain('Patente: AS566GHHG')
    expect(pdfFull.match(/AS566GHHG/g)).toHaveLength(1)

    window.active = fullJob
    window.printBudget()
    const printFull = document.getElementById('printDocument').innerHTML
    expect(printFull).toContain('<b>Toyota Corolla 2020</b>')
    expect(printFull).toContain('Patente: <b>AS566GHHG</b>')
    expect(printFull).toContain('Año: <b>2020</b>')
    expect(printFull.match(/AS566GHHG/g)).toHaveLength(1)
  })
})
