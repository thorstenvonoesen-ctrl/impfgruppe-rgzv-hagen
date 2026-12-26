import {build} from 'vite'
import {chromium} from '../tmp/slot-tools/node_modules/playwright-core/index.mjs'
import assert from 'node:assert/strict'
import {writeFile,copyFile} from 'node:fs/promises'
const root='tmp/slot-tools'
await copyFile('tests/fixtures/pickup-preview.jsx',root+'/preview.jsx')
await writeFile(root+'/index.html','<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type=module src="./preview.jsx"></script>')
await build({root,base:'./',envDir:false,configFile:false,build:{outDir:'ui'}})
const b=await chromium.launch({channel:'chrome',headless:true})
try {
 for(const width of [390,1100]){
 const page=await b.newPage({viewport:{width,height:900}})
 await page.route('**/*',r=>r.request().url().startsWith('https://fixture.invalid/')?r.fulfill({path:root+'/ui/'+new URL(r.request().url()).pathname.slice(1)}):r.abort())
 await page.goto('https://fixture.invalid/index.html')
 await page.locator('progress').first().waitFor({timeout:5000})
 await page.screenshot({path:'docs/zeitfenster-'+width+'.png',fullPage:true})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.locator('select').selectOption('2')
 await page.locator('summary').click()
 await page.locator('details input[type=number]').fill('2')
 await page.getByText('10:15–10:30 Uhr',{exact:true}).last().waitFor()
 const notify=page.getByRole('checkbox',{name:/Bestehende Teilnehmer/})
 const enabled=page.getByRole('checkbox',{name:/Automatische Zeitfenstervergabe/})
 assert.equal(await notify.isChecked(),false)
 await notify.check()
 assert.equal(await notify.isChecked(),true)
 await enabled.uncheck()
 assert.equal(await page.locator('.pickup-settings input[type=time]').count(),0)
 await enabled.check()
 assert.equal(await notify.isChecked(),false)
 }
}finally{await b.close()}
