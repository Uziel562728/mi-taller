// Service layer for the staged PHP backend. UI wiring is deliberately separate.
// No Supabase client, browser storage or credentials are required here.
import { PhpApiError } from './php-api.js'

export function createPhpServices(api, { uuid = () => globalThis.crypto.randomUUID() } = {}) {
  if (!api) throw new Error('Falta configurar MiTaller.')
  let owner = null

  function requireOwner() {
    if (!owner) throw new PhpApiError(401, 'Iniciá sesión.')
    return owner
  }
  async function scoped(fn) {
    const expected = requireOwner()
    const result = await fn(expected)
    if (owner !== expected) throw new PhpApiError(403, 'La cuenta activa cambió.')
    return result
  }
  async function snapshot(expected = owner) {
    const result = await api.session()
    if (!result.user?.id || (expected && result.user.id !== expected)) {
      throw new PhpApiError(403, 'La cuenta activa cambió.')
    }
    return result
  }
  async function establish(expected = null) {
    const data = await snapshot(expected)
    const expires = Number(data.expires_at)
    if (!Number.isFinite(expires) || expires * 1000 <= Date.now()) {
      throw new PhpApiError(401, 'Tu sesión expiró.')
    }
    owner = data.user.id
    api.bindUser(owner)
    return { backend: 'php', user: data.user, expires_at: expires }
  }
  async function allPages(fetchPage, key, expected) {
    const result = []
    const seen = new Set()
    const limit = 100
    for (let offset = 0; offset <= 100000; offset += limit) {
      if (owner!==expected) throw new PhpApiError(403,'La cuenta activa cambió.')
      const page = (await fetchPage({limit, offset}))[key]
      if (!Array.isArray(page) || page.length > limit) throw new Error('Respuesta paginada inválida.')
      for (const item of page) {
        if (!item?.id || seen.has(item.id)) throw new Error('La lista cambió durante la lectura. Volvé a cargarla.')
        seen.add(item.id)
        result.push(item)
      }
      if (page.length < limit) return result
    }
    throw new Error('La lista supera el máximo permitido.')
  }
  const normalizeStock = item => ({
    ...item,
    quantity: Number(item.quantity ?? 0),
    purchase_price: Number(item.purchase_price ?? 0),
    sale_price: Number(item.sale_price ?? 0),
    minimum_quantity: Number(item.minimum_quantity ?? 0),
    compatibilities: item.compatibilities || []
  })
  return Object.freeze({
    forget: () => {owner=null;api.bindUser(null)},
    verify: () => scoped(expected=>snapshot(expected)),
    bootstrap: () => establish(),
    async login(email, password) {
      owner = null
      api.bindUser(null)
      const data = await api.login(email, password)
      return establish(data.user.id)
    },
    async logout() {
      owner = null
      try { await api.logout() } finally { api.bindUser(null) }
    },
    register: data => api.register(data),
    resetPassword: email => api.resetPassword(email),
    async finishPassword(token, password) {
      await api.finishPassword(token, password)
      owner = null
      api.bindUser(null)
    },
    async changePassword(current, password) {
      await scoped(() => api.changePassword(current, password))
      owner = null
      api.bindUser(null)
    },
    requestEmailChange: (email,current,expected) => scoped(id => {
      if(expected!==id) throw new PhpApiError(403,'La cuenta activa cambió.')
      return api.requestEmailChange(email,current)
    }),
    confirmEmailChange: token => api.confirmEmailChange(token),
    profile: () => scoped(async expected => (await snapshot(expected)).profile),
    workshops: () => scoped(async expected => (await snapshot(expected)).workshops),
    updateProfile: data => scoped(async () => (await api.updateProfile(data)).profile),
    createWorkshop: (name, data) => scoped(async () => (await api.createWorkshop(name, data)).workshop),
    workshop: id => scoped(async () => (await api.workshop(id)).workshop),
    updateWorkshop: (id, data) => scoped(async () => (await api.updateWorkshop(id, data)).workshop),
    uploadLogo: (id, base64) => scoped(async () => (await api.uploadLogo(id, base64)).logo_path),
    logo: (workshopId, path) => scoped(() => api.readLogo(workshopId, path)),
    members: id => scoped(async () => (await api.members(id)).members.map(m => ({...m, workshop_id:id}))),
    setRole: (id, user, role) => scoped(() => api.setMemberRole(id, user, role)),
    removeMember: (id, user) => scoped(() => api.removeMember(id, user)),
    invite: (id, email, role, profile) => scoped(() => api.inviteMember(id, email, role, profile)),
    stock: id => scoped(async expected => (await allPages(p => api.listStock(id,p),'items',expected)).map(normalizeStock)),
    saveStock: (workshop, id, data, compatibilities, create = false) =>
      scoped(async () => normalizeStock((await api.saveStock(workshop,id || uuid(),data,compatibilities,create)).item)),
    archiveStock: (workshop, id, archive) => scoped(() => api.archiveStock(workshop,id,archive)),
    movements: (workshop, id, limit) => scoped(async () => (await api.listMovements(workshop,id,limit)).movements),
    movement: (workshop,item,operationId,quantity,reason) =>
      scoped(() => api.recordMovement(workshop,item,operationId,quantity,reason)),
    jobs: workshop => scoped(expected => allPages(p => api.listJobs(workshop,p),'jobs',expected))
  })
}
