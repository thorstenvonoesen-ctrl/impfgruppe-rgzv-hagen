import test from 'node:test'
import assert from 'node:assert/strict'
import {previewCheckin,requestCheckin,saveCheckin} from '../checkin-session.js'

const token='a'.repeat(64)
const body={action:'qr-preview',token,vaccinationDateId:'date'}

test('an interrupted cash check-in reads the saved state without resending the write',async()=>{
  const auth={getSession:async()=>({data:{session:{access_token:'valid'}}})}
  const body={action:'manual-update',participantId:'participant',vaccinationDateId:'date',markPaid:true,checkIn:true}
  for(const payment_status of ['bezahlt','offen']){
    const actions=[]
    const participant={id:'participant',checked_in:payment_status==='bezahlt',payment_status}
    const result=await saveCheckin({auth,body,participantId:participant.id,fetchRequest:async(_url,options)=>{
      const payload=JSON.parse(options.body)
      actions.push(payload.action)
      if(actions.length===1)throw new TypeError('connection interrupted')
      assert.deepEqual(payload,{action:'participant-status',participantId:participant.id,vaccinationDateId:'date'})
      return Response.json({participant})
    }})
    assert.equal(result.ok,payment_status==='bezahlt')
    assert.deepEqual(result.result.participant,participant)
    assert.deepEqual(actions,['manual-update','participant-status'])
  }
})
test('existing session is reused; a 401 refreshes once with the same participant and appointment',async()=>{
  const requests=[]
  let refreshes=0
  const auth={getSession:async()=>({data:{session:{access_token:'old'}}}),refreshSession:async()=>{refreshes++;return{data:{session:{access_token:'new'}}}}}
  const response=await previewCheckin({auth,body,fetchRequest:async(url,options)=>{
    requests.push(options)
    return{status:requests.length===1?401:200}
  }})
  assert.equal(response.status,200);assert.equal(refreshes,1)
  assert.deepEqual(requests.map(r=>JSON.parse(r.body)),[body,body])
  assert.deepEqual(requests.map(r=>r.headers.Authorization),['Bearer old','Bearer new'])
  refreshes=0
  await previewCheckin({auth,body,fetchRequest:async()=>({status:200})})
  assert.equal(refreshes,0)
})
test('failed refresh leaves the scanner in place without sending a request',async()=>{
  let calls=0
  const auth={getSession:async()=>({data:{session:null}}),refreshSession:async()=>({data:{session:null},error:new Error('expired')})}
  await assert.rejects(previewCheckin({auth,body,fetchRequest:async()=>{calls++}}),/Anmeldung konnte nicht erneuert/)
  assert.equal(calls,0)
})

test('payment and check-in retries only after explicit authentication rejection before a write',async()=>{
  let refreshes=0
  const auth={
    getSession:async()=>({data:{session:{access_token:'old'}}}),
    refreshSession:async()=>{refreshes++;return{data:{session:{access_token:'new'}}}}
  }
  const mutation={action:'manual-update',participantId:'participant',vaccinationDateId:'date',markPaid:true,checkIn:true}
  const requests=[]
  const response=await requestCheckin({auth,body:mutation,fetchRequest:async(_url,options)=>{
    requests.push(options)
    return requests.length===1?{status:401,headers:new Headers({'X-Checkin-Auth':'rejected'})}:{status:200}
  }})
  assert.equal(response.status,200)
  assert.equal(refreshes,1)
  assert.deepEqual(requests.map(request=>JSON.parse(request.body)),[mutation,mutation])
  assert.deepEqual(requests.map(request=>request.headers.Authorization),['Bearer old','Bearer new'])
  assert.equal((await requestCheckin({auth,body:mutation,fetchRequest:async()=>({status:401})})).status,401)
  await assert.rejects(requestCheckin({auth,body:mutation,fetchRequest:async()=>{throw new Error('network')}}),/network/)
  assert.equal(refreshes,1)
})
test('permissions errors do not refresh or log out; mutation calls cannot be replayed',async()=>{
  const auth={getSession:async()=>({data:{session:{access_token:'valid'}}}),refreshSession:async()=>{assert.fail('must not refresh')}}
  assert.equal((await previewCheckin({auth,body,fetchRequest:async()=>({status:403})})).status,403)
  await assert.rejects(previewCheckin({auth,body:{...body,action:'qr-checkin'}}),/Ungültige/)
})
