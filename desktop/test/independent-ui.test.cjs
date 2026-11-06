const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
test('independent navigation and real workspace controls',async()=>{
 const root=path.resolve(__dirname,'..'),nav=fs.readFileSync(path.join(root,'src/navigation.js'),'utf8');assert.match(nav,/independent:'独立小号'/);
 const html=fs.readFileSync(path.join(root,'../extension/popup/popup.html'),'utf8');
 const dom=new JSDOM(html,{url:'https://local/?group=g_00000000000000000000000000000094'});
 const old={};for(const k of ['document','location','Event']){old[k]=globalThis[k];globalThis[k]=dom.window[k];}
 try{const code=fs.readFileSync(path.join(root,'src/independent.js'),'utf8');const mod=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));mod.installIndependent();
 assert.equal(document.querySelector('#fleet-tether').checked,false);assert.equal(document.querySelector('[name="fleet-cfg-src"][value=preset]').checked,true);assert.equal(document.querySelector('#fleet-refill-options').hidden,true);assert.equal(document.querySelector('#fleet-independent-settings').hidden,false);assert.equal(document.querySelectorAll('[data-independent-jump]').length,0);
 assert.ok(document.querySelector('#fleet-name-text'));assert.ok(document.querySelector('#fleet-range-from'));assert.ok(document.querySelector('#fleet-preset-rows'));
 }finally{for(const k of Object.keys(old))globalThis[k]=old[k];dom.window.close();}
});
