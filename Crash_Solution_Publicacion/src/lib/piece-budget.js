/**
 * DEV-35: Presupuesto por pieza e intervención generado desde la inspección,
 * con taxonomía unificada de categorías para Modo A (Resumido) y Modo B (Detallado).
 *
 * - La inspección determina qué intervenciones requiere cada pieza (Chapa, Pintura, Pulido, Reparar/Reacondicionar, Reemplazar).
 * - En el paso Presupuesto se cargan las cantidades (días de chapa, paños de pintura, unidades) y tarifas unitarias.
 * - No crea cantidades ni tarifas predeterminadas ficticias.
 * - Calcula subtotales por intervención, subtotales por pieza, totales separados de Chapa y Pintura
 *   y subtotales agrupados por categoría para todos los conceptos no Chapa/Pintura en ambos modos.
 */

const toSafeNumber = v => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0)
const toBounded = (v, min, max) => Math.min(max, Math.max(min, toSafeNumber(v)))

const defaultUid = () =>
  globalThis.crypto?.randomUUID?.() || `q-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`

export const VALID_BUDGET_MODES = Object.freeze(['detailed', 'summary'])
export const VALID_PAINT_TYPES = Object.freeze(['Bicapa', 'Tricapa'])

export const FALLBACK_BUDGET_CATEGORY = 'otros_conceptos'

export const BUDGET_CATEGORIES = Object.freeze([
  Object.freeze({
    key: 'chapa',
    label: 'Chapa',
    selectableForManual: false,
    isChapaOrPintura: true
  }),
  Object.freeze({
    key: 'pintura',
    label: 'Pintura',
    selectableForManual: false,
    isChapaOrPintura: true
  }),
  Object.freeze({
    key: 'repuestos',
    label: 'Repuestos',
    selectableForManual: true,
    isChapaOrPintura: false
  }),
  Object.freeze({
    key: 'otros_trabajos',
    label: 'Otros trabajos o servicios',
    selectableForManual: true,
    isChapaOrPintura: false
  }),
  Object.freeze({
    key: 'tercerizados',
    label: 'Servicios tercerizados',
    selectableForManual: true,
    isChapaOrPintura: false
  }),
  Object.freeze({
    key: 'otros_conceptos',
    label: 'Otros conceptos',
    selectableForManual: true,
    isChapaOrPintura: false
  })
])

export const MANUAL_BUDGET_CATEGORIES = Object.freeze(
  BUDGET_CATEGORIES.filter(cat => cat.selectableForManual)
)

const BUDGET_CATEGORY_BY_KEY = Object.freeze(
  BUDGET_CATEGORIES.reduce((acc, cat) => {
    acc[cat.key] = cat
    return acc
  }, {})
)

const NON_CHAPA_PINTURA_CATEGORIES = Object.freeze(
  BUDGET_CATEGORIES.filter(cat => !cat.isChapaOrPintura)
)

const CATEGORY_ALIAS_MAP = Object.freeze({
  chapa: 'chapa',
  pintura: 'pintura',
  repuesto: 'repuestos',
  repuestos: 'repuestos',
  otros_trabajos: 'otros_trabajos',
  otros_trabajos_o_servicios: 'otros_trabajos',
  servicios: 'otros_trabajos',
  mano_de_obra: 'otros_trabajos',
  mecanica: 'otros_trabajos',
  pulido: 'otros_trabajos',
  lavado: 'otros_trabajos',
  reparacion: 'otros_trabajos',
  tercerizados: 'tercerizados',
  tercerizado: 'tercerizados',
  servicio_tercerizado: 'tercerizados',
  servicios_tercerizados: 'tercerizados',
  terceros: 'tercerizados',
  otros_conceptos: 'otros_conceptos',
  otros: 'otros_conceptos'
})

const WORK_TYPE_CATEGORY_MAP = Object.freeze({
  chapa: 'chapa',
  pintura: 'pintura',
  repuesto: 'repuestos',
  repuestos: 'repuestos',
  reemplazar: 'repuestos',
  reponer: 'repuestos',
  reemplazo: 'repuestos',
  reparar: 'otros_trabajos',
  reacondicionar: 'otros_trabajos',
  reparacion: 'otros_trabajos',
  pulido: 'otros_trabajos',
  pulida: 'otros_trabajos',
  lavado: 'otros_trabajos',
  mecanica: 'otros_trabajos',
  tercerizado: 'tercerizados',
  tercerizados: 'tercerizados',
  servicio_tercerizado: 'tercerizados',
  servicios_tercerizados: 'tercerizados',
  terceros: 'tercerizados'
})

