/* Trusted host bridge; no author code or resources. */

;(function () {
  var id = JSON.parse(document.getElementById('widget-host').textContent).shapeId
  var reported = false
  function report(error) {
    if (reported) return
    reported = true
    try {
      parent.postMessage(
        { type: 'chalk-widget-error', shapeId: id, error: String(error).slice(0, 400) },
        '*'
      )
    } catch (e) {}
  }
  window.onerror = function (msg, src, line) {
    report(String(msg) + ' (line ' + line + ')')
  }
  window.addEventListener('unhandledrejection', function (ev) {
    report(ev && ev.reason)
  })
  document.addEventListener('securitypolicyviolation', function (ev) {
    if (String(ev.effectiveDirective || ev.violatedDirective).indexOf('script-src') === 0) {
      report('The trusted educational runtime was blocked. Rebuild a supported declarative visual.')
    }
  })
  var upgrade = document.getElementById('upgrade')
  if (upgrade)
    upgrade.onclick = function () {
      report('Upgrade saved HTML to a supported declarative visual.')
    }
  var lastIntent = 0
  function intent(kind) {
    var now = Date.now()
    if (now - lastIntent < 120) return
    lastIntent = now
    try {
      parent.postMessage({ type: 'chalk-widget-scroll-intent', shapeId: id, kind: kind }, '*')
    } catch (e) {}
  }
  window.addEventListener(
    'wheel',
    function () {
      intent('wheel')
    },
    { passive: true, capture: true }
  )
  window.addEventListener(
    'touchmove',
    function () {
      intent('touch')
    },
    { passive: true, capture: true }
  )
})()
