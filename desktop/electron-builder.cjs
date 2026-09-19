'use strict';
// No download token is embedded. The source repo stays private; release binaries
// use a separately approved public GitHub repository supplied at build time.
const base=require('./package.json').build;
const repository=process.env.POKEFLEET_UPDATE_REPOSITORY||'Richard202019Wang/pokefleet-releases';
if(repository&&!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository))throw new Error('Invalid POKEFLEET_UPDATE_REPOSITORY');
if(repository.toLowerCase()==='richard202019wang/pokefleet')throw new Error('Use a separate binary release repository, not the private source repository');
const macSigned=process.env.POKEFLEET_MAC_SIGNED==='1';
const mac={...base.mac,artifactName:"${productName}-${version}-${arch}.${ext}"};
if(macSigned){delete mac.identity;mac.notarize=true;mac.forceCodeSigning=true;mac.hardenedRuntime=true;}
module.exports={...base,mac,extraMetadata:{pokefleetUpdates:{repository:repository||null,macSigned}},
 ...(repository?{publish:[{provider:'github',owner:repository.split('/')[0],repo:repository.split('/')[1],releaseType:'draft'}]}:{})};
