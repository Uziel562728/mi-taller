import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const backend=fileURLToPath(new URL('..',import.meta.url))
test('package only public build and explicitly selected backend files',()=>{
  const root=mkdtempSync(join(tmpdir(),'mitaller-package-test-'))
  try{
    cpSync(backend,join(root,'backend'),{recursive:true})
    const dist=join(root,'dist')
    mkdirSync(join(dist,'assets'),{recursive:true})
    for(const name of ['sw.js','manifest.webmanifest','precache-manifest.json','assets/app.js','_headers']) writeFileSync(join(dist,name),'{}')
    writeFileSync(join(dist,'index.html'),"const PHP_BACKEND='php'==='php'")
    const script=join(root,'backend/package-staging.mjs')
    const output=join(root,'release')
    const result=spawnSync(process.execPath,[script,output],{encoding:'utf8'})
    assert.equal(result.status,0,result.stderr)
    const web=join(output,'01-SUBIR-AL-DOCUMENT-ROOT')
    const privateDir=join(output,'02-FUERA-DE-LA-WEB/mitaller-private')
    assert.ok(existsSync(join(web,'api/index.php')))
    assert.ok(existsSync(join(web,'.htaccess')))
    assert.ok(existsSync(join(privateDir,'src/Auth.php')))
    assert.ok(existsSync(join(privateDir,'config.example.php')))
    assert.ok(!existsSync(join(privateDir,'config.php')))
    assert.ok(!existsSync(join(web,'_headers')))
    assert.ok(!existsSync(join(web,'database')))
    assert.match(readFileSync(join(output,'SHA256SUMS.txt'),'utf8'),/03-IMPORTAR-EN-PHPMYADMIN\/003_email_change.sql/)
    assert.notEqual(spawnSync(process.execPath,[script,output]).status,0)
    writeFileSync(join(dist,'.env'),'not-a-real-secret')
    assert.notEqual(spawnSync(process.execPath,[script,join(root,'reject')]).status,0)
    assert.ok(!existsSync(join(root,'reject')))
  }finally{rmSync(root,{recursive:true,force:true})}
})