function normalizeLookupToken(raw) {
  return String(raw ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
}

function hasExplicitCategoryValue(line) {
  return line?.category !== undefined && line?.category !== null && String(line.category).trim() !== ''
}

function extractLinePieceKey(line = {}) {
  const rawSource = line?.source ? String(line.source) : null
  const source = rawSource && rawSource !== 'manual' && rawSource !== 'inspection' ? rawSource : null
  return line?.pieceKey ? String(line.pieceKey) : source
}

function inferWorkTypeFromLine(line = {}, pieceKey = extractLinePieceKey(line)) {
  const rawDesc = String(line?.description || line?.desc || '').trim()
  let inferredWorkType = line?.workType ? String(line.workType).trim() : ''

  if (!inferredWorkType && pieceKey) {
    const suffix = rawDesc.includes('·') ? rawDesc.split('·').slice(1).join('·').trim() : rawDesc
    const lowerSuffix = suffix.toLowerCase()
    // Guard Pulido-first: "Pulido" / "Pulido de pintura" nunca debe clasificarse como Chapa o Pintura
    if (/\bpulid[oa]\b/i.test(lowerSuffix)) {
      inferredWorkType = 'Pulido'
    } else {
      const hasChapa = /\bchapa\b/i.test(lowerSuffix)
      const hasPintura = /\bpintura\b/i.test(lowerSuffix)
      if (hasChapa && !hasPintura) inferredWorkType = 'Chapa'
      else if (hasPintura && !hasChapa) inferredWorkType = 'Pintura'
      else if (/\b(reemplazar|reponer|reemplazo)\b/i.test(lowerSuffix)) inferredWorkType = 'Reemplazar'
      else if (/\b(reparar|reacondicionar)\b/i.test(lowerSuffix)) {
        inferredWorkType = /\breparar\b/i.test(lowerSuffix) ? 'Reparar' : 'Reacondicionar'
      }
    }
  }

  return inferredWorkType
}

/**
 * Normaliza un valor crudo de categoría a una clave canónica de BUDGET_CATEGORIES,
 * o devuelve `null` si el valor es vacío o no reconocido (nunca muta el dato original).
 */
export function normalizeBudgetCategory(raw) {
  const token = normalizeLookupToken(raw)
  if (!token) return null
  return CATEGORY_ALIAS_MAP[token] || null
}

/**
 * Devuelve la etiqueta legible en español para una clave de categoría canónica.
 * Si la clave no es reconocida, devuelve la etiqueta de `FALLBACK_BUDGET_CATEGORY`.
 */
export function getBudgetCategoryLabel(key) {
  const direct = BUDGET_CATEGORY_BY_KEY[key]
  if (direct) return direct.label
  const normalized = normalizeBudgetCategory(key)
  if (normalized && BUDGET_CATEGORY_BY_KEY[normalized]) {
    return BUDGET_CATEGORY_BY_KEY[normalized].label
  }
  return BUDGET_CATEGORY_BY_KEY[FALLBACK_BUDGET_CATEGORY].label
}

/**
 * Resuelve la categoría de un renglón del presupuesto en modo estrictamente solo lectura
 * (NUNCA muta `line` ni sobrescribe `line.category` en registros históricos).
 */
export function resolveQuoteLineCategory(line = {}, workMeta = null) {
  const safeLine = line && typeof line === 'object' ? line : {}
  const explicit = hasExplicitCategoryValue(safeLine)
  const rawCategory = explicit ? String(safeLine.category) : ''

  if (explicit) {
    const normalized = normalizeBudgetCategory(rawCategory)
    if (normalized) {
      return {
        category: normalized,
        categoryLabel: getBudgetCategoryLabel(normalized),
        isFallback: false,
        rawCategory
      }
    }
    return {
      category: FALLBACK_BUDGET_CATEGORY,
      categoryLabel: getBudgetCategoryLabel(FALLBACK_BUDGET_CATEGORY),
      isFallback: true,
      rawCategory
    }
  }

  const candidateWorkType =
    (workMeta && typeof workMeta === 'object' && workMeta.workType) ||
    inferWorkTypeFromLine(safeLine) ||
    (safeLine.workLabel ? String(safeLine.workLabel).trim() : '')

  const workToken = normalizeLookupToken(candidateWorkType)
  const mappedFromWork = workToken ? WORK_TYPE_CATEGORY_MAP[workToken] || null : null

  if (mappedFromWork) {
    return {
      category: mappedFromWork,
      categoryLabel: getBudgetCategoryLabel(mappedFromWork),
      isFallback: false,
      rawCategory: ''
    }
  }

  return {
    category: FALLBACK_BUDGET_CATEGORY,
    categoryLabel: getBudgetCategoryLabel(FALLBACK_BUDGET_CATEGORY),
    isFallback: true,
    rawCategory: ''
  }
}

/**
 * Formatea una cantidad numérica en formato argentino (coma decimal, ej. 2,5)
 * sin alterar la precisión ni el tipo numérico utilizado en los cálculos.
 */
export function formatArQuantity(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  const rounded = Math.round(Math.max(0, n) * 100) / 100
  return new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  }).format(rounded)
}

/**
 * Devuelve la forma singular o plural en español para unidades contables (`día`/`días`, `paño`/`paños`).
 * Conserva sin cambios cualquier otra unidad (`un.`, `ítem`, `ítems`, etc.).
 */
export function formatUnitForQuantity(unit, qty) {
  const cleanUnit = String(unit ?? '').trim()
  if (!cleanUnit) return ''
  const isSingular = Math.abs(toSafeNumber(qty) - 1) < 1e-9
  const lower = cleanUnit.toLowerCase()
  if (lower === 'días' || lower === 'dias' || lower === 'día' || lower === 'dia') {
    return isSingular ? 'día' : 'días'
  }
  if (lower === 'paños' || lower === 'panos' || lower === 'paño' || lower === 'pano') {
    return isSingular ? 'paño' : 'paños'
  }
  return cleanUnit
}

/**
 * Formatea una cantidad con decimales argentinos y su unidad en singular o plural.
 * Ej.: `1 día`, `2 días`, `1,5 días`, `1 paño`, `2 paños`, `2,5 paños`.
 */
export function formatQuantityWithUnit(qty, unit) {
  const qtyFormatted = formatArQuantity(qty)
  const displayUnit = formatUnitForQuantity(unit, qty)
  return displayUnit ? `${qtyFormatted} ${displayUnit}` : qtyFormatted
}

/**
 * Resuelve el modo de presupuesto individual del trabajo ('detailed' | 'summary').
 * No modifica presupuestos históricos: si no tienen modo explícito, usa 'detailed'.
 */
export function resolveBudgetMode(job = {}, modeOverride = null) {
  const candidate = String(modeOverride || job?.budgetMode || job?.document?.budgetMode || '')
    .trim()
    .toLowerCase()
  if (candidate === 'summary' || candidate === 'resumido' || candidate === 'a') {
    return 'summary'
  }
  return 'detailed'
}

