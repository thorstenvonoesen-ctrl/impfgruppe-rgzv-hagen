import React,{useEffect,useState} from 'react'
import {supabase} from './supabase.js'
import {parseCheckinToken} from './checkin-links.js'
import {previewCheckin,saveCheckin} from './checkin-session.js'

// Mounted only after the existing admin login. Resolving a QR never changes attendance.
export default function QrCheckinLanding({token,onLogout,logoutError}) {
  const [participant,setParticipant]=useState(null)
  const [message,setMessage]=useState('Teilnehmer wird geprüft …')
  const [busy,setBusy]=useState(false)
  const [canRecordPayment,setCanRecordPayment]=useState(false)
  const parsed=parseCheckinToken(token)
  async function resolveParticipant(signal) {
    const response=await previewCheckin({auth:supabase.auth,body:{action:'qr-resolve',token:parsed},signal})
    const result=await response.json().catch(()=>({}))
    if(!response.ok)throw new Error(result.error||'Check-in konnte nicht verarbeitet werden.')
    return result
  }
  useEffect(()=>{
    setParticipant(null);setCanRecordPayment(false)
    if(!parsed){setMessage('Ungültiger Check-in-QR-Code.');return}
    const controller=new AbortController()
    setMessage('Teilnehmer wird geprüft …')
    resolveParticipant(controller.signal).then(result=>{
      if(controller.signal.aborted)return
      setParticipant(result.participant)
      setCanRecordPayment(result.canRecordPayment === true)
      setMessage(result.participant.checked_in?'Dieser Teilnehmer wurde bereits eingecheckt.':'Bitte Teilnehmer und Impftermin prüfen und den Check-in bestätigen.')
    }).catch(error=>{if(!controller.signal.aborted)setMessage(error.message)})
    return ()=>controller.abort()
  },[parsed])
  async function confirm(markPaid) {
    if(busy||!participant||participant.checked_in)return
    setBusy(true)
    try {
      const vaccinationDateId=participant.vaccination_date_id
      const body=markPaid
        ?{action:'manual-update',participantId:participant.id,vaccinationDateId,markPaid:true,checkIn:true}
        :{action:'qr-checkin',token:parsed,vaccinationDateId,allowOpenPayment:participant.payment_status!=='bezahlt'}
      const {ok,result}=await saveCheckin({auth:supabase.auth,body,participantId:participant.id})
      if(result.participant)setParticipant(current=>({...current,...result.participant}))
      const success=markPaid?'Bezahlt und eingecheckt.':'Check-in erfolgreich gespeichert.'
      setMessage(ok
        ? result.warning || (result.receipt?.queued ? `${success} Die Quittung ist zum Versand vorgemerkt.` : success)
        : result.error || 'Check-in konnte nicht verarbeitet werden.')
    }catch(error){setMessage(error.message)}finally{setBusy(false)}
  }
  return <main className="page"><section className="card" style={{maxWidth:800,margin:'24px auto'}}>
    <h1>Teilnehmer-Check-in</h1><p role="status">{message}</p>
    {participant&&<>
      <h2>{participant.firstname} {participant.lastname}</h2>
      {participant.pickupWindow && <strong>Abholung · {participant.pickupWindow}</strong>}
      <p>{participant.vaccination_title} · {participant.vaccination_date?.split('-').reverse().join('.')}</p>
      <p>{participant.checked_in?'Bereits eingecheckt':'Noch nicht eingecheckt'}{participant.checked_in_at?` · ${new Date(participant.checked_in_at).toLocaleString('de-DE')}`:''}</p>
      <p>{participant.payment_status==='bezahlt'?'Bezahlt':`Zahlung offen: ${Number(participant.payment_amount).toLocaleString('de-DE',{style:'currency',currency:'EUR'})}`}</p>
      {!participant.checked_in&&<>
        {participant.payment_status==='bezahlt'
          ? <button type="button" className="primary" disabled={busy} onClick={()=>confirm(false)}>{busy?'Wird gespeichert …':'Teilnehmer einchecken'}</button>
          : <div className="checkin-payment-warning-actions">
              {canRecordPayment&&<button type="button" className="primary" disabled={busy} onClick={()=>confirm(true)}>{busy?'Wird gespeichert …':'Vor Ort bezahlt & einchecken'}</button>}
              <button type="button" className="ghost" disabled={busy} onClick={()=>confirm(false)}>Nur einchecken, Zahlung bleibt offen</button>
            </div>}
      </>}
    </>}
    <p><a href="#admin">Zur Administration</a></p>
    <button type="button" className="ghost" onClick={onLogout}>Abmelden</button>
    {logoutError&&<p role="alert">{logoutError}</p>}
  </section></main>
}
