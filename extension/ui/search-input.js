// Keep a Chinese IME candidate session attached to the original search control.
const documents = new WeakMap();
function isSearch(input) {
  return input?.tagName === 'INPUT' && (input.type === 'search' ||
    (input.type === 'text' && /search|query|lookup|搜索|查找|查账号/i.test([input.id,input.name,input.placeholder].join(' '))));
}
export function installSearchInputs(doc) {
  if (documents.has(doc)) return;
  const state = {input:null, original:'', ending:false, committed:false, pending:new Map(), timer:null};
  documents.set(doc, state);
  function finish() {
    clearTimeout(state.timer);
    const {input, original, committed} = state;
    const jobs = [...state.pending.values()];
    state.input = null;
    state.ending = false;
    state.pending.clear();
    if (input?.isConnected && !committed && input.value !== original)
      input.dispatchEvent(new doc.defaultView.Event('input', {bubbles:true}));
    for (const update of jobs) update();
  }
  doc.addEventListener('compositionstart', e => {
    if (!isSearch(e.target)) return;
    if (state.input) finish();
    state.input = e.target;
    state.original = e.target.value;
    state.committed = false;
  }, true);
  doc.addEventListener('input', e => {
    if (!isSearch(e.target)) return;
    if (state.input === e.target && state.ending && !e.isComposing) state.committed = true;
    else if (state.input === e.target || e.isComposing) e.stopImmediatePropagation();
  }, true);
  doc.addEventListener('keydown', e => {
    if (isSearch(e.target) && (e.isComposing || e.keyCode === 229 ||
        (state.input === e.target && !state.ending))) e.stopImmediatePropagation();
  }, true);
  function end(e) {
    if (e.target !== state.input || state.ending) return;
    state.ending = true;
    state.timer = setTimeout(finish, 0);
  }
  doc.addEventListener('compositionend', end, true);
  doc.addEventListener('focusout', end, true);
}
export function committedSearchValue(input) {
  const state = documents.get(input.ownerDocument);
  return state?.input === input && !state.ending ? state.original : input.value;
}
export function deferSearchRedraw(host, update) {
  const state = documents.get(host.ownerDocument);
  if (!state?.input || !host.contains(state.input)) return false;
  state.pending.set(host, update);
  return true;
}
if (typeof document !== 'undefined') installSearchInputs(document);