/**
 * Normaliza los valores manuales del Modo A (Totalizar al final).
 */
export function normalizeSummaryBudget(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const chapaDays = Math.round(toSafeNumber(src.chapaDays) * 100) / 100
  const chapaDayPrice = toSafeNumber(src.chapaDayPrice ?? src.chapaDayRate)
  const pinturaPanels = Math.round(toSafeNumber(src.pinturaPanels) * 100) / 100
  const pinturaPanelPrice = toSafeNumber(src.pinturaPanelPrice ?? src.pinturaPanelRate)
  return {
    chapaDays,
    chapaDayPrice,
    chapaDayRate: chapaDayPrice,
    chapaSubtotal: chapaDays * chapaDayPrice,
    pinturaPanels,
    pinturaPanelPrice,
    pinturaPanelRate: pinturaPanelPrice,
    pinturaSubtotal: pinturaPanels * pinturaPanelPrice
  }
}

/**
 * Normaliza el tipo de pintura del vehículo ('Bicapa' | 'Tricapa' | '').
 * Nunca selecciona un valor automáticamente ni altera tarifas.
 */
export function normalizePaintType(raw) {
  const clean = String(raw ?? '').trim().toLowerCase()
  if (clean === 'bicapa') return 'Bicapa'
  if (clean === 'tricapa') return 'Tricapa'
  return ''
}

export function resolvePaintType(job = {}) {
  return normalizePaintType(job?.paintType ?? job?.document?.paintType ?? '')
}

export function resolveBudgetObservations(job = {}) {
  const obs = job?.document?.terms ?? job?.document?.observations ?? job?.observations ?? ''
  return String(obs || '').trim()
}

/**
 * Normaliza el nombre de una intervención marcada en la inspección.
 */
export function normalizeWorkIntervention(rawWork) {
  const clean = String(rawWork || '').trim()
  const lower = clean.toLowerCase()

  if (lower === 'chapa') {
    return {
      workType: 'Chapa',
      workLabel: 'Chapa',
      unit: 'días',
      qtyLabel: 'Días de chapa',
      priceLabel: 'Precio por día',
      qtyPlaceholder: 'Ej. 2',
      pricePlaceholder: 'Tarifa por día',
      step: '0.5'
    }
  }

  if (lower === 'pintura') {
    return {
      workType: 'Pintura',
      workLabel: 'Pintura',
      unit: 'paños',
      qtyLabel: 'Paños de pintura',
      priceLabel: 'Precio por paño',
      qtyPlaceholder: 'Ej. 1,5',
      pricePlaceholder: 'Tarifa por paño',
      step: '0.5'
    }
  }

  if (lower === 'pulido' || lower === 'pulida') {
    return {
      workType: 'Pulido',
      workLabel: 'Pulido',
      unit: 'un.',
      qtyLabel: 'Cantidad (pulido)',
      priceLabel: 'Precio por pulido',
      qtyPlaceholder: 'Cant.',
      pricePlaceholder: 'Precio unitario',
      step: '1'
    }
  }

  if (lower === 'reponer' || lower === 'reemplazar' || lower === 'reemplazo') {
    return {
      workType: 'Reemplazar',
      workLabel: 'Reemplazar',
      unit: 'un.',
      qtyLabel: 'Cantidad (reemplazo)',
      priceLabel: 'Precio por reemplazo',
      qtyPlaceholder: 'Cant.',
      pricePlaceholder: 'Precio unitario',
      step: '1'
    }
  }

  if (lower === 'reacondicionar' || lower === 'reparar' || lower === 'reparación' || lower === 'reparacion') {
    const label = lower === 'reparar' ? 'Reparar' : 'Reacondicionar'
    return {
      workType: 'Reparar',
      workLabel: label,
      unit: 'un.',
      qtyLabel: `Cantidad (${label.toLowerCase()})`,
      priceLabel: `Precio por ${label.toLowerCase()}`,
      qtyPlaceholder: 'Cant.',
      pricePlaceholder: 'Precio unitario',
      step: '1'
    }
  }

  return {
    workType: clean || 'Trabajo',
    workLabel: clean || 'Trabajo',
    unit: 'un.',
    qtyLabel: 'Cantidad',
    priceLabel: 'Precio por unidad',
    qtyPlaceholder: 'Cant.',
    pricePlaceholder: 'Precio unitario',
    step: '0.5'
  }
}

/**
 * Extrae metadatos normalizados de cualquier renglón del presupuesto (nuevo o histórico).
 * Nunca muta el objeto `line` recibido.
 */
