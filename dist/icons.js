const icons={
  people:'<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 4.7a3.5 3.5 0 0 1 0 6.7M18 14a5 5 0 0 1 4 5v1"/>',
  history:'<path d="M3 4v6h6M3.6 9a9 9 0 1 1 .6 7M12 7v5l3.5 2"/>',
  help:'<circle cx="12" cy="12" r="9.5"/><path d="M9 9a3 3 0 1 1 4.6 2.55C12.4 12.25 12 12.5 12 14M12 17h.01"/>',
  scan:'<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3M8 9v1m8-1v1m-4 0v3h-1m-3 2.3c2.3 2.2 5.7 2.2 8 0"/>',
  expand:'<path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/>',
  shrink:'<path d="M9 4v5H4m16 0h-5V4M9 20v-5H4m16 0h-5v5"/>',
  video:'<rect x="2" y="5.5" width="13.5" height="13" rx="2.5"/><path d="m15.5 10 5.3-3.3c.55-.34 1.2-.1 1.2.6v9.4c0 .7-.65.94-1.2.6L15.5 14z"/>',
  play:'<path d="M6 4.8a1 1 0 0 1 1.5-.87l12 7.2a1 1 0 0 1 0 1.74l-12 7.2A1 1 0 0 1 6 19.2Z" fill="currentColor" stroke-width="1"/>',
  stop:'<rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  shuffle:'<path d="M3 6h2q3 0 5 3M3 18h2c5 0 8-12 12-12h4m-3-3 3 3-3 3m-4 6q1.7 3 4 3h3m-3-3 3 3-3 3"/>',
  edit:'<path d="m4 15 12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1ZM14 5l5 5"/>',
  bubble:'<path d="M21 11c0 5-4 8.5-9 8.5a12 12 0 0 1-3.4-.5L3 21l1.4-5.5A8 8 0 0 1 3 11c0-4.7 4-8.5 9-8.5s9 3.8 9 8.5Z"/><path d="M12 14.2c-7-4-2-8.5 0-5.4 2-3.1 7 1.4 0 5.4Z" stroke-width="1.2" fill="currentColor"/>',
  tilt:'<circle cx="12" cy="12" r="8.5"/><path d="m7 13.5 10-3M4 4 2 2m18 18 2 2"/>',
  smile:'<circle cx="12" cy="12" r="9"/><path d="M9 9.5v.4m6-.4v.4M8 14c2 3.6 6 3.6 8 0"/>',
  eye:'<path d="M1.6 12s3.6-7.2 10.4-7.2S22.4 12 22.4 12 18.8 19.2 12 19.2 1.6 12 1.6 12Z"/><circle cx="12" cy="12" r="3"/>',
  brow:'<path d="M2 10q3-4 8-1m4 0q5-3 8 1M3 14q3-2 7 0m4 0q4-2 7 0M6.5 14v1.8m11-1.8v1.8"/>',
  wave:'<path d="M2 10v4m4-8v12m4-15v18m4-14v10m4-12v14m4-9v4"/>',
  mute:'<path d="m3 3 18 18M9 5a3 3 0 0 1 6 0v4M9 9v3a3 3 0 0 0 4.8 2.4M5 10v2a7 7 0 0 0 11.8 5M19 10v2l-.2 1.6M12 19v3"/>',
  mic:'<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>',
  shield:'<path d="M12 2c-3 2-5.5 3-8 3v6q0 7 8 11 8-4 8-11V5c-2.5 0-5-1-8-3Z"/><path d="m8.8 11.6 2.3 2.3 4.6-4.8"/>',
  flip:'<path d="M4 11V7h4l2-3h4l2 3h4v4m0 5v3H4v-3m4-4a4 4 0 1 0 1-2.7M8 7v4h4"/>',
  pulse:'<path d="M1 12h5l3-8 5 16 3-8h6"/>'
}
export function icon(key){
  return '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+icons[key]+'</svg>'
}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon))
