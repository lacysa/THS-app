import {NextRequest,NextResponse} from 'next/server'
import {canUseModule,getStaffAccess} from '@/lib/access'
import {createSupabaseAdmin} from '@/lib/supabase/admin'

export const dynamic='force-dynamic'
const managerCaps=['foh_manager','manager','general_manager','operations_manager','owner']
function validDate(value:unknown):value is string{
 return typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T12:00:00Z'))
}
export async function POST(req:NextRequest){
 const access=await getStaffAccess()
 if(!access)return NextResponse.json({error:'Unauthorized'},{status:401})
 const gate=await canUseModule('reservations')
 if(!gate.allowed)return NextResponse.json({error:'Forbidden'},{status:403})
 if(access.isPreviewMode||!(access.isAdmin||managerCaps.some(cap=>access.capabilities.includes(cap)))){
  return NextResponse.json({error:'Manager access required'},{status:403})
 }
 const body=await req.json().catch(()=>null)
 if(!validDate(body?.date)||typeof body?.note!=='string'||typeof body?.closed!=='boolean'){
  return NextResponse.json({error:'A valid date, day note and closed status are required'},{status:400})
 }
 const note=body.note.trim()
 if(note.length>3000)return NextResponse.json({error:'Day note must be 3,000 characters or less'},{status:400})
 const admin=createSupabaseAdmin()
 const {data,error}=await admin.from('reservation_calendar_day_annotations').upsert({
  service_date:body.date,note,is_closed:body.closed,updated_by:access.userId,updated_at:new Date().toISOString()
 },{onConflict:'service_date'}).select('service_date,note,is_closed,updated_at').single()
 if(error)return NextResponse.json({error:error.message||'Unable to save calendar day'},{status:500})
 return NextResponse.json({ok:true,day:data},{headers:{'cache-control':'private, no-store'}})
}
