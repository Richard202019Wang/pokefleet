// Local SVG artwork: fixed colors and geometry across macOS, Windows and themes.
// These icons describe automation tasks; inventory Pokemon artwork is unchanged.
const artwork = {
 adventure_effect: '<path d="m16 2 4 9 10 5-10 4-4 10-4-10L2 16l10-5Z" fill="#91bdf3"/><circle cx="16" cy="16" r="4" fill="#ffeb97"/>',
 item_cleanup: '<path fill="#ecac39" d="M10 12V9a6 6 0 0 1 12 0v3"/><rect x="6" y="10" width="20" height="19" rx="5" fill="#f5ba4d"/><path d="M10 11v8h12v-8" fill="#ffda83"/><rect x="10" y="21" width="12" height="5" rx="2" fill="#da9230"/><path d="M15 17h2M8 15v10" stroke="#fff1be"/>',
 raider: '<path d="m5 3 5 2 15 18-4 3L6 8Z" fill="#dce9f5"/><path d="m27 3-5 2L7 23l4 3L26 8Z" fill="#f0f6fc"/><path d="m5 20 7 7m8-7 7 7" stroke="#ba8134" stroke-width="3"/><path d="m8 24-4 4m20-4 4 4" stroke="#de9d3d" stroke-width="4"/>',
 stamp_rally: '<path d="M13 13h6l1 8H12Z" fill="#4785d5"/><circle cx="16" cy="8" r="5" fill="#6ba8ee"/><path d="M8 20h16l3 5H5Z" fill="#3972bf"/><rect x="5" y="25" width="22" height="4" rx="1" fill="#adcdf1"/>',
 max_battler: '<path d="m4 10 6 5 6-11 6 11 6-5-3 16H7Z" fill="#b58aeb"/><path d="M8 26h16v3H8Z" fill="#8c62c8"/><path d="m16 13 3 5-3 4-3-4Z" fill="#f9d5ff"/><circle cx="4" cy="9" r="2" fill="#e7c2ff"/><circle cx="28" cy="9" r="2" fill="#e7c2ff"/>',
 box_cleanup: '<circle cx="16" cy="16" r="12" fill="#f7fafc"/><path d="M4 16a12 12 0 0 1 24 0Z" fill="#f06c65"/><path d="M4 16h24"/><circle cx="16" cy="16" r="4.5" fill="#fff"/><circle cx="16" cy="16" r="1.6" fill="#a6c7ea" stroke="none"/>',
 routing: '<path d="M26 12c0 8-10 17-10 17S6 20 6 12a10 10 0 1 1 20 0Z" fill="#5798e9"/><circle cx="16" cy="12" r="4" fill="#f1f7ff"/>',
 researcher: '<rect x="6" y="5" width="20" height="24" rx="3" fill="#c5e2ec"/><rect x="11" y="3" width="10" height="5" rx="2" fill="#6cafbf"/><path d="M11 13h6M11 18h5M11 23h4"/><circle cx="23" cy="20" r="5" fill="#f7fcff"/><path d="m26 24 3 5" stroke-width="3"/>',
 buddy_manager: '<path d="M16 27S3 19 3 11a7 7 0 0 1 13-3 7 7 0 0 1 13 3c0 8-13 16-13 16Z" fill="#ef929e"/><ellipse cx="16" cy="18" rx="5" ry="4" fill="#fff0db"/><circle cx="11" cy="12" r="2" fill="#fff0db"/><circle cx="20" cy="12" r="2" fill="#fff0db"/>',
 collector: '<circle cx="14" cy="18" r="10" fill="#fff"/><path d="M4 18a10 10 0 0 1 20 0Z" fill="#76bf9d"/><path d="M4 18h20"/><circle cx="14" cy="18" r="3.5" fill="#fff"/><path d="m25 2 2 5 4 2-4 2-2 5-2-5-4-2 4-2Z" fill="#ffd773"/>',
 friend_manager: '<rect x="5" y="13" width="22" height="16" rx="2" fill="#ea8f99"/><rect x="3" y="10" width="26" height="6" rx="2" fill="#ffb5b3"/><path d="M13 10h6v19h-6Z" fill="#ffdf8e"/><path d="M16 10C4 10 7 0 12 4l4 6c12 0 9-10 4-6Z" fill="#ffe6a7"/>',
 incubator: '<path d="M26 20c0 7-4 10-10 10S6 27 6 20 11 2 16 2s10 11 10 18Z" fill="#fff3cc"/><path d="m12 9 5-2 3 5-5 3-4-2Z" fill="#8bc9aa" stroke="none"/><path d="m9 20 5-2 3 5-4 4-5-2Z" fill="#8bc9aa" stroke="none"/><path d="m22 16 3 2-1 5-4-2Z" fill="#8bc9aa" stroke="none"/>',
 nursery: '<path d="M9 17C7 11 13 3 16 3s9 8 7 14" fill="#fff3cc"/><path d="m13 10 3-2 3 3-3 2Z" fill="#72ae93"/><path d="M4 16h24l-3 11H7Z" fill="#9ccac2"/><path d="M8 21h16"/>',
 mega_rotator: '<path d="m16 2 12 13-12 15L4 15Z" fill="#8b9ee9"/><path d="m16 2 2 13 10 0M4 15h14l-2 15" fill="#c8bcf5"/><path d="m16 8 4 7-5 8 1-7h-4Z" fill="#fff1a3"/>',
 shadow_hunter: '<path d="m7 5 9-3 9 3 3 10c0 7-12 15-12 15S4 22 4 15Z" fill="#816991"/><path d="M9 12h14l-3 9h-8Z" fill="#bba1d2"/><path d="m9 13 5 3m9-3-5 3" stroke="#ffe39c" stroke-width="2.5"/>',
};
export function taskIcon(type) {
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 32 32');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
 svg.setAttribute('fill','none');svg.setAttribute('stroke','#293c56');svg.setAttribute('stroke-width','1.4');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
 svg.classList.add('guided-task-icon');svg.dataset.taskIcon=type;svg.innerHTML=artwork[type]??artwork.researcher;return svg;
}