export function describeQuoteLine(line = {}) {
  const safeLine = line && typeof line === 'object' ? line : {}
  const pieceKey = extractLinePieceKey(safeLine)
  const hasSeparator = Boolean(pieceKey && pieceKey.includes('|||'))
  const zoneName = safeLine?.zoneName || safeLine?.area || (hasSeparator ? pieceKey.split('|||')[0] : '')
  const pieceName =
    safeLine?.pieceName ||
    safeLine?.piece ||
    (hasSeparator ? pieceKey.split('|||')[1] : '') ||
    (pieceKey && !hasSeparator ? pieceKey : '')

  const rawDesc = String(safeLine?.description || safeLine?.desc || '').trim()
  const inferredWorkType = inferWorkTypeFromLine(safeLine, pieceKey)

  const meta = inferredWorkType ? normalizeWorkIntervention(safeLine?.workLabel || inferredWorkType) : null
  const workType = meta ? meta.workType : ''
  const workLabel = safeLine?.workLabel || (meta ? meta.workLabel : '')
  const unit = safeLine?.unit || (meta ? meta.unit : 'un.')
  const qtyLabel = meta ? meta.qtyLabel : 'Cantidad'
  const priceLabel = meta ? meta.priceLabel : 'Precio por unidad'
  const qty = toSafeNumber(safeLine?.qty)
  const price = toSafeNumber(safeLine?.price)
  const subtotal = qty * price

  const displayDescription =
    pieceName && workLabel
      ? `${pieceName} · ${workLabel}`
      : rawDesc || (pieceName ? pieceName : 'Trabajo o repuesto')

  const qtyFormatted = formatArQuantity(qty)
  const displayUnit = formatUnitForQuantity(unit, qty)
  const qtyWithUnit = formatQuantityWithUnit(qty, unit)

  const categoryInfo = resolveQuoteLineCategory(safeLine, meta)
  const isChapaOrPintura = categoryInfo.category === 'chapa' || categoryInfo.category === 'pintura'

  return {
    isInspectionPiece: Boolean(pieceKey && workType),
    pieceKey: pieceKey || null,
    zoneName,
    pieceName,
    workType,
    workLabel,
    unit,
    displayUnit,
    qtyLabel,
    priceLabel,
    qtyPlaceholder: meta?.qtyPlaceholder || 'Cant.',
    pricePlaceholder: meta?.pricePlaceholder || 'Precio unitario',
    step: meta?.step || '0.1',
    qty,
    qtyFormatted,
    price,
    subtotal,
    displayDescription,
    qtyWithUnit,
    category: categoryInfo.category,
    categoryLabel: categoryInfo.categoryLabel,
    isCategoryFallback: categoryInfo.isFallback,
    rawCategory: categoryInfo.rawCategory,
    isChapaOrPintura
  }
}

/**
 * Fuente única de verdad para agrupar todos los renglones que NO son Chapa ni Pintura
 * (tanto ítems manuales como ítems provenientes de inspección como Reemplazar, Reparar o Pulido).
 * Usada por `computeDetailedBudgetTotals`, `computeSummaryBudgetTotals` y `buildSummaryPresentationLines`.
 */
export function groupNonChapaPinturaQuoteLines(quoteLines = [], { includeZeroUnpriced = false } = {}) {
  const list = Array.isArray(quoteLines) ? quoteLines : []
  const buckets = new Map()
  for (const cat of NON_CHAPA_PINTURA_CATEGORIES) {
    buckets.set(cat.key, {
      category: cat.key,
      categoryLabel: cat.label,
      items: [],
      itemCount: 0,
      subtotal: 0
    })
  }

  const items = []
  let subtotal = 0

  for (let index = 0; index < list.length; index += 1) {
    const rawLine = list[index]
    if (!rawLine || typeof rawLine !== 'object') continue
    const info = describeQuoteLine(rawLine)
    if (info.isChapaOrPintura) continue

    const rawDesc = String(rawLine.description || rawLine.desc || '').trim()
    const hasLineLabel = Boolean(rawDesc || String(rawLine.piece || rawLine.pieceName || '').trim())

    if (!includeZeroUnpriced) {
      const isIncluded = info.isInspectionPiece
        ? info.qty > 0 || info.subtotal > 0
        : hasLineLabel || info.subtotal > 0
      if (!isIncluded) continue
    }

    const entry = {
      ...info,
      id: rawLine.id || '',
      index,
      rawLine,
      description: rawDesc || info.displayDescription
    }

    const bucket = buckets.get(info.category) || buckets.get(FALLBACK_BUDGET_CATEGORY)
    bucket.items.push(entry)
    bucket.itemCount += 1
    bucket.subtotal += info.subtotal
    items.push(entry)
    subtotal += info.subtotal
  }

  const groups = []
  const byCategory = {}
  for (const cat of NON_CHAPA_PINTURA_CATEGORIES) {
    const bucket = buckets.get(cat.key)
    if (bucket.itemCount > 0) {
      groups.push(bucket)
      byCategory[cat.key] = bucket
    }
  }

  return {
    groups,
    items,
    subtotal,
    byCategory
  }
}

/**
 * Devuelve los renglones no Chapa/Pintura relevantes para validación en Modo A (Resumido):
 * - Incluye todas las líneas manuales (`!info.isInspectionPiece`).
 * - Incluye líneas de inspección no Chapa/Pintura únicamente cuando `qty > 0 || price > 0`
 *   (de modo que los placeholders de inspección en 0/0 no bloqueen la entrega, mientras que
 *   un renglón con `price > 0 && qty === 0` sí sea detectado por la validación).
 */
export function getActiveSummaryQuoteLines(job = {}) {
  const quoteLines = Array.isArray(job?.quote) ? job.quote : []
  const active = []
  for (const rawLine of quoteLines) {
    if (!rawLine || typeof rawLine !== 'object') continue
    const info = describeQuoteLine(rawLine)
    if (info.isChapaOrPintura) continue
    if (!info.isInspectionPiece || info.qty > 0 || info.price > 0) {
      active.push(rawLine)
    }
  }
  return active
}

