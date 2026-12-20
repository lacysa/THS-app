type Viewer={isAdmin:boolean;capabilities:string[];roleName?:string|null}
export function hideGuestNames(access:Viewer|null|undefined){
 if(!access)return true
 const caps=access.capabilities||[]
 if(access.isAdmin||caps.some(c=>['manager','general_manager','operations_manager','owner','foh_manager','hospitality_assistant'].includes(c)))return false
 return caps.includes('housekeeping')||/housekeep|\bhsk\b/i.test(access.roleName||'')
}

export function parseArrivalClock(raw?:string|null):string|null{
 const value=String(raw||'').trim()
 const match=/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?$/i.exec(value)
 if(!match)return null
 let hour=Number(match[1])
 const minute=Number(match[2]||0)
 const period=String(match[3]||'').replace(/\./g,'').toLowerCase()
 if(minute>59||hour>23||hour<0||(period&&(hour<1||hour>12)))return null
 if(period)hour=hour%12+(period==='pm'?12:0)
 const displayHour=hour%12||12
 return displayHour+(minute?':'+String(minute).padStart(2,'0'):'')+(hour>=12?'pm':'am')
}
export function arrivalNoteTime(guest:{innkeeper_notes?:string|null;guest_comments?:string|null}|null):string|null{
 if(!guest)return null
 // Only use a time explicitly tied to arrival/check-in, not meal or activity times.
 const notes=[guest.innkeeper_notes,guest.guest_comments]
 for(const note of notes){
  const text=String(note||'')
  const match=/\b(?:arrival|arriving|check[ -]?in|eta|expected arrival)\b(?:\s+(?:time|around|approximately|approx\.?|about|is|at|by))?\s*[:=–-]?\s*(\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)/i.exec(text)
  if(match){
   const time=parseArrivalClock(match[1])
   if(time)return time
  }
 }
 return null
}

export function visibleStay(stay:any,hidden:boolean){
 if(!hidden)return stay
 const edited=stay.checkInTimeManuallyEdited&&parseArrivalClock(stay.check_in_time)
 const noteTime=arrivalNoteTime(stay)
 return {id:stay.id,arrival_date:stay.arrival_date,checkout_date:stay.checkout_date,
  check_in_time:edited||noteTime||parseArrivalClock(stay.check_in_time),
  checkInTimeManuallyEdited:Boolean(edited||noteTime),guest_name:null}
}

export function housekeepingActivity(row:any,linkStatus:unknown){
 const status=String(row?.reservation_status||'').trim()
 const linked=String(linkStatus||'').trim()
 if([status,linked,row?.room_condition].some(v=>/^blocked$/i.test(String(v||'').trim()))||/hold/i.test(row?.strip_hold||''))return 'Blocked'
 if(/^out\/in$/i.test(linked)||/^out\/in$/i.test(status))return 'Out/In'
 if(/^checkout$/i.test(status))return 'Checkout'
 if(!status||/^(vacant|dirty)$/i.test(status)){
  if(/^checkout$/i.test(linked)||/^OUT\b/i.test(row?.service_type||''))return 'Checkout'
 }
 return status||linked||'Vacant'
}

export function nameOnlyRoom(row:any,linkStatus:unknown,staff:string,tubOwner:unknown){
 const name=staff.trim().toLowerCase()
 if(name&&[row?.assigned_to,tubOwner].some(value=>String(value||'').split(',').some(n=>n.trim().toLowerCase()===name)))return false
 const status=housekeepingActivity(row,linkStatus).toLowerCase()
 return !['arrival','stayover','checkout','out/in','blocked'].includes(status)
}

export function roomStaff(room:unknown,tub:unknown){
 return Array.from(new Set([room,tub].flatMap(v=>String(v||'').split(',')).map(v=>v.trim()).filter(Boolean))).join(', ')
}
