document.querySelectorAll('[data-open]').forEach(button=>button.addEventListener('click',()=>pfDesktop.open(button.dataset.open)));