function buildCategoryTotalsAndGroups({
  chapaSubtotal,
  chapaDays,
  chapaCount,
  pinturaSubtotal,
  pinturaPanels,
  pinturaCount,
  nonChapaPintura
}) {
  const categoryTotals = {}
  const categoryGroups = []

  const chapaEntry = {
    key: 'chapa',
    category: 'chapa',
    label: getBudgetCategoryLabel('chapa'),
    categoryLabel: getBudgetCategoryLabel('chapa'),
    subtotal: chapaSubtotal,
    itemCount: chapaCount,
    qty: chapaDays,
    unit: 'días'
  }
  categoryTotals.chapa = chapaEntry
  if (chapaCount > 0 || chapaSubtotal > 0) {
    categoryGroups.push(chapaEntry)
  }

  const pinturaEntry = {
    key: 'pintura',
    category: 'pintura',
    label: getBudgetCategoryLabel('pintura'),
    categoryLabel: getBudgetCategoryLabel('pintura'),
    subtotal: pinturaSubtotal,
    itemCount: pinturaCount,
    qty: pinturaPanels,
    unit: 'paños'
  }
  categoryTotals.pintura = pinturaEntry
  if (pinturaCount > 0 || pinturaSubtotal > 0) {
    categoryGroups.push(pinturaEntry)
  }

  for (const cat of NON_CHAPA_PINTURA_CATEGORIES) {
    const grp = nonChapaPintura.byCategory[cat.key] || null
    const entry = {
      key: cat.key,
      category: cat.key,
      label: cat.label,
      categoryLabel: cat.label,
      subtotal: grp ? grp.subtotal : 0,
      itemCount: grp ? grp.itemCount : 0,
      items: grp ? grp.items : []
    }
    categoryTotals[cat.key] = entry
    if (grp && grp.itemCount > 0) {
      categoryGroups.push(entry)
    }
  }

  return { categoryTotals, categoryGroups }
}

/**
 * Sincroniza `job.quote` a partir de las piezas marcadas como dañadas en `job.inspection`.
 * - Crea una entrada editable por cada intervención seleccionada en cada pieza (Chapa, Pintura, Pulido, Reparar/Reacondicionar, Reemplazar).
 * - NO asigna cantidades ni tarifas predeterminadas ficticias (inicia en 0 para que el usuario las complete).
 * - Conserva las cantidades, tarifas y categoría explícita ya cargadas al volver a la inspección y regresar al presupuesto.
 * - Evita duplicar líneas automáticas y mantiene intactos los trabajos/repuestos manuales e históricos.
 */
