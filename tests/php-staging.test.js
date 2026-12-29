// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'

describe('PHP staging integration',()=>{
  it('keeps a newer draft when a network response arrives and handles deleted remote jobs',async()=>{
    vi.resetModules()
    vi.stubEnv('VITE_MITALLER_BACKEND','php')
    vi.stubEnv('VITE_MITALLER_PHP_ENDPOINT','/api/index.php')
    vi.stubGlobal('location',{origin:'https://staging.example.invalid'})
    try {
      const offline=await import('../Crash_Solution_Publicacion/src/lib/offline-sync.js')
      expect(offline.OFFLINE_DB_NAME).toBe('mitaller_php_offline_db_v1')
      const userId='user',workshopId='workshop',id='00000000-0000-4000-8000-000000000001'
      const session={backend:'php',user:{id:userId},expires_at:Math.floor(Date.now()/1000)+3600}
      const job={id,rec:{cliente:'Cliente',patente:'AB123CD'},status:'Borrador',cloudRevision:0}
      offline.setOfflineSessionOwner(userId)
      await offline.enqueueJobSyncOperation({userId,workshopId,job})
      let remote=null
      let changed=false
      const api={
        session:async()=>({user:{id:userId},workshops:[{workshop_id:workshopId}]}),
        getJob:async()=>({job:remote}),
        saveJob:async(_w,_id,rev,data)=>{
          if(!changed){
            changed=true
            await offline.enqueueJobSyncOperation({userId,workshopId,job:{...job,rec:{...job.rec,cliente:'Edición nueva'}}})
          }
          remote={id,revision:rev+1,payload:data.payload}
          return {revision:rev+1}
        }
      }
      const args={phpApi:api,session,userId,workshopId,isOnline:true}
      await offline.processSyncQueue(args)
      const pending=await offline.getPendingSyncOperations(userId,workshopId)
      expect(pending).toHaveLength(1)
      expect(pending[0].baseRevision).toBe(1)
      expect(pending[0].payload.rec.cliente).toBe('Edición nueva')
      expect((await offline.processSyncQueue(args)).synced).toBe(1)
      const jobs=await offline.getOfflineJobsForScope(userId,workshopId)
      expect(jobs[0].cloudRevision).toBe(2)
      await offline.enqueueJobSyncOperation({userId,workshopId,job:{...jobs[0],rec:{...job.rec,cliente:'Otra edición'}}})
      remote=null
      expect((await offline.processSyncQueue(args)).conflicts).toBe(1)
      expect((await offline.getUnresolvedConflicts(userId,workshopId))[0].remoteDeleted).toBe(true)
      await offline.resolveSyncConflict({userId,workshopId,jobId:id,strategy:'keep_remote'})
      expect(await offline.getOfflineJobsForScope(userId,workshopId)).toEqual([])
      offline.setOfflineSessionOwner(null)
      await expect(offline.enqueueJobSyncOperation({userId,workshopId,job})).rejects.toThrow('Acceso denegado')
    } finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})
