// Maintain keyed row identity across polling, filtering and reordering.
const signatures = new WeakMap();
export function syncOverviewRows(parent, rows) {
  const existing = new Map([...parent.children].map(n => [n.dataset.rowKey,n]));
  let position=0;
  for (const {key,data,draw} of rows) {
    const signature=JSON.stringify(data);
    let el=existing.get(key);
    if(!el || signatures.get(el)!==signature) {
      const old=el;
      el=draw();
      el.dataset.rowKey=key;
      signatures.set(el,signature);
      if(old) {
        const expanded=old.querySelector('details[open]');
        if(expanded&&el.querySelector('details'))el.querySelector('details').open=true;
        old.replaceWith(el);
      }
    }
    if(parent.children[position]!==el)parent.insertBefore(el,parent.children[position]||null);
    position++;existing.delete(key);
  }
  for(const el of existing.values())el.remove();
}