export function syncBudgetFromInspection(job, uidFn = defaultUid) {
  if (!job || typeof job !== 'object') return { added: 0, updated: false }
  if (!Array.isArray(job.quote)) job.quote = []
  if (!job.pieceQuotes || typeof job.pieceQuotes !== 'object' || Array.isArray(job.pieceQuotes)) {
    job.pieceQuotes = {}
  }

  const inspection = job.inspection && typeof job.inspection === 'object' ? job.inspection : {}

  // 1. Resguardar en job.pieceQuotes cualquier valor actual de líneas vinculadas a piezas
  for (const q of job.quote) {
    if (!q || typeof q !== 'object') continue
    const info = describeQuoteLine(q)
    if (info.pieceKey && info.workType) {
      const sKey = q.sourceKey || `${info.pieceKey}::${info.workType}`
      q.sourceKey = sKey
      q.pieceKey = info.pieceKey
      q.pieceName = info.pieceName
      q.zoneName = info.zoneName
      q.workType = info.workType
      q.workLabel = info.workLabel
      q.unit = info.unit
      const savedEntry = {
        qty: toSafeNumber(q.qty),
        price: toSafeNumber(q.price),
        unit: info.unit,
        workType: info.workType,
        workLabel: info.workLabel,
        pieceKey: info.pieceKey,
        pieceName: info.pieceName,
        zoneName: info.zoneName,
        description: info.displayDescription
      }
      if (hasExplicitCategoryValue(q)) {
        savedEntry.category = String(q.category)
      }
      job.pieceQuotes[sKey] = savedEntry
    }
  }

  // 2. Identificar piezas dañadas y sus intervenciones activas en la inspección
  const damagedEntries = Object.entries(inspection).filter(([, v]) => v && v.status === 'danado')
  const desiredSourceKeys = new Set()
  const preservedLegacySources = new Set()
  let added = 0
  let updated = false

  // Mapa rápido de líneas actuales por sourceKey
  const existingBySourceKey = new Map()
  for (const q of job.quote) {
    if (q?.sourceKey) {
      existingBySourceKey.set(q.sourceKey, q)
    }
  }

  const nextInspectionLinesByPiece = new Map()

  for (const [pieceKey, v] of damagedEntries) {
    const hasSep = pieceKey.includes('|||')
    const zoneName = hasSep ? pieceKey.split('|||')[0] : ''
    const pieceName = hasSep ? pieceKey.split('|||')[1] : pieceKey
    const rawWorks = (Array.isArray(v.works) ? v.works : []).filter(
      w => typeof w === 'string' && w.trim() && !['A cotizar', 'Cotizar'].includes(w.trim())
    )

    // Verificar si existe una línea histórica combinada ya valorizada (ej. "Puerta · Chapa y pintura" con precio > 0)
    const legacyLinesForPiece = job.quote.filter(
      q => q && q.source === pieceKey && !q.workType && !existingBySourceKey.has(q.sourceKey)
    )
    const hasSplitLinesForPiece = job.quote.some(
      q => q && (q.pieceKey === pieceKey || q.source === pieceKey) && Boolean(q.workType)
    )

    if (!hasSplitLinesForPiece && legacyLinesForPiece.length > 0) {
      const pricedLegacy = legacyLinesForPiece.filter(q => toSafeNumber(q.price) > 0)
      if (rawWorks.length === 1 && legacyLinesForPiece.length === 1) {
        // Convertir en el lugar la línea de 1 sola intervención conservando su cantidad y precio
        const meta = normalizeWorkIntervention(rawWorks[0])
        const sKey = `${pieceKey}::${meta.workType}`
        const line = legacyLinesForPiece[0]
        line.source = pieceKey
        line.pieceKey = pieceKey
        line.zoneName = zoneName
        line.pieceName = pieceName
        line.workType = meta.workType
        line.workLabel = meta.workLabel
        line.unit = meta.unit
        line.sourceKey = sKey
        line.description = `${pieceName} · ${meta.workLabel}`
        existingBySourceKey.set(sKey, line)
        updated = true
      } else if (pricedLegacy.length > 0 && rawWorks.length > 1) {
        // Trabajo histórico combinado ya cotizado: conservar sin duplicar cargos
        preservedLegacySources.add(pieceKey)
        continue
      }
    }

    // Deduplicar intervenciones por workType manteniendo el orden de selección
    const seenWorkTypes = new Set()
    const pieceLines = []

    for (const rawWork of rawWorks) {
      const meta = normalizeWorkIntervention(rawWork)
      if (seenWorkTypes.has(meta.workType)) continue
      seenWorkTypes.add(meta.workType)

      const sKey = `${pieceKey}::${meta.workType}`
      desiredSourceKeys.add(sKey)

      let line = existingBySourceKey.get(sKey)
      if (line) {
        line.source = pieceKey
        line.pieceKey = pieceKey
        line.zoneName = zoneName
        line.pieceName = pieceName
        line.workType = meta.workType
        line.workLabel = meta.workLabel
        line.unit = meta.unit
        line.description = `${pieceName} · ${meta.workLabel}`
        const savedEntry = {
          qty: toSafeNumber(line.qty),
          price: toSafeNumber(line.price),
          unit: meta.unit,
          workType: meta.workType,
          workLabel: meta.workLabel,
          pieceKey,
          pieceName,
          zoneName,
          description: line.description
        }
        if (hasExplicitCategoryValue(line)) {
          savedEntry.category = String(line.category)
        }
        job.pieceQuotes[sKey] = savedEntry
      } else {
        const saved = job.pieceQuotes[sKey]
        const restoredQty = saved ? toSafeNumber(saved.qty) : 0
        const restoredPrice = saved ? toSafeNumber(saved.price) : 0
        const hasSavedCategory = Boolean(saved && hasExplicitCategoryValue(saved))
        line = {
          id: uidFn(),
          source: pieceKey,
          sourceKey: sKey,
          pieceKey,
          zoneName,
          pieceName,
          workType: meta.workType,
          workLabel: meta.workLabel,
          unit: meta.unit,
          description: `${pieceName} · ${meta.workLabel}`,
          qty: restoredQty,
          price: restoredPrice
        }
        if (hasSavedCategory) {
          line.category = String(saved.category)
        }
        const savedEntry = {
          qty: restoredQty,
          price: restoredPrice,
          unit: meta.unit,
          workType: meta.workType,
          workLabel: meta.workLabel,
          pieceKey,
          pieceName,
          zoneName,
          description: line.description
        }
        if (hasSavedCategory) {
          savedEntry.category = String(saved.category)
        }
        job.pieceQuotes[sKey] = savedEntry
        existingBySourceKey.set(sKey, line)
        added += 1
        updated = true
      }

      pieceLines.push(line)
    }

    if (pieceLines.length > 0) {
      nextInspectionLinesByPiece.set(pieceKey, pieceLines)
    }
  }

  // 3. Reconstruir job.quote en orden:
  //    - Conservar líneas históricas combinadas protegidas
  //    - Colocar las líneas de cada pieza dañada (en su orden de aparición) sin duplicados ni líneas automáticas obsoletas
  //    - Conservar todas las líneas manuales (source === null / undefined)
  const manualOrProtectedLines = []
  const placedPieces = new Set()
  const finalQuote = []

  for (const q of job.quote) {
    if (!q || typeof q !== 'object') continue
    if ((!q.source || q.source === 'manual') && !q.pieceKey) {
      manualOrProtectedLines.push(q)
      continue
    }
    const pKey = q.pieceKey || q.source
    if (preservedLegacySources.has(pKey) && !q.workType) {
      finalQuote.push(q)
      continue
    }
    if (nextInspectionLinesByPiece.has(pKey) && !placedPieces.has(pKey)) {
      placedPieces.add(pKey)
      finalQuote.push(...nextInspectionLinesByPiece.get(pKey))
    } else if (!nextInspectionLinesByPiece.has(pKey)) {
      updated = true
    }
  }

  for (const [pKey, lines] of nextInspectionLinesByPiece.entries()) {
    if (!placedPieces.has(pKey)) {
      placedPieces.add(pKey)
      finalQuote.push(...lines)
    }
  }

  finalQuote.push(...manualOrProtectedLines)

  if (
    finalQuote.length !== job.quote.length ||
    finalQuote.some((item, idx) => item !== job.quote[idx])
  ) {
    updated = true
  }

  job.quote = finalQuote
  return { added, updated }
}

/**
 * Calcula los totales detallados del presupuesto (Modo B):
 * - Subtotal y cantidad total de días de Chapa (`info.category === 'chapa'`)
 * - Subtotal y cantidad total de paños de Pintura (`info.category === 'pintura'`)
 * - Subtotal y grupos por categoría de todos los conceptos no Chapa/Pintura
 * - Subtotales agrupados por pieza
 * - Subtotal general, descuento, neto, impuestos y total final
 * Garantiza `chapaSubtotal + pinturaSubtotal + otherSubtotal === subtotal` sin vacíos ni doble cómputo.
 */
