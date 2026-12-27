import { useEffect, useRef, useState } from 'react'

import { Icon } from './Icon'

type Props = { onPair: (link: string) => boolean }

export function PairPhone({ onPair }: Props) {
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState('')
  const video = useRef<HTMLVideoElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const preview = video.current
    if (!scanning || !preview) return
    let stream: MediaStream | undefined
    let timer: number | undefined
    let stopped = false
    const stop = () => {
      stopped = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach(track => track.stop())
      preview.srcObject = null
    }
    const cancel = () => { stop(); setScanning(false) }
    const hide = () => { if (document.hidden) cancel() }
    const fail = () => {
      if (stopped) return
      cancel()
      setError('Camera unavailable. Allow camera access or paste the invitation link.')
    }
    async function start(player: HTMLVideoElement) {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      if (stopped) { stop(); return }
      player.srcObject = stream
      const [{ default: decode }] = await Promise.all([import('jsqr'), player.play()])
      if (stopped) return
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return fail()
      // Decode the square visible in the preview locally, at most five times a second.
      const scan = () => {
        if (stopped) return
        const { videoWidth: width, videoHeight: height } = player
        const side = Math.min(width, height)
        if (player.readyState >= 2 && side) {
          const size = Math.min(side, 640)
          if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size
          try {
            context.drawImage(player, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size)
            const code = decode(context.getImageData(0, 0, size, size).data, size, size, { inversionAttempts: 'dontInvert' })
            if (code) {
              if (onPair(code.data)) { cancel(); return }
              setError('Use a fresh invitation for this Kubikles address.')
            }
          } catch { fail(); return }
        }
        timer = window.setTimeout(scan, 200)
      }
      scan()
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', cancel)
    void start(preview).catch(fail)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', cancel)
      stop()
    }
  }, [scanning, onPair])

  return <section className="companion-pair-controls" aria-label="Pair with an invitation">
    {scanning ? <>
      <p role="status">Point the camera at the invitation in Link phone.</p>
      <video ref={video} aria-label="Invitation QR scanner" muted playsInline autoPlay />
      <button type="button" onClick={() => setScanning(false)}>Cancel scan</button>
    </> : <button type="button" className="companion-primary"
      onClick={() => { setError(''); setScanning(true) }}><Icon name="scan" />Scan invitation QR code</button>}
    {error && <p className="companion-error" role="alert">{error}</p>}
    {!scanning && <details>
      <summary>Paste an invitation link</summary>
      <form autoComplete="off" onSubmit={event => {
        event.preventDefault()
        if (!input.current) return
        const link = input.current.value
        input.current.value = ''
        if (!onPair(link)) setError('Paste a fresh invitation for this Kubikles address.')
      }}>
        <p>Use the link from this desktop. Kubikles clears it when you submit.</p>
        <input ref={input} type="text" inputMode="url" aria-label="Invitation link" autoComplete="off" autoCapitalize="none"
          spellCheck={false} required maxLength={2048} placeholder="Paste link from Link phone" />
        <button className="companion-primary" type="submit">Pair this phone</button>
      </form>
    </details>}
  </section>
}
