import assert from 'node:assert/strict'
import { chromium } from 'playwright'
// Home no longer has a lesson picker: guided pages live in the Smoke notebook, and any notebook can add
// prepared pages from Notebook tools.
const browser = await chromium.launch({headless:true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
const page = await browser.newPage()
await page.route('**/api/session', r => r.fulfill({ json: { authenticated: true, configured: true, requiresCode: false, csrfToken: 'lessons-test', gemini: true, live: true } }))
const errors=[];page.on('pageerror', e=>errors.push(e.message))
async function pages(){
 await page.waitForFunction(()=>{
  let fiber=document.querySelector('.tl-container');if(!fiber)return false
  fiber=fiber[Object.keys(fiber).find(k=>k.startsWith('__reactFiber'))]
  for(;fiber;fiber=fiber.return)for(const ed of [fiber.memoizedProps?.editor,fiber.memoizedProps?.value,fiber.memoizedProps?.value?.editor])if(ed?.getPages){window.testEditor=ed;return true}
  return false
 })
 return page.evaluate(()=>window.testEditor.getPages().map(p=>({name:p.name,lesson:p.meta.guidedLesson?.id})))
}
try{
 await page.goto(process.env.BASE_URL||'http://localhost:5188')
 await page.waitForTimeout(1500)
 assert.equal(await page.getByRole('heading',{name:'Guided lessons'}).count(),0,'Home lesson picker removed')
 assert.equal(await page.locator('.lesson-picker').count(),0)
 // A new blank notebook stays blank.
 await page.getByRole('button',{name:/new note|blank|create/i}).first().click()
 assert.deepEqual((await pages()).map(p=>p.lesson),[undefined])
 // Prepared pages can still be added from Notebook tools.
 await page.getByRole('button',{name:'Notebook menu',exact:true}).click()
 const picker=page.locator('.library-popover .lesson-picker')
 for(const name of ['Pendulum notes',"Dijkstra's algorithm",'Two-cylinder engine'])await picker.getByRole('checkbox',{name,exact:true}).uncheck()
 await picker.getByRole('button',{name:'Add prepared pages to this notebook (2)',exact:true}).click()
 assert.deepEqual((await pages()).map(p=>p.lesson),[undefined,'gears','piston'])
 // The Smoke notebook holds all five guided pages, in order, and survives a reload.
 await page.getByRole('button',{name:'Back to notes library',exact:true}).click()
 await page.reload();await page.waitForTimeout(1500)
 await page.getByRole('button',{name:/smoke notebook/i}).first().click()
 assert.deepEqual((await pages()).map(p=>p.lesson),['pendulum','dijkstra','gears','piston','engine'])
 assert.deepEqual(errors,[])
 console.log('PASS: no Home picker, blank notes stay blank, add prepared pages, Smoke notebook five pages')
}finally{await browser.close()}