export function computeDetailedBudgetTotals(job = {}) {
  const quoteLines = Array.isArray(job?.quote) ? job.quote : []
  let chapaSubtotal = 0
  let chapaDays = 0
  let chapaCount = 0
  let pinturaSubtotal = 0
  let pinturaPanels = 0
  let pinturaCount = 0
  const pieceSubtotals = {}

  for (const rawLine of quoteLines) {
    if (!rawLine || typeof rawLine !== 'object') continue
    const info = describeQuoteLine(rawLine)
    const lineTotal = info.subtotal

    if (info.category === 'chapa') {
      chapaSubtotal += lineTotal
      chapaDays += info.qty
      chapaCount += 1
    } else if (info.category === 'pintura') {
      pinturaSubtotal += lineTotal
      pinturaPanels += info.qty
      pinturaCount += 1
    }

    if (info.pieceKey) {
      if (!pieceSubtotals[info.pieceKey]) {
        pieceSubtotals[info.pieceKey] = {
          pieceKey: info.pieceKey,
          pieceName: info.pieceName || info.pieceKey,
          zoneName: info.zoneName || '',
          subtotal: 0,
          chapaSubtotal: 0,
          pinturaSubtotal: 0,
          otherSubtotal: 0,
          items: []
        }
      }
      const group = pieceSubtotals[info.pieceKey]
      group.subtotal += lineTotal
      if (info.category === 'chapa') group.chapaSubtotal += lineTotal
      else if (info.category === 'pintura') group.pinturaSubtotal += lineTotal
      else group.otherSubtotal += lineTotal
      group.items.push(info)
    }
  }

  const nonChapaPintura = groupNonChapaPinturaQuoteLines(quoteLines)
  const otherSubtotal = nonChapaPintura.subtotal
  const subtotal = chapaSubtotal + pinturaSubtotal + otherSubtotal

  const roundedChapaDays = Math.round(chapaDays * 100) / 100
  const roundedPinturaPanels = Math.round(pinturaPanels * 100) / 100
  const { categoryTotals, categoryGroups } = buildCategoryTotalsAndGroups({
    chapaSubtotal,
    chapaDays: roundedChapaDays,
    chapaCount,
    pinturaSubtotal,
    pinturaPanels: roundedPinturaPanels,
    pinturaCount,
    nonChapaPintura
  })

  const discountPct = toBounded(job?.discount ?? job?.discountPct, 0, 100)
  const taxPct = toBounded(job?.tax ?? job?.taxPct, 0, 100)
  const discount = (subtotal * discountPct) / 100
  const net = subtotal - discount
  const tax = (net * taxPct) / 100
  const total = net + tax

  return {
    mode: 'detailed',
    subtotal,
    chapaSubtotal,
    chapaDays: roundedChapaDays,
    chapaCount,
    pinturaSubtotal,
    pinturaPanels: roundedPinturaPanels,
    pinturaCount,
    otherSubtotal,
    nonChapaPinturaGroups: nonChapaPintura.groups,
    nonChapaPinturaItems: nonChapaPintura.items,
    categoryTotals,
    categoryGroups,
    pieceSubtotals,
    discount,
    discountAmount: discount,
    discountPct,
    net,
    tax,
    taxAmount: tax,
    taxPct,
    total,
    grandTotal: total
  }
}

/**
 * Calcula los totales en Modo A — Totalizar al final (para compañías de seguros / presentación resumida).
 * - Usa exclusivamente las cantidades y precios manuales de `job.summaryBudget` para Chapa y Pintura.
 * - Suma todos los conceptos no Chapa/Pintura mediante `groupNonChapaPinturaQuoteLines(job.quote)`
 *   (tanto líneas manuales como líneas de inspección no Chapa/Pintura), garantizando `otherSubtotal` idéntico al Modo B.
 * - Conserva intactos `job.pieceQuotes` y las líneas por pieza de `job.quote` sin duplicar cargos.
 */
export function computeSummaryBudgetTotals(job = {}) {
  const sb = normalizeSummaryBudget(job?.summaryBudget)
  const quoteLines = Array.isArray(job?.quote) ? job.quote : []

  const nonChapaPintura = groupNonChapaPinturaQuoteLines(quoteLines)
  const otherSubtotal = nonChapaPintura.subtotal
  const manualItems = nonChapaPintura.items.filter(item => !item.isInspectionPiece)

  const chapaSubtotal = sb.chapaSubtotal
  const pinturaSubtotal = sb.pinturaSubtotal
  const chapaCount = sb.chapaDays > 0 || sb.chapaSubtotal > 0 ? 1 : 0
  const pinturaCount = sb.pinturaPanels > 0 || sb.pinturaSubtotal > 0 ? 1 : 0
  const subtotal = chapaSubtotal + pinturaSubtotal + otherSubtotal

  const { categoryTotals, categoryGroups } = buildCategoryTotalsAndGroups({
    chapaSubtotal,
    chapaDays: sb.chapaDays,
    chapaCount,
    pinturaSubtotal,
    pinturaPanels: sb.pinturaPanels,
    pinturaCount,
    nonChapaPintura
  })

  const discountPct = toBounded(job?.discount ?? job?.discountPct, 0, 100)
  const taxPct = toBounded(job?.tax ?? job?.taxPct, 0, 100)
  const discount = (subtotal * discountPct) / 100
  const net = subtotal - discount
  const tax = (net * taxPct) / 100
  const total = net + tax

  return {
    mode: 'summary',
    subtotal,
    chapaSubtotal,
    chapaDays: sb.chapaDays,
    chapaDayPrice: sb.chapaDayPrice,
    chapaCount,
    pinturaSubtotal,
    pinturaPanels: sb.pinturaPanels,
    pinturaPanelPrice: sb.pinturaPanelPrice,
    pinturaCount,
    otherSubtotal,
    manualItems,
    nonChapaPinturaGroups: nonChapaPintura.groups,
    nonChapaPinturaItems: nonChapaPintura.items,
    categoryTotals,
    categoryGroups,
    pieceSubtotals: {},
    discount,
    discountAmount: discount,
    discountPct,
    net,
    tax,
    taxAmount: tax,
    taxPct,
    total,
    grandTotal: total
  }
}

/**
 * Construye los renglones resumidos para mostrar en PDF / Impresión A4 / WhatsApp cuando el presupuesto está en Modo A.
 * - Incluye Chapa total y Pintura total desde `job.summaryBudget`.
 * - Agrupa todos los conceptos no Chapa/Pintura por categoría (`isCategoryGroup: true`) con su subtotal automático y sus ítems.
 * - Omite placeholders de inspección no tocados (`qty === 0 && subtotal === 0`) mientras conserva los conceptos activos y manuales nombrados.
 * - Nunca inventa distribución por pieza cuando solo se cargaron cantidades generales.
 */
