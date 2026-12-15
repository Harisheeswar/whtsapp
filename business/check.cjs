const puppeteer=require('puppeteer')
const assert=require('node:assert/strict')
const {pathToFileURL}=require('node:url')
;(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']})
 try{
 const p=await browser.newPage()
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())})
 await p.goto(pathToFileURL(__dirname+'/inbox.html').href)
 await p.type('#query','1459')
 await p.select('#owner','Arun')
 await p.type('#reply','Example reply')
 await p.click('#resolve')
 await p.reload()
 await p.type('#query','1459')
 for(const [id,value] of Object.entries({status:'Resolved',owner:'Arun',reply:'Example reply'}))
 assert.equal(await p.$eval('#'+id,e=>e.value),value)
 await p.click('#resolve')
 await p.select('#filter','Resolved')
 assert.equal(await p.$eval('#list',e=>e.textContent),'No matching tickets.')
 await p.select('#filter','All tickets')
 for(const width of [375,1024,1440]){
 await p.setViewport({width,height:800})
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 }
 assert.deepEqual(errors,[])
 console.log('Offline inbox checks passed')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
