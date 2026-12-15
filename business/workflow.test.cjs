const assert = require('node:assert/strict')
const vm = require('node:vm')
const source = require('node:fs').readFileSync(__dirname+'/inbox.html','utf8').split('<script>')[1].split('</script>')[0]
const storage = new Map()
function open(){
 const node=()=>({value:'',style:{},children:[],setAttribute(){},append(x){this.children.push(x)},replaceChildren(){this.children=[]}})
 const fields={}
 const getElementById=id=>fields[id] ||= node()
 getElementById('filter').value='All tickets'
 vm.runInNewContext(source,{document:{getElementById,createElement:node},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}})
 return fields
}
let f=open()
assert.equal(f.list.children.length,5)
f.query.value='1459'
f.query.oninput()
assert.equal(f.customer.textContent,'Mira Stores')
f.owner.value='Arun'
f.owner.onchange()
f.reply.value='Draft'
f.reply.oninput()
f.resolve.onclick()
f=open()
f.filter.value='Resolved'
f.filter.onchange()
assert.equal(f.list.children.length,2)
assert.equal(f.owner.value,'Arun')
assert.equal(f.reply.value,'Draft')
f.resolve.onclick()
assert.equal(f.list.children.length,1)
f.filter.value='Due today or overdue'
f.filter.onchange()
assert.equal(f.customer.textContent,'Nila Traders')
console.log('Ticket workflow passed')
