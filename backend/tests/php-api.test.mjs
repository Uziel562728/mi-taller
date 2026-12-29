import test from 'node:test'
import assert from 'node:assert/strict'
import { createPhpApi, capturePhpPasswordLink, capturePhpEmailLink, PhpApiError } from '../../Crash_Solution_Publicacion/src/lib/php-api.js'

const origin = 'https://mitaller.example.invalid'
test('same origin HTTPS only', () => {
  for (const endpoint of ['https://other.example.invalid/api', 'http://mitaller.example.invalid/api', '/api?secret=x']) {
    assert.throws(() => createPhpApi({ endpoint, origin }))
  }
})
test('login uses cookies without storing or returning credentials in URL', async () => {
  const api = createPhpApi({endpoint:'/api/index.php',origin,fetchImpl:async (url, options) => {
    assert.equal(new URL(url).searchParams.get('route'),'auth/login')
    assert.equal(options.credentials,'same-origin')
    assert.equal(options.cache,'no-store')
    assert.equal(options.redirect,'error')
    assert.deepEqual(JSON.parse(options.body),{email:'demo@example.invalid',password:'test-only'})
    assert.equal(url.includes('test-only'),false)
    return {ok:true,status:200,json:async()=>({ok:true,user:{id:'demo'}})}
  }})
  assert.equal((await api.login('demo@example.invalid','test-only')).user.id,'demo')
})
test('invalid responses reject and authorization errors remain explicit', async () => {
  const api = createPhpApi({endpoint:'/api',origin,fetchImpl:async()=>({ok:false,status:403,json:async()=>({error:'Sin permisos'})})})
  await assert.rejects(api.listJobs('other'),e=>e instanceof PhpApiError && e.status===403)
})
test('reset link token removed from address; invalid and duplicate tokens rejected', () => {
  const token='a'.repeat(64)
  const win={location:{hash:'#update-password&reset_token='+token,pathname:'/',search:''},history:{state:null,replaceState:(_s,_t,url)=>assert.equal(url,'/#update-password')}}
  assert.equal(capturePhpPasswordLink(win),token)
  win.location.hash+='&reset_token='+token
  assert.equal(capturePhpPasswordLink(win),null)
})
test('job identity fields cannot be overridden by data', async () => {
  const api=createPhpApi({endpoint:'/api',origin,fetchImpl:async(_url,options)=>{
    const body=JSON.parse(options.body)
    assert.equal(body.workshop_id,'expected');assert.equal(body.id,'job');assert.equal(body.revision,2)
    return {ok:true,json:async()=>({ok:true,revision:3})}
  }})
  assert.equal((await api.saveJob('expected','job',2,{workshop_id:'other',id:'other',revision:0,payload:{},status:'Borrador'})).revision,3)
})
test('email confirmation removes fragments and rejects duplicate tokens',()=>{
  const token='b'.repeat(64)
  const win={location:{hash:'#confirm-email&email_token='+token,pathname:'/',search:''},history:{state:null,replaceState:(_s,_t,url)=>assert.equal(url,'/#confirm-email')}}
  assert.equal(capturePhpEmailLink(win),token)
  win.location.hash+='&email_token='+token
  assert.equal(capturePhpEmailLink(win),null)
})
test('email request is bound to account; confirmation is explicit public POST',async()=>{
  const calls=[]
  const api=createPhpApi({endpoint:'/api',origin,fetchImpl:async(url,options)=>{
    calls.push([new URL(url).searchParams.get('route'),options.method,JSON.parse(options.body)])
    return {ok:true,json:async()=>({ok:true})}
  }})
  api.bindUser('account')
  await api.requestEmailChange('new@example.invalid','test-password')
  await api.confirmEmailChange('b'.repeat(64))
  assert.deepEqual(calls,[
    ['auth/email/request','POST',{new_email:'new@example.invalid',current_password:'test-password',expected_user_id:'account'}],
    ['auth/email/confirm','POST',{token:'b'.repeat(64)}]
  ])
})
