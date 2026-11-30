import React, { useCallback, useEffect, useRef, useState } from 'react'

interface ComputerControlOverlayProps {
  instruction: string
  onStop: () => void
}

type ControlStatus = 'connecting' | 'running' | 'stopped' | 'error'

export function ComputerControlOverlay({ instruction, onStop }: ComputerControlOverlayProps) {
  const [status, setStatus] = useState<ControlStatus>('connecting')
  const [log, setLog] = useState<string[]>([])
  const abortRef = useRef(false)

  const addLog = useCallback((msg: string) => {
    setLog(prev => [...prev.slice(-40), msg])
  }, [])

  useEffect(() => {
    abortRef.current = false
    setStatus('running')
    addLog(`▶ Starting control: "${instruction}"`)

    // Send instruction to main via IPC
    window.lumas?.computerControl({ instruction })
      .then((result: { ok: boolean; log?: string[] }) => {
        if (abortRef.current) return
        if (result.log) result.log.forEach((l: string) => addLog(l))
        addLog('✓ Control sequence completed.')
        setStatus('stopped')
        setTimeout(() => onStop(), 1500)
      })
      .catch((err: Error) => {
        if (abortRef.current) return
        addLog(`✗ Error: ${err.message}`)
        setStatus('error')
      })

    return () => {
      abortRef.current = true
    }
  }, [instruction, addLog, onStop])

  // ESC to stop
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        abortRef.current = true
        window.lumas?.computerControlStop()
        addLog('⏹ Stopped by user (Esc).')
        setStatus('stopped')
        setTimeout(() => onStop(), 800)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [addLog, onStop])

  const statusColor = status === 'running' ? '#10b981' : status === 'error' ? '#ef4444' : '#6b7280'
  const statusText = status === 'connecting' ? 'Connecting…'
    : status === 'running' ? 'Lumas is controlling your computer'
    : status === 'error' ? 'Control error — press Esc or click Stop'
    : 'Done'

  return (
    <div
      className="computer-control-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        pointerEvents: 'none',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-start',
        paddingTop: 12,
      }}
    >
      {/* Blurred top banner */}
      <div
        style={{
          pointerEvents: 'all',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          background: 'rgba(0,0,0,0.65)',
          borderRadius: 10,
          padding: '10px 20px',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          boxShadow: '0 4px 32px rgba(0,0,0,0.5)',
          border: '1px solid rgba(255,255,255,0.08)',
          maxWidth: 560,
          width: 'calc(100% - 48px)',
          userSelect: 'none',
        }}
      >
        {/* Animated dot */}
        <span
          style={{
            width: 10, height: 10, borderRadius: '50%',
            background: statusColor,
            flexShrink: 0,
            boxShadow: status === 'running' ? `0 0 8px ${statusColor}` : 'none',
            animation: status === 'running' ? 'control-pulse 1.2s ease-in-out infinite' : 'none',
          }}
        />

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: '#fff', fontSize: 13, fontWeight: 600, letterSpacing: 0.1 }}>
            {statusText}
          </div>
          <div style={{ color: 'rgba(255,255,255,0.55)', fontSize: 11, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {instruction}
          </div>
        </div>

        <button
          onClick={() => {
            abortRef.current = true
            window.lumas?.computerControlStop()
            addLog('⏹ Stopped by user.')
            setStatus('stopped')
            setTimeout(() => onStop(), 500)
          }}
          style={{
            background: 'rgba(255,255,255,0.1)',
            border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: 6,
            color: '#fff',
            fontSize: 11,
            padding: '4px 10px',
            cursor: 'pointer',
            flexShrink: 0,
            fontWeight: 600,
          }}
        >
          Stop (Esc)
        </button>
      </div>

      {/* Log panel (bottom right) */}
      {log.length > 0 && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            right: 20,
            pointerEvents: 'none',
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(8px)',
            borderRadius: 8,
            padding: '10px 14px',
            maxWidth: 380,
            maxHeight: 200,
            overflow: 'hidden',
            fontFamily: 'monospace',
            fontSize: 11,
            color: 'rgba(255,255,255,0.75)',
            lineHeight: 1.6,
            border: '1px solid rgba(255,255,255,0.07)',
          }}
        >
          {log.slice(-12).map((line, i) => (
            <div key={i} style={{ opacity: i === log.slice(-12).length - 1 ? 1 : 0.5 + i * 0.04 }}>
              {line}
            </div>
          ))}
        </div>
      )}

      <style>{`
        @keyframes control-pulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.5; transform: scale(1.3); }
        }
      `}</style>
    </div>
  )
}

