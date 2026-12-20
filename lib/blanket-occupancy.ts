import type { createSupabaseAdmin } from '@/lib/supabase/admin'

// A checkout on the first day of the window still represents an occupied room.
// Ignore future schedules and arrival-only bookings until check-in is recorded.
export async function blanketOccupancy(admin:ReturnType<typeof createSupabaseAdmin>,date:string){
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Detroit',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
 const start=new Date(date+'T12:00:00Z')
 start.setUTCDate(start.getUTCDate()-6)
 const from=start.toISOString().slice(0,10)
 const to=date<today?date:today
 const ids=new Set<string>()
 if(from>to)return ids
 const [daily,arrivals,links]=await Promise.all([
  admin.from('housekeeping_daily_rooms').select('room_id,service_date,reservation_status,room_condition').gte('service_date',from).lte('service_date',to),
  admin.from('room_ops_details').select('room_id').gte('service_date',from).lte('service_date',to).not('actual_arrival_time','is',null),
  admin.from('reservation_daily_links').select('room_id,service_date,reservation_status').gte('service_date',from).lte('service_date',to)
 ])
 if(daily.error||arrivals.error||links.error)return null
 const recorded=new Set<string>()
 const occupied=(status:unknown)=>/^(stayover|checkout|out\/in)$/i.test(String(status||'').trim())
 for(const row of daily.data||[]){
  const status=String(row.reservation_status||'').trim()
  if(status)recorded.add(row.room_id+':'+row.service_date)
  if(occupied(status)||(!/^(vacant|blocked|dirty)$/i.test(status)&&/^occupied$/i.test(String(row.room_condition||'').trim())))ids.add(row.room_id)
 }
 for(const row of links.data||[]){
  if(!recorded.has(row.room_id+':'+row.service_date)&&occupied(row.reservation_status))ids.add(row.room_id)
 }
 for(const row of arrivals.data||[])ids.add(row.room_id)
 return ids
}
