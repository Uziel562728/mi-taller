// Explicit transport for the existing offline queue. No IndexedDB changes,
// no authentication tokens and no automatic deletion of pending operations.
// Caller must persist each outcome using its existing scope and queue lock.
export async function syncPhpJob({api,op,userId,workshopId,contentHash}) {
  if (!api || !op || !userId || !workshopId || typeof contentHash !== 'function') throw new Error('Contexto de sincronización incompleto.')
  if (op.userId !== userId || op.workshopId !== workshopId) throw new Error('La operación pertenece a otra cuenta o taller.')
  const local=op.payload
  if (!local || typeof local.id !== 'string' || !/^[a-f0-9-]{36}$/.test(local.id)) throw new Error('Identificador de presupuesto inválido.')
  const session=await api.session()
  if (session.user?.id!==userId || !session.workshops?.some(w=>w.workshop_id===workshopId)) throw new Error('La sesión o taller no coincide.')
  const read=async()=> (await api.getJob(workshopId,local.id,userId)).job
  let remote=await read()
  const compare=() => {
    if(!remote) return Number(op.baseRevision||0)===0?null:{status:'conflict',reason:'deleted_remote',remote:null}
    if(contentHash(remote.payload)===op.contentHash) return {status:'synced',revision:Number(remote.revision),remote}
    if(Number(remote.revision)!==Number(op.baseRevision||0)) return {status:'conflict',reason:'revision',remote}
    return null
  }
  const existing=compare()
  if(existing)return existing
  const revision=Number(op.baseRevision||0)
  const resultPayload={...local,cloudRevision:revision+1,cloudHash:op.contentHash,syncStatus:'synced'}
  try {
    const result=await api.saveJob(workshopId,local.id,revision,{
      local_id:remote?.local_id??null,
      job_number:local.number??null, customer_name:local.rec?.cliente??null,
      vehicle_plate:local.rec?.patente??null,status:local.status||'Borrador',payload:resultPayload
    },userId)
    return {status:'synced',revision:result.revision,payload:resultPayload}
  } catch(error) {
    if(error.status!==409)throw error
    // Compare again on concurrent server writes. Never blindly retry a stale revision.
    remote=await read()
    return compare()||{status:'conflict',reason:'concurrent_write',remote}
  }
}
