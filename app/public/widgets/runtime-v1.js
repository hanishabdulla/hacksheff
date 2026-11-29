/* Trusted CHALK educational runtime. Model output is validated data only. */
;(function runEducationalWidget(d) {
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is unavailable. Try reopening this visual.')
  const controls = document.createElement('div'),
    hud = document.createElement('output')
  canvas.setAttribute('aria-label', d.title)
  canvas.style.cssText = 'width:100%;height:calc(100% - 116px);display:block;touch-action:none'
  controls.style.cssText =
    'display:flex;flex-wrap:wrap;gap:4px 12px;padding:4px 10px;background:#f4f5f7;border-top:1px solid #d6dae0;min-height:64px'
  hud.style.cssText =
    'display:block;padding:6px 12px;height:28px;font-size:12px;color:#465675;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'
  document.body.append(canvas, hud, controls)
  if (d.kind === 'illustration') {
    canvas.style.height = 'calc(100% - 40px)'
    controls.style.display = 'none'
  }
  let t = 0,
    paused = false,
    x = d.kind === 'graph' ? (d.x ?? (d.domain[0] + d.domain[1]) / 2) : 0,
    W = 600,
    H = 300,
    last = 0,
    pointer = null,
    index = 0,
    pass = 0
  const numbers = d.kind === 'sorting' ? [...d.values] : []
  const rcWindow = d.kind === 'rc-circuit' ? 5 * d.resistance * d.capacitance : 1
  const persisted = () => {
    // Only the trusted runtime sends state; the host revalidates before saving it.
    parent.postMessage({ type: 'chalk-widget-state', descriptor: d }, '*')
  }
  function slider(label, min, max, step, value, update) {
    const l = document.createElement('label'),
      input = document.createElement('input'),
      out = document.createElement('output')
    l.style.cssText = 'font-size:11px;display:flex;align-items:center;gap:5px'
    l.append(document.createTextNode(label))
    input.type = 'range'
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(value)
    input.setAttribute('aria-label', label)
    input.style.cssText = 'width:90px;min-height:34px;accent-color:#465675'
    out.textContent = value.toFixed(2)
    input.oninput = () => {
      const value = Number(input.value)
      update(value)
      out.textContent = value.toFixed(2)
      persisted()
    }
    l.append(input, out)
    controls.append(l)
  }
  function button(label, action) {
    const b = document.createElement('button')
    b.textContent = label
    b.style.cssText =
      'min-height:34px;border:1px solid #d6dae0;border-radius:7px;background:#fffefa;color:#30343b;padding:0 10px'
    b.onclick = action
    controls.append(b)
    return b
  }
  const poly = (c, v) => c.reduceRight((y, a) => y * v + a, 0)
  const derivative = (v) =>
    d.kind === 'graph'
      ? poly(
          d.coefficients.slice(1).map((c, i) => c * (i + 1)),
          v
        )
      : 0
  const distribution = (n, p, k) => {
    if (p === 0) return k === 0 ? 1 : 0
    if (p === 1) return k === n ? 1 : 0
    let c = 1
    for (let i = 1; i <= k; i++) c *= (n - i + 1) / i
    return c * p ** k * (1 - p) ** (n - k)
  }
  if (d.kind === 'graph')
    slider('Tangent x', d.domain[0], d.domain[1], (d.domain[1] - d.domain[0]) / 200, x, (v) => {
      x = v
      d.x = v
    })
  if (d.kind === 'wave') {
    slider('Amplitude (m)', 0, 10, 0.05, d.amplitude, (v) => {
      d.amplitude = v
    })
    slider('Frequency (Hz)', 0.05, 10, 0.05, d.frequency, (v) => {
      d.frequency = v
    })
    slider('Wavelength (m)', 0.1, 20, 0.1, d.wavelength, (v) => {
      d.wavelength = v
    })
  }
  if (d.kind === 'probability') {
    slider('Probability', 0, 1, 0.01, d.probability, (v) => {
      d.probability = v
    })
    slider('Trials', 1, 30, 1, d.trials, (v) => {
      d.trials = v
    })
  }
  if (d.kind === 'geometry') {
    slider('Rotation (°)', -180, 180, 1, d.angle, (v) => {
      d.angle = v
    })
    slider('Scale', 0.1, 3, 0.05, d.scale, (v) => {
      d.scale = v
    })
  }
  if (d.kind === 'rc-circuit') {
    slider(
      'Resistance (Ω)',
      Math.max(1, d.resistance / 10),
      Math.min(1e7, d.resistance * 10),
      Math.max(0.1, d.resistance / 100),
      d.resistance,
      (v) => {
        d.resistance = v
      }
    )
    slider('Voltage (V)', 0.1, 100, 0.1, d.voltage, (v) => {
      d.voltage = v
    })
  }
  if (d.kind === 'gear-ratio') {
    slider('Driver teeth', 6, 80, 1, d.driverTeeth, (v) => {
      d.driverTeeth = v
    })
    slider('Driven teeth', 6, 80, 1, d.drivenTeeth, (v) => {
      d.drivenTeeth = v
    })
    slider('Driver RPM', -120, 120, 1, d.rpm, (v) => {
      d.rpm = v
    })
  }
  if (d.kind === 'sorting')
    button('Step', () => {
      if (pass >= numbers.length - 1) return
      if (numbers[index] > numbers[index + 1])
        [numbers[index], numbers[index + 1]] = [numbers[index + 1], numbers[index]]
      index++
      if (index >= numbers.length - pass - 1) {
        index = 0
        pass++
      }
    })
  if (['wave', 'gear-ratio', 'rc-circuit'].includes(d.kind)) {
    const play = button('Pause', () => {
      paused = !paused
      play.textContent = paused ? 'Play' : 'Pause'
    })
  }
  if (['wave', 'gear-ratio', 'rc-circuit', 'sorting'].includes(d.kind)) {
    button('Reset', () => {
      t = 0
      index = 0
      pass = 0
      if (d.kind === 'sorting') numbers.splice(0, numbers.length, ...d.values)
    })
  }
  const line = (a, b, c, e, color = '#8799b5', width = 1) => {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(a, b)
    ctx.lineTo(c, e)
    ctx.stroke()
  }
  function draw(now) {
    if (!paused) t += Math.min(0.033, Math.max(0, (now - (last || now)) / 1000))
    last = now
    const rect = canvas.getBoundingClientRect(),
      ratio = Math.min(2, window.devicePixelRatio || 1)
    W = Math.max(100, rect.width)
    H = Math.max(80, rect.height)
    if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) {
      canvas.width = Math.round(W * ratio)
      canvas.height = Math.round(H * ratio)
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.fillStyle = '#fffefa'
    ctx.fillRect(0, 0, W, H)
    ctx.font = '12px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif'
    for (let v = 30; v < W; v += 30) line(v, 0, v, H, '#eceef2')
    for (let v = 25; v < H; v += 30) line(0, v, W, v, '#eceef2')
    const plot = (fn, lo, hi, ylo, yhi, color = '#465675') => {
      ctx.strokeStyle = color
      ctx.lineWidth = 2.2
      ctx.beginPath()
      for (let i = 0; i <= 300; i++) {
        const v = lo + ((hi - lo) * i) / 300,
          px = 24 + ((W - 48) * i) / 300,
          py = H - 20 - ((H - 40) * (fn(v) - ylo)) / (yhi - ylo)
        if (i) ctx.lineTo(px, py)
        else ctx.moveTo(px, py)
      }
      ctx.stroke()
    }
    if (d.kind === 'graph') {
      const [lo, hi] = d.domain,
        sample = Array.from({ length: 101 }, (_, i) =>
          poly(d.coefficients, lo + ((hi - lo) * i) / 100)
        )
      let ylo = Math.min(0, ...sample),
        yhi = Math.max(0, ...sample)
      if (yhi - ylo < 0.1) {
        yhi++
        ylo--
      }
      const pad = (yhi - ylo) * 0.1
      ylo -= pad
      yhi += pad
      plot((v) => poly(d.coefficients, v), lo, hi, ylo, yhi)
      if (d.tangent)
        plot((v) => poly(d.coefficients, x) + derivative(x) * (v - x), lo, hi, ylo, yhi, '#b5483b')
      const px = 24 + ((x - lo) / (hi - lo)) * (W - 48),
        py = H - 20 - ((H - 40) * (poly(d.coefficients, x) - ylo)) / (yhi - ylo)
      ctx.fillStyle = '#30343b'
      ctx.beginPath()
      ctx.arc(px, py, 5, 0, Math.PI * 2)
      ctx.fill()
      hud.textContent = `x = ${x.toFixed(2)} · f(x) = ${poly(d.coefficients, x).toFixed(3)}${d.tangent ? ' · slope = ' + derivative(x).toFixed(3) : ''}`
    } else if (d.kind === 'wave') {
      plot(
        (v) =>
          d.amplitude *
          Math.sin((2 * Math.PI * v) / d.wavelength - 2 * Math.PI * d.frequency * t + d.phase),
        0,
        10,
        -11,
        11
      )
      hud.textContent = `y = A sin(kx − ωt + φ) · speed = ${(d.frequency * d.wavelength).toFixed(2)} m/s · t = ${t.toFixed(1)} s`
    } else if (d.kind === 'probability') {
      const probs = Array.from({ length: d.trials + 1 }, (_, k) =>
          distribution(d.trials, d.probability, k)
        ),
        max = Math.max(...probs, 0.01),
        bw = (W - 50) / probs.length
      ctx.fillStyle = '#465675'
      probs.forEach((p, k) =>
        ctx.fillRect(
          25 + k * bw,
          H - 25 - (p / max) * (H - 55),
          Math.max(1, bw - 3),
          (p / max) * (H - 55)
        )
      )
      hud.textContent = `Exact binomial probabilities · mean = ${(d.trials * d.probability).toFixed(2)} · variance = ${(d.trials * d.probability * (1 - d.probability)).toFixed(2)}`
    } else if (d.kind === 'geometry') {
      const angle = (d.angle * Math.PI) / 180,
        scale = Math.min(W, H) / 34
      const polygon = (transformed) => {
        ctx.beginPath()
        d.points.forEach(([x, y], i) => {
          const px = transformed ? d.scale * (x * Math.cos(angle) - y * Math.sin(angle)) : x,
            py = transformed ? d.scale * (x * Math.sin(angle) + y * Math.cos(angle)) : y
          if (i) ctx.lineTo(W / 2 + px * scale, H / 2 - py * scale)
          else ctx.moveTo(W / 2 + px * scale, H / 2 - py * scale)
        })
        ctx.closePath()
        ctx.stroke()
      }
      ctx.strokeStyle = '#b8c0cd'
      polygon(false)
      ctx.lineWidth = 2.5
      ctx.strokeStyle = '#465675'
      polygon(true)
      hud.textContent = `Rotation = ${d.angle}° · lengths ×${d.scale.toFixed(2)} · areas ×${(d.scale ** 2).toFixed(2)}`
    } else if (d.kind === 'sorting') {
      const bw = (W - 40) / numbers.length
      numbers.forEach((v, i) => {
        ctx.fillStyle = i === index || i === index + 1 ? '#8799b5' : '#465675'
        ctx.fillRect(20 + i * bw, H - 25 - (v / 100) * (H - 50), bw - 4, (v / 100) * (H - 50))
        ctx.fillText(String(v), 20 + i * bw, H - 8)
      })
      hud.textContent = `Bubble sort · pass ${Math.min(pass + 1, numbers.length)} · ${pass >= numbers.length - 1 ? 'Sorted' : 'Step compares adjacent values'}`
    } else if (d.kind === 'rc-circuit') {
      const tau = d.resistance * d.capacitance
      plot((v) => d.voltage * (1 - Math.exp(-v / tau)), 0, rcWindow, 0, d.voltage * 1.1)
      const shownTime = Math.min(t, rcWindow),
        voltage = d.voltage * (1 - Math.exp(-shownTime / tau))
      ctx.fillStyle = '#b5483b'
      ctx.beginPath()
      ctx.arc(
        24 + ((W - 48) * shownTime) / rcWindow,
        H - 20 - ((H - 40) * voltage) / (d.voltage * 1.1),
        4,
        0,
        Math.PI * 2
      )
      ctx.fill()
      hud.textContent = `Ideal RC charging · τ = ${tau.toPrecision(4)} s · Vc(${shownTime.toFixed(2)} s) = ${voltage.toFixed(3)} V`
    } else if (d.kind === 'gear-ratio') {
      const module = Math.min(
        (W - 60) / (d.driverTeeth + d.drivenTeeth) / 2,
        (H - 50) / Math.max(d.driverTeeth, d.drivenTeeth) / 2
      )
      const r1 = d.driverTeeth * module,
        r2 = d.drivenTeeth * module
      const drawGear = (cx, r, teeth, angle, color) => {
        ctx.strokeStyle = color
        ctx.lineWidth = 2.5
        ctx.beginPath()
        for (let i = 0; i <= teeth * 4; i++) {
          const a = (i / (teeth * 4)) * Math.PI * 2 + angle,
            radius = r + (i % 4 < 2 ? 3 : -3)
          if (i) ctx.lineTo(cx + radius * Math.cos(a), H / 2 + radius * Math.sin(a))
          else ctx.moveTo(cx + radius * Math.cos(a), H / 2 + radius * Math.sin(a))
        }
        ctx.closePath()
        ctx.stroke()
        line(cx, H / 2, cx + r * 0.7 * Math.cos(angle), H / 2 + r * 0.7 * Math.sin(angle), color, 2)
      }
      const angle = (t * d.rpm * Math.PI) / 30
      drawGear(W / 2 - r2, r1, d.driverTeeth, angle, '#465675')
      drawGear(W / 2 + r1, r2, d.drivenTeeth, (-angle * d.driverTeeth) / d.drivenTeeth, '#8799b5')
      hud.textContent = `Ideal ratio = ${(d.drivenTeeth / d.driverTeeth).toFixed(3)} · output = ${((-d.rpm * d.driverTeeth) / d.drivenTeeth).toFixed(2)} RPM · no torque/contact solver`
    } else {
      ctx.save()
      ctx.scale(W / 600, H / 400)
      d.elements.forEach((e) => {
        ctx.strokeStyle = e.color
        ctx.fillStyle = e.color
        ctx.lineWidth = 2
        if (e.kind === 'text') {
          ctx.font = '15px sans-serif'
          ctx.fillText(e.text, e.x, e.y)
        } else if (e.kind === 'rect') ctx.strokeRect(e.x, e.y, e.width, e.height)
        else if (e.kind === 'circle') {
          ctx.beginPath()
          ctx.arc(e.x, e.y, e.radius, 0, Math.PI * 2)
          ctx.stroke()
        } else {
          line(e.x, e.y, e.x2, e.y2, e.color, 2)
          if (e.kind === 'arrow') {
            const a = Math.atan2(e.y2 - e.y, e.x2 - e.x)
            line(
              e.x2,
              e.y2,
              e.x2 - 10 * Math.cos(a - 0.45),
              e.y2 - 10 * Math.sin(a - 0.45),
              e.color,
              2
            )
            line(
              e.x2,
              e.y2,
              e.x2 - 10 * Math.cos(a + 0.45),
              e.y2 - 10 * Math.sin(a + 0.45),
              e.color,
              2
            )
          }
        }
      })
      ctx.restore()
      hud.textContent = 'Technical illustration · generated primitives, not a dimensional CAD model'
    }
    requestAnimationFrame(draw)
  }
  canvas.onpointerdown = (e) => {
    pointer = e.pointerId
    canvas.setPointerCapture(e.pointerId)
    move(e)
  }
  const move = (e) => {
    if (pointer !== e.pointerId || d.kind !== 'graph') return
    const r = canvas.getBoundingClientRect()
    x = Math.max(
      d.domain[0],
      Math.min(
        d.domain[1],
        d.domain[0] + ((e.clientX - r.left - 24) / (W - 48)) * (d.domain[1] - d.domain[0])
      )
    )
  }
  canvas.onpointermove = move
  canvas.onpointerup =
    canvas.onpointercancel =
    canvas.onlostpointercapture =
      () => {
        if (pointer !== null && d.kind === 'graph') {
          d.x = x
          persisted()
        }
        pointer = null
      }
  requestAnimationFrame(draw)
})(JSON.parse(document.getElementById('widget-data').textContent))
