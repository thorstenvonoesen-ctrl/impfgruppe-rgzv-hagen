import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {PickupSettings, PickupSummary, PickupNotice,PickupMove} from '../../Pickup.jsx'
import {defaultPickup} from '../../pickup.js'
import '../../styles.css'
const rows=Array.from({length:37},(_,i)=>({pickup_slot:Math.floor(i/15),registration_status:'completed',checked_in:i<18}))
function Page(){
const [date,set]=useState({id:'fixture',pickup:defaultPickup}),[filter,select]=useState('')
return <div className="page admin"><main className="admin-wrap" style={{maxWidth:960}}>
<section className="card admin-appointment-management-card"><h2>Impftermin bearbeiten</h2><div className="appointment-create-grid"><PickupSettings value={date} onChange={set}/></div></section>
{date.pickup&&<><PickupSummary date={date} rows={rows} filter={filter} onFilter={select}/>
<div className="card"><PickupMove person={rows[0]} date={date}/></div></>}
<section className="card"><h2>Anmeldung erfolgreich!</h2><PickupNotice windowLabel="10:30–10:45 Uhr"/></section></main></div>}
createRoot(document.getElementById('root')).render(<Page/>)
