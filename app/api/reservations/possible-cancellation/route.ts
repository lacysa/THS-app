import {NextRequest,NextResponse} from 'next/server'
import {getStaffAccess} from '@/lib/access'
import {createSupabaseAdmin} from '@/lib/supabase/admin'

export const dynamic='force-dynamic'
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function POST(req:NextRequest){
 const access=await getStaffAccess()
 if(!access)return NextResponse.json({error:'Unauthorized'},{status:401})
 if(access.isPreviewMode||!(access.isAdmin||['foh_manager','manager','general_manager','operations_manager','owner'].some(c=>access.capabilities.includes(c))))
  return NextResponse.json({error:'Management permission required'},{status:403})
 const body=await req.json().catch(()=>null)
 if(body?.action!=='dismiss'||!uuid.test(String(body?.id||'')))
  return NextResponse.json({error:'Invalid reservation or action'},{status:400})
 const admin=createSupabaseAdmin()
 const {data,error}=await admin.from('reservation_stays').update({
  possible_cancellation_at:null,possible_cancellation_batch_id:null
 }).eq('id',body.id).eq('active',true).select('id').maybeSingle()
 if(error)return NextResponse.json({error:error.message},{status:500})
 if(!data)return NextResponse.json({error:'Active reservation not found'},{status:404})
 return NextResponse.json({ok:true},{headers:{'cache-control':'private, no-store'}})
}
