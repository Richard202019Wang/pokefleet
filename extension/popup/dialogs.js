// Browser prompt() is unsupported by Electron. These dialogs work in both runtimes.
export function askName(title, initial = '') {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'pf-dialog';
    dialog.innerHTML = '<form><h2></h2><label>名称<input name="name" autocomplete="off" maxlength="120" required></label><p class="dialog-error" role="alert"></p><div class="dialog-actions"><button type="button" data-cancel>取消</button><button type="submit" class="primary">保存</button></div></form>';
    dialog.querySelector('h2').textContent = title;
    const input = dialog.querySelector('input'); input.value = initial;
    const finish = value => { dialog.close(); dialog.remove(); previous?.focus(); resolve(value); };
    dialog.querySelector('[data-cancel]').onclick = () => finish(null);
    dialog.oncancel = event => { event.preventDefault(); finish(null); };
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault(); const value = input.value.trim();
      if (!value) { dialog.querySelector('.dialog-error').textContent = '请输入名称'; input.focus(); return; }
      finish(value);
    };
    document.body.append(dialog); dialog.showModal(); input.focus(); input.select();
  });
}

export async function withButtons(ids, operation, onError) {
  const buttons = ids.map(id => document.getElementById(id)).filter(Boolean);
  if (buttons.some(button => button.dataset.saving === 'true')) return;
  const disabled = buttons.map(button => button.disabled);
  buttons.forEach(button => { button.disabled = true; button.dataset.saving = 'true'; });
  try { return await operation(); } catch (error) { onError(error?.message ?? String(error)); }
  finally { buttons.forEach((button, i) => { button.disabled = disabled[i]; delete button.dataset.saving; }); }
}
