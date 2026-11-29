import assert from 'node:assert/strict'
import { chromium } from 'playwright'
const browser = await chromium.launch({headless:true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
const page = await browser.newPage()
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
 for(const name of ["Dijkstra's algorithm",'Gear train','Piston assembly'])await page.getByRole('checkbox',{name,exact:true}).uncheck()
 await page.getByRole('button',{name:'Create notebook with selected pages (2)',exact:true}).click()
 assert.deepEqual((await pages()).map(p=>p.lesson),['pendulum','engine'])
 await page.getByRole('button',{name:'Add page',exact:true}).click()
 assert.equal((await pages()).length,3)
 await page.getByRole('button',{name:'Notebook tools and demos',exact:true}).click()
 const picker=page.locator('.library-popover .lesson-picker')
 for(const name of ['Pendulum notes',"Dijkstra's algorithm",'Two-cylinder engine'])await picker.getByRole('checkbox',{name,exact:true}).uncheck()
 await picker.getByRole('button',{name:'Add prepared pages to this notebook (2)',exact:true}).click()
 assert.deepEqual((await pages()).map(p=>p.lesson),['pendulum','engine',undefined,'gears','piston'])
 await page.getByRole('button',{name:'Back to notes library',exact:true}).click()
 await page.getByRole('button',{name:'Open Guided lessons notebook',exact:true}).click()
 assert.equal((await pages()).length,5)
 await page.getByRole('button',{name:'Back to notes library',exact:true}).click()
 await page.reload()
 await page.getByRole('button',{name:'Open Five guided lessons',exact:true}).click()
 assert.deepEqual((await pages()).map(p=>p.lesson),['pendulum','dijkstra','gears','piston','engine'])
 assert.deepEqual(errors,[])
 console.log('PASS: selected pages, blank page, add lessons, persistence, dedicated five-page notebook')
}finally{await browser.close()}
