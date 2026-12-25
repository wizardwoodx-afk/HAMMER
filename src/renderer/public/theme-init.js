;(function () {
  /* Pre-paint theme. Runs before React so the first frame already has the right
     surfaces. Keep the known-theme table in sync with the renderer registries
     (app/lib/themes.ts is the shipped one; selfimpulse/lib/themes.ts is the
     legacy shell): an id missing here paints as a removed theme. */
  try {
    var light = ['paper', 'porcelain', 'glacier', 'mimosa', 'dragonfruit', 'slate-mist']
    var known = [
      'graphite', 'paper', 'obsidian', 'amoled', 'sepia', 'ember', 'evergreen', 'noir-rose', 'porcelain',
      'oxblood', 'kyoto', 'glacier', 'gilt', 'abyssal', 'mimosa', 'midnight-orchard', 'dragonfruit',
      'aqua-splash', 'french-press', 'copperstone', 'meadowland', 'chocolate-plum',
      'true-black', 'midnight-ocean', 'charcoal-fog', 'deep-teal-sage', 'espresso-parchment', 'slate-mist',
      'default-dark'
    ]
    var el = document.documentElement
    var stored = localStorage.getItem('selfimpulse.theme')
    /* A stored id the registry no longer knows is a removed theme: fall back to
       true black rather than painting tokens that do not exist. No stored id at
       all is a first run: the shipped default. */
    var theme = stored ? (known.indexOf(stored) === -1 ? 'true-black' : stored) : 'graphite'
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
