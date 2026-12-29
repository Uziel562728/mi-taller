// Isolated adapter for the PHP migration. Not imported into the production
// application until all data services and offline behavior are compatible.
export class PhpApiError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'PhpApiError'
    this.status = status
  }
}

export function createPhpApi({ endpoint, origin = globalThis.location?.origin, fetchImpl = globalThis.fetch } = {}) {
  if (!origin || !endpoint || typeof fetchImpl !== 'function') {
    throw new Error('Falta configurar la API de MiTaller.')
  }
  const base = new URL(endpoint, origin)
  if (base.origin !== origin || base.protocol !== 'https:' || base.username || base.password || base.hash || base.search) {
    throw new Error('La API debe estar en el mismo origen HTTPS de MiTaller.')
  }

  let expectedUserId = null
  const publicRoutes = new Set(['auth/login','auth/register','auth/reset','auth/finish','auth/email/confirm'])
  async function request(route, data) {
    if (expectedUserId && data?.expected_user_id && data.expected_user_id !== expectedUserId) {
      throw new PhpApiError(403, 'La cuenta activa cambió.')
    }
    const url = new URL(base)
    url.searchParams.set('route', route)
    if (route === 'auth/session' && expectedUserId) url.searchParams.set('expected_user_id',expectedUserId)
    let response
    try {
      response = await fetchImpl(url.href, {
        method: data === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: data === undefined ? { Accept: 'application/json' } :
          { Accept: 'application/json', 'Content-Type': 'application/json' },
        ...(data === undefined ? {} : { body: JSON.stringify(expectedUserId && !publicRoutes.has(route) ?
          {...data, expected_user_id: expectedUserId} : data) })
      })
    } catch {
      throw new PhpApiError(0, 'No se pudo conectar con MiTaller. Revisá tu conexión.')
    }
    let payload
    try { payload = await response.json() } catch {
      throw new PhpApiError(response.status, 'El servidor devolvió una respuesta inválida.')
    }
    if (!response.ok || payload?.ok !== true) {
      throw new PhpApiError(response.status, typeof payload?.error === 'string' ? payload.error : 'No se pudo completar la operación.')
    }
    return payload
  }

  return Object.freeze({
    bindUser: id => { expectedUserId = id || null },
    health: () => request('health'),
    session: () => request('auth/session'),
    login: (email, password) => request('auth/login', { email, password }),
    logout: () => request('auth/logout', {}),
    register: ({ email, display_name, phone = null }) => request('auth/register', { email, display_name, phone }),
    resetPassword: email => request('auth/reset', { email }),
    finishPassword: (token, password) => request('auth/finish', { token, password }),
    changePassword: (current_password, password) => request('auth/password', { current_password, password }),
    requestEmailChange: (new_email,current_password) => request('auth/email/request',{new_email,current_password}),
    confirmEmailChange: token => request('auth/email/confirm',{token}),
    updateProfile: ({display_name,phone=null}) => request('profile/update',{display_name,phone}),
    createWorkshop: (name, data = {}) => request('workshop/create',{...data,name}),
    members: workshop_id => request('admin/members',{workshop_id}),
    setMemberRole: (workshop_id,user_id,role) => request('admin/role',{workshop_id,user_id,role}),
    removeMember: (workshop_id,user_id) => request('admin/remove',{workshop_id,user_id}),
    inviteMember: (workshop_id,email,role,profile={}) => request('admin/invite',{...profile,workshop_id,email,role}),
    workshop: workshop_id => request('workshop/read',{workshop_id}),
    updateWorkshop: (workshop_id,data) => request('workshop/update',{...data,workshop_id}),
    logoUrl: workshop_id => {
      const url=new URL(base)
      url.searchParams.set('route','logo/read')
      url.searchParams.set('workshop_id',workshop_id)
      return url.href
    },
    readLogo: async (workshop_id, object_path) => {
      if (!expectedUserId) throw new PhpApiError(401, 'Iniciá sesión.')
      const url = new URL(base)
      url.searchParams.set('route','logo/read')
      url.searchParams.set('workshop_id',workshop_id)
      url.searchParams.set('object_path',object_path)
      url.searchParams.set('expected_user_id',expectedUserId)
      const response = await fetchImpl(url.href,{credentials:'same-origin',cache:'no-store',redirect:'error'})
      if (!response.ok) throw new PhpApiError(response.status,'Logo no disponible.')
      const blob = await response.blob()
      if (!['image/png','image/jpeg','image/webp'].includes(blob.type) || blob.size > 2097152) {
        throw new PhpApiError(400,'Imagen inválida.')
      }
      return blob
    },
    uploadLogo: (workshop_id,base64) => request('logo/upload',{workshop_id,base64}),
    listStock: (workshop_id,{limit=100,offset=0}={}) => request('stock/list',{workshop_id,limit,offset}),
    saveStock: (workshop_id,id,data,compatibilities=[],create=false) => {
      const values={...data}
      for(const key of ['purchase_price','sale_price','minimum_quantity','initial_quantity']){
        if(values[key]!=null) values[key]=String(values[key])
      }
      return request('stock/save',{...values,workshop_id,id,compatibilities,create})
    },
    archiveStock: (workshop_id,id,archive=true) => request('stock/archive',{workshop_id,id,archive}),
    listMovements: (workshop_id,stock_item_id=null,limit=60) => request('stock/movements',{workshop_id,stock_item_id,limit}),
    listJobs: (workshop_id, { limit = 50, offset = 0 } = {}) => request('jobs/list', { workshop_id, limit, offset }),
    getJob: (workshop_id,id,expected_user_id) => request('jobs/get',{workshop_id,id,expected_user_id}),
    saveJob: (workshop_id, id, revision, data,expected_user_id) => request('jobs/save', {
      local_id: data.local_id ?? null, job_number: data.job_number ?? null,
      customer_name: data.customer_name ?? null, vehicle_plate: data.vehicle_plate ?? null,
      status: data.status, payload: data.payload, workshop_id, id, revision,expected_user_id
    }),
    deleteJob: (workshop_id, id, revision) => request('jobs/delete', { workshop_id, id, revision }),
    recordMovement: (workshop_id, stock_item_id, id, quantity_change, reason) =>
      request('stock/movement', { workshop_id, stock_item_id, id, quantity_change: String(quantity_change), reason })
  })
}

// Capture link before routing, remove token immediately, keep only in memory.
// The caller must clear the returned token on exit and must never persist it.
export function capturePhpPasswordLink(win = globalThis.window) {
  const hash = win?.location?.hash || ''
  if (!hash.startsWith('#update-password&')) return null
  const params = new URLSearchParams(hash.slice('#update-password&'.length))
  const tokens = params.getAll('reset_token')
  win.history.replaceState(win.history.state, '', win.location.pathname + win.location.search + '#update-password')
  return tokens.length === 1 && /^[a-f0-9]{64}$/.test(tokens[0]) ? tokens[0] : null
}

export function capturePhpEmailLink(win = globalThis.window) {
  const hash=win?.location?.hash || ''
  if(!hash.startsWith('#confirm-email&')) return null
  const tokens=new URLSearchParams(hash.slice('#confirm-email&'.length)).getAll('email_token')
  win.history.replaceState(win.history.state,'',win.location.pathname+win.location.search+'#confirm-email')
  return tokens.length===1 && /^[a-f0-9]{64}$/.test(tokens[0]) ? tokens[0] : null
}
