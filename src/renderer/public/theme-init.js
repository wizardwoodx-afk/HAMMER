;(function () {
  /* Pre-paint theme. Runs before React so the first frame already has the right
     surfaces. Kept in sync with src/renderer/src/app/lib/themes.ts (14 shipped
     themes). Unknown/removed stored ids fall back to 'graphite'. */
  try {
    var light = ['paper', 'dune', 'rose-flare', 'pearl', 'light-river']
    var known = [
      'graphite', 'paper', 'amoled', 'signature', 'lagoon', 'dune',
      'black-satin', 'riptide', 'blue-crossing', 'venom',
      'ultra-silk', 'rose-flare', 'pearl', 'light-river'
    ]
    var el = document.documentElement
    var stored = localStorage.getItem('selfimpulse.theme')
    var theme = stored && known.indexOf(stored) !== -1 ? stored : 'graphite'
    var mode = light.indexOf(theme) === -1 ? 'dark' : 'light'
    el.dataset.theme = theme
    el.dataset.mode = mode
    if (mode === 'dark') el.classList.add('dark')
    else el.classList.remove('dark')
    var contrast = localStorage.getItem('si.contrast')
    if (contrast === 'strong') el.dataset.contrast = 'strong'
    var r = localStorage.getItem('selfimpulse.radiance')
    if (el.setAttribute) el.setAttribute('data-radiance', r === 'standard' ? 'standard' : 'bright')
  } catch {}
})()
