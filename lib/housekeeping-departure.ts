import type {createSupabaseAdmin} from '@/lib/supabase/admin'

export async function departureLabels(admin:ReturnType<typeof createSupabaseAdmin>,date:string,housekeeping:boolean){
 const times=new Map<string,string>()
 if(housekeeping){
  const {data,error}=await admin.from('ops_activity_log').select('room_id,created_at')
   .eq('service_date',date).eq('event_type','out_marked').order('created_at',{ascending:false})
  if(error)console.error('Unable to load departure times',error.message)
  const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/Detroit',hour:'numeric',minute:'2-digit',hour12:true})
  for(const event of data||[]){
   if(!event.created_at||times.has(event.room_id))continue
   const time=clock.format(new Date(event.created_at)).replace(/\s/g,'').toLowerCase()
   // Keep the latest OUT even when its time is hidden. Never fall back to an earlier mark.
   times.set(event.room_id,time.endsWith('pm')&&time!=='12:00pm'?'':time)
  }
 }
 return (row:any,linkedStatus:unknown)=>{
  if(!housekeeping||String(row?.reservation_status||linkedStatus||'').trim().toLowerCase()!=='checkout'||/^out\/in$/i.test(String(linkedStatus)))return ''
  // Inspection clears the OUT tag. An undone OUT on an occupied room must stay hidden.
  if(!/^OUT(?:-[A-Z]{2,4})?$/i.test(String(row.service_type||'').trim())&&
    !(row.complete&&row.inspected&&!row.check_issue_open&&/^(vacant \(clean\)|ready|room ready|ready for guest)$/i.test(row.room_condition||'')))return ''
  const time=times.get(row.room_id)
  return time?'Departed at '+time:'Departed'
 }
}
