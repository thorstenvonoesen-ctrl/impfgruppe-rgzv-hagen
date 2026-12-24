import React, { useEffect, useState } from 'react'
import { seasonalState } from './seasonal-greetings.js'
import './seasonal-greetings.css'

function Fir() {
  return <g fill="none" stroke="currentColor" strokeLinecap="round">
    {[0, 32, 63].map(angle => <g key={angle} transform={`rotate(${angle})`}>
      <path d="M0 0 H134" strokeWidth="2"/>
      {Array.from({ length: 19 }, (_, i) =>
        <path key={i} transform={`translate(${i * 6}) scale(${1 - i / 32})`}
          d="M0 0 Q14 -16 32 -21 M0 0 Q17 17 31 19 M0 0 L32 -10 M0 0 L32 9"/>
      )}
    </g>)}
  </g>
}

function Ornament({ theme, side }) {
  return <svg className={`season-art ${side}`} viewBox="0 0 200 240" aria-hidden="true">
    {theme === 'christmas' && <Fir/>}
    {theme === 'christmas' && Array.from({ length: 12 }, (_, i) =>
      <g key={i} transform={`translate(${12 + i * 61 % 174} 0)`}>
        <path className="season-flake" style={{ animationDelay: `-${i * 1.25}s` }}
          d="M0 -5 V5 M-4 -2.5 L4 2.5 M-4 2.5 L4 -2.5" stroke="currentColor"/>
      </g>
    )}
    {theme === 'eve' && <g className="season-burst" stroke="currentColor" strokeLinecap="round">
      {Array.from({ length: 36 }, (_, i) =>
        <path key={i} transform={`rotate(${10 * i} 88 112)`}
          d={i % 2 ? 'M88 89 v-23 m0 -8 v-2' : 'M88 80 v-36 m0 -7 v-5'} strokeWidth="2"/>
      )}
    </g>}
    {Array.from({ length: 15 }, (_, i) =>
      <g key={i} transform={`translate(${16 + i * 73 % 164} ${14 + i * 53 % 210}) scale(${i % 4 ? .35 : 1})`}>
        <path className="season-star" style={{ animationDelay: `-${i * 1.7}s` }}
          d="M0 -14 Q1 -1 10 0 Q1 1 0 14 Q-1 1 -10 0 Q-1 -1 0 -14" />
      </g>
    )}
  </svg>
}

export default function SeasonalGreeting() {
  const [{ greeting, displayYear }, setState] = useState(() => seasonalState())
  useEffect(() => {
    let timer
    function refresh() {
      clearTimeout(timer)
      const next = seasonalState()
      setState(old => old.greeting === next.greeting && old.displayYear === next.displayYear ? old : next)
      timer = setTimeout(refresh, next.delay)
    }
    refresh()
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  if (!greeting) return null
  return <section className={`season ${greeting.theme}`} aria-labelledby="season-title">
    <Ornament theme={greeting.theme} side="left"/>
    <Ornament theme={greeting.theme} side="right"/>
    <div className="season-copy">
      <h2 id="season-title">{greeting.title} {displayYear && <span>{displayYear}</span>}</h2>
      {greeting.text.map(line => <p key={line}>{line}</p>)}
      {greeting.motto && <strong>{greeting.motto}</strong>}
      <div className="season-sign">Ihr Team der Impfgruppe
        <small>Rassegeflügelzuchtverein Hagen und Umgebung seit 1903 e.V.</small>
      </div>
    </div>
  </section>
}