export function buildSummaryPresentationLines(job = {}) {
  const sb = normalizeSummaryBudget(job?.summaryBudget)
  const lines = []

  if (sb.chapaDays > 0 || sb.chapaSubtotal > 0) {
    const qtyFormatted = formatArQuantity(sb.chapaDays)
    const displayUnit = formatUnitForQuantity('días', sb.chapaDays)
    lines.push({
      id: 'summary-chapa',
      isSummaryLine: true,
      isCategoryGroup: false,
      category: 'chapa',
      categoryLabel: getBudgetCategoryLabel('chapa'),
      workType: 'Chapa',
      workLabel: 'Chapa',
      description: 'Trabajo de chapa (Total días)',
      displayDescription: 'Trabajo de chapa (Total días)',
      qty: sb.chapaDays,
      qtyFormatted,
      unit: displayUnit,
      displayUnit,
      qtyWithUnit: formatQuantityWithUnit(sb.chapaDays, 'días'),
      price: sb.chapaDayPrice,
      subtotal: sb.chapaSubtotal
    })
  }

  if (sb.pinturaPanels > 0 || sb.pinturaSubtotal > 0) {
    const qtyFormatted = formatArQuantity(sb.pinturaPanels)
    const displayUnit = formatUnitForQuantity('paños', sb.pinturaPanels)
    lines.push({
      id: 'summary-pintura',
      isSummaryLine: true,
      isCategoryGroup: false,
      category: 'pintura',
      categoryLabel: getBudgetCategoryLabel('pintura'),
      workType: 'Pintura',
      workLabel: 'Pintura',
      description: 'Trabajo de pintura (Total paños)',
      displayDescription: 'Trabajo de pintura (Total paños)',
      qty: sb.pinturaPanels,
      qtyFormatted,
      unit: displayUnit,
      displayUnit,
      qtyWithUnit: formatQuantityWithUnit(sb.pinturaPanels, 'paños'),
      price: sb.pinturaPanelPrice,
      subtotal: sb.pinturaSubtotal
    })
  }

  const quoteLines = Array.isArray(job?.quote) ? job.quote : []
  const nonChapaPintura = groupNonChapaPinturaQuoteLines(quoteLines, { includeZeroUnpriced: false })
  for (const grp of nonChapaPintura.groups) {
    const itemCount = grp.itemCount
    const unitLabel = itemCount === 1 ? 'ítem' : 'ítems'
    const qtyFormatted = formatArQuantity(itemCount)
    lines.push({
      id: `summary-cat-${grp.category}`,
      isCategoryGroup: true,
      isSummaryLine: false,
      category: grp.category,
      categoryLabel: grp.categoryLabel,
      description: grp.categoryLabel,
      displayDescription: grp.categoryLabel,
      itemCount,
      items: grp.items,
      qty: itemCount,
      qtyFormatted,
      unit: unitLabel,
      qtyWithUnit: `${qtyFormatted} ${unitLabel}`,
      price: null,
      subtotal: grp.subtotal
    })
  }

  return lines
}

/**
 * Calcula los totales según el modo elegido en el presupuesto ('detailed' | 'summary') o un modo explícito.
 */
export function computeBudgetTotalsByMode(job = {}, modeOverride = null) {
  const mode = resolveBudgetMode(job, modeOverride)
  if (mode === 'summary') {
    return computeSummaryBudgetTotals(job)
  }
  return computeDetailedBudgetTotals(job)
}

/**
 * Verifica si un trabajo posee datos tanto en Modo A (resumido) como en Modo B (detallado)
 * y comprueba si sus totales coinciden o difieren, evitando mezclar totales distintos silenciosamente.
 */
export function checkBudgetModesConsistency(job = {}) {
  const sb = normalizeSummaryBudget(job?.summaryBudget)
  const quoteLines = Array.isArray(job?.quote) ? job.quote : []

  const hasSummaryChapaOrPintura =
    sb.chapaDays > 0 || sb.pinturaPanels > 0 || sb.chapaSubtotal > 0 || sb.pinturaSubtotal > 0
  const hasDetailedPieces = quoteLines.some(q => {
    if (!q || typeof q !== 'object') return false
    const info = describeQuoteLine(q)
    return info.isChapaOrPintura && (info.qty > 0 || info.price > 0)
  })

  const summaryTotals = computeSummaryBudgetTotals(job)
  const detailedTotals = computeDetailedBudgetTotals(job)

  const otherSubtotalSummary = summaryTotals.otherSubtotal
  const otherSubtotalDetailed = detailedTotals.otherSubtotal
  const commonOtherMatch = Math.abs(otherSubtotalSummary - otherSubtotalDetailed) < 0.01

  const bothPopulated = Boolean(hasSummaryChapaOrPintura && hasDetailedPieces)
  const difference = Math.round(Math.abs(summaryTotals.total - detailedTotals.total) * 100) / 100
  const consistent = !bothPopulated || difference < 0.01

  return {
    hasSummaryData: hasSummaryChapaOrPintura || otherSubtotalSummary > 0,
    hasSummaryChapaOrPintura,
    hasDetailedData: hasDetailedPieces || otherSubtotalDetailed > 0,
    hasDetailedPieces,
    bothPopulated,
    hasBothModesData: bothPopulated,
    consistent,
    summaryTotal: summaryTotals.total,
    detailedTotal: detailedTotals.total,
    otherSubtotalSummary,
    otherSubtotalDetailed,
    commonOtherMatch,
    difference
  }
}
