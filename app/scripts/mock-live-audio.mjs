/** Browser-only fixture: native PCM over the real SDK's WebSocket protocol, no provider calls. */
export async function mockLiveAudio(context, onText = () => {}) {
  await context.route('**/api/live-token', route => route.fulfill({ json: { token: 'auth_tokens/browser-fixture', model: 'gemini-2.5-flash-native-audio-latest', apiVersion: 'v1alpha' } }))
  const pcm = Buffer.alloc(24000 * 2 * 3)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.sin(i * .1) * 500, i * 2)
  await context.routeWebSocket(/wss:\/\/generativelanguage\.googleapis\.com\//, socket => {
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw))
      if (message.setup) socket.send(JSON.stringify({ setupComplete: {} }))
      if (!message.clientContent?.turnComplete) return
      const input = message.clientContent.turns.flatMap(t => t.parts).map(p => p.text || '').join(' ')
      const text = input.match(/<passage>([\s\S]*)<\/passage>/)?.[1] || 'Let’s inspect this together.'
      onText(text)
      socket.send(JSON.stringify({ serverContent: { outputTranscription: { text }, modelTurn: { parts: [{ inlineData: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=24000' } }] }, turnComplete: true } }))
    })
  })
}
