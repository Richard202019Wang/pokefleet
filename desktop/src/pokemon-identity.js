// Decorative account identities are stable across filters and virtualized rows.
// These are UI avatars, never a claim about an account's owned Pokémon.
const roster = [25,1,4,7,133,143,39,54,131,94,196,197,147,150,151,52,448,470,471];
export function avatarSpecies(key) {
  let hash = 0;
  for (const c of String(key ?? '')) hash = (Math.imul(hash,31) + c.charCodeAt(0)) >>> 0;
  return roster[hash % roster.length];
}
export const artPath = species => new URL(`./assets/pokemon/${species}.png`, import.meta.url).href;
export function avatar(key, className='identity-art') {
  const img = document.createElement('img');
  img.className=className; img.src=artPath(avatarSpecies(key)); img.alt='';
  img.title='账号装饰头像'; img.width=64; img.height=64; img.decoding='async';
  return img;
}
export function mascot(species, className='page-mascot') {
  const img=document.createElement('img'); img.className=className;
  img.src=artPath(species); img.alt=''; img.width=96; img.height=96;
  return img;
}
globalThis.pfDesktopArtwork={avatar,src:key=>artPath(avatarSpecies(key)),mascot};
