import test from 'node:test'
import assert from 'node:assert/strict'
import {syncPhpJob} from '../../Crash_Solution_Publicacion/src/lib/php-offline-transport.js'
const id='11111111-1111-4111-8111-111111111111'
const op={userId:'u',workshopId:'w',baseRevision:1,contentHash:'new',payload:{id,status:'Borrador',number:'1'}}
const session=async()=>({user:{id:'u'},workshops:[{workshop_id:'w'}]})
const context={op,userId:'u',workshopId:'w',contentHash:p=>p.hash}
test('wrong account cannot read or write',async()=>{
  await assert.rejects(syncPhpJob({...context,api:{session:async()=>({user:{id:'other'}}),getJob:()=>assert.fail('read')}}))
})
test('identical remote content is idempotent',async()=>{
  const r=await syncPhpJob({...context,api:{session,getJob:async()=>({job:{revision:2,payload:{hash:'new'}}}),saveJob:()=>assert.fail('write')}})
  assert.equal(r.status,'synced');assert.equal(r.revision,2)
})
test('stale revision stays conflict',async()=>{
  const r=await syncPhpJob({...context,api:{session,getJob:async()=>({job:{revision:2,payload:{hash:'other'}}}),saveJob:()=>assert.fail('write')}})
  assert.equal(r.status,'conflict')
})
test('remote deletion is conflict, not recreation',async()=>{
  const r=await syncPhpJob({...context,api:{session,getJob:async()=>({job:null}),saveJob:()=>assert.fail('write')}})
  assert.equal(r.reason,'deleted_remote')
})
test('concurrent write is re-read without blind overwrite',async()=>{
  let reads=0
  const r=await syncPhpJob({...context,api:{session,getJob:async()=>({job:{revision:++reads,payload:{hash:'other'}}}),saveJob:async(_w,_i,revision,_data,expected)=>{
    assert.equal(revision,1);assert.equal(expected,'u');throw Object.assign(new Error('conflict'),{status:409})
  }}})
  assert.equal(r.status,'conflict');assert.equal(reads,2)
})
