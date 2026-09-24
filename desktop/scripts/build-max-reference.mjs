// Usage: node desktop/scripts/build-max-reference.mjs latest.json timestamp.txt
// Inputs are the public PokeMiners Game Master files; no third-party ranking is copied.
import fs from 'node:fs';import {buildMaxReference} from '../../extension/lib/max_reference.js';
const gm=JSON.parse(fs.readFileSync(process.argv[2])),version=fs.readFileSync(process.argv[3],'utf8');
const identity=JSON.parse(fs.readFileSync(new URL('../../extension/inventory/catalogs/identity.json',import.meta.url)));
const data=buildMaxReference(gm,identity,version);fs.writeFileSync(new URL('../../extension/inventory/catalogs/max-reference.json',import.meta.url),JSON.stringify(data)+'\n');
console.log(data.version,Object.keys(data.mons).length,'forms');
