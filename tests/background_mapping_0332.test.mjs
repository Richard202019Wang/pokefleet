import assert from 'node:assert/strict';import fs from 'node:fs';
import {matchBackgroundImage,resolveBackgroundMappings,remapBackgroundTargets} from '../extension/lib/background_mapping.js';
import {normalizeBackgrounds,currentTargetStatus,historicalTargetWithStock} from '../extension/lib/collection_catalog.js';
const read=n=>JSON.parse(fs.readFileSync(new URL('../extension/inventory/catalogs/'+n,import.meta.url)));
const bundle=read('background-mapping.json'),legacy=read('background-map.json'),source=read('variants-source.json');
const targets=normalizeBackgrounds(source.backgrounds,read('identity.json'),legacy),res=resolveBackgroundMappings(targets.map(t=>t.backgroundKey),bundle,legacy),mapped=remapBackgroundTargets(targets,res);
assert.equal(Object.keys(res.mappings).length,147);assert.equal(Object.keys(res.pending).length,14);
for(const [key,id]of [['gofest2026copenhagen.png',245],['gofest2026tokyo.png',246],['gofest2026chicago.png',247],['2026pokemonworldchampionships.png',332],['citysafarisydney.png',162]])assert.equal(res.mappings[key],id);
for(const species of [382,150])for(const id of [245,246,247]){
 const t=mapped.find(t=>t.speciesId===species&&t.backgroundId===id);assert.ok(t);
 for(const shiny of [true,false]){const p={speciesId:species,locationCardId:id,shiny,form:9999,costume:68};assert.equal(currentTargetStatus(t,[p],true),true);assert.equal(historicalTargetWithStock(t,null,[p]),true);}
 assert.equal(currentTargetStatus(t,[{speciesId:species,locationCardId:1,shiny:true}],true),false);
 assert.equal(currentTargetStatus(t,[{speciesId:species,locationCardId:1}],false),null);
}
const vegas=mapped.find(t=>t.speciesId===382&&t.backgroundId===1);assert.equal(currentTargetStatus(vegas,[245,246,247,60].map(locationCardId=>({speciesId:382,locationCardId,shiny:true})),true),false);assert.equal(historicalTargetWithStock(vegas,null,[]),null);
// No guess for duplicate images, similar-but-different events, or missing source.
const image=bundle.catalog['gofest2026tokyo.png'];assert.equal(matchBackgroundImage(image,{'1':image,'2':image}).status,'ambiguous');
const revoked={...bundle,verified:{},game:{'246':bundle.game['247']}};assert.equal(resolveBackgroundMappings(['gofest2026tokyo.png'],revoked).mappings['gofest2026tokyo.png'],undefined);
const stale=remapBackgroundTargets([{speciesId:382,category:'background',backgroundKey:'gofest2026tokyo.png',backgroundId:null,mapping:'unmapped'}],res);assert.equal(stale[0].backgroundId,246);assert.equal(stale[0].mapping,'exact');
let automatic=0;for(const [key,v] of Object.entries(bundle.verified)){const result=matchBackgroundImage(bundle.catalog[key],bundle.game);if(result.status==='verified'){assert.equal(result.id,v.id,key);automatic++;}}
assert.equal(automatic,143);assert.equal(mapped.find(t=>t.backgroundKey==='mewtwo.png').mapping,'unmapped');
console.log('0.3.32: 147 normalized background keys mapped, 14 unresolved; 146 reviewed pairs, 143 automatically match without wrong IDs; Kyogre/Mewtwo current/history, shiny/non-shiny, cache remap, absence and collision checks passed.');
