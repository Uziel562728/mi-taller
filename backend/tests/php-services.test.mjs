import test from 'node:test'
import assert from 'node:assert/strict'
import { createPhpServices } from '../../Crash_Solution_Publicacion/src/lib/php-services.js'
import { createPhpApi } from '../../Crash_Solution_Publicacion/src/lib/php-api.js'

const origin='https://mitaller.example.invalid'
const expires_at=Math.floor(Date.now()/1000)+3600
const session=(id='u1')=>({ok:true,user:{id},expires_at,profile:{display_name:'Test'},workshops:[]})
function fixture(handler) {
  const calls=[]
  const api=createPhpApi({origin,endpoint:'/api',fetchImpl:async(url,options)=>{
    const route=new URL(url).searchParams.get('route')
    const data=options.body?JSON.parse(options.body):undefined
    calls.push({route,data})
    const result=await handler(route,data)
    return {ok:true,status:200,json:async()=>result}
  }})
  return {api,calls,services:createPhpServices(api,{uuid:()=> 'new-id'})}
}
test('authenticated services bind identity and never return a browser access token',async()=>{
  const {services,calls}=fixture((route,data)=>{
    if(route==='auth/session')return session()
    if(route==='profile/update')return {ok:true,profile:data}
    if(route==='auth/logout')return {ok:true}
    throw Error(route)
  })
  await assert.rejects(services.profile(),/Iniciá/)
  const auth=await services.bootstrap()
  assert.deepEqual(auth,{backend:'php',user:{id:'u1'},expires_at})
  await services.updateProfile({display_name:'New',phone:null})
  assert.equal(calls.at(-1).data.expected_user_id,'u1')
  await services.logout()
  assert.equal(calls.at(-1).data.expected_user_id,'u1')
  await assert.rejects(services.workshops(),/Iniciá/)
})
test('session is rejected when another tab changes the active account',async()=>{
  let id='u1'
  const {services,api}=fixture(()=>session(id))
  await services.bootstrap()
  id='u2'
  await assert.rejects(services.profile(),e=>e.status===403)
  await assert.rejects(api.getJob('w','j','u2'),e=>e.status===403)
})
test('reads all inventory pages and normalizes quantities',async()=>{
  const {services,calls}=fixture((route,data)=>{
    if(route==='auth/session')return session()
    assert.equal(data.expected_user_id,'u1')
    return {ok:true,items:Array.from({length:data.offset===0?100:1},(_,i)=>({id:String(data.offset+i),quantity:'1.250',sale_price:'15.50'}))}
  })
  await services.bootstrap()
  const items=await services.stock('w')
  assert.equal(items.length,101)
  assert.equal(items[0].quantity,1.25)
  assert.equal(items[100].sale_price,15.5)
  assert.equal(calls.at(-1).data.offset,100)
})
test('duplicate pages fail instead of silently losing or duplicating records',async()=>{
  const {services}=fixture(route=>route==='auth/session'?session():{ok:true,jobs:Array.from({length:100},(_,i)=>({id:String(i)}))})
  await services.bootstrap()
  await assert.rejects(services.jobs('w'),/lista cambió/)
})
test('workshop and stock changes retain all provided fields',async()=>{
  const {services,calls}=fixture((route,data)=>{
    if(route==='auth/session')return session()
    if(route==='workshop/create')return {ok:true,workshop:data}
    if(route==='stock/save')return {ok:true,item:data}
    throw Error(route)
  })
  await services.bootstrap()
  await services.createWorkshop('Taller',{legal_name:'Razón social',phone:'123456'})
  assert.equal(calls.at(-1).data.legal_name,'Razón social')
  const item=await services.saveStock('w',null,{name:'Pintura',initial_quantity:3,minimum_quantity:2},[],true)
  assert.equal(item.id,'new-id')
  assert.equal(calls.at(-1).data.initial_quantity,'3')
  assert.equal(calls.at(-1).data.create,true)
})
