import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdmin } from '@/lib/supabase/admin'
import { canUseModule } from '@/lib/access'

export const dynamic = 'force-dynamic'

const reportSections = [
  ['guest_notes','Guest notes'],
  ['staff_notes','Staff notes'],
  ['supplies_notes','Supplies'],
  ['tomorrow_notes','Tomorrow'],
  ['general_notes','General notes'],
  ['management_notes','Management notes'],
  ['tonights_dessert','Dessert']
] as const

function canManage(caps:Set<string>) {
  return ['manager','general_manager','operations_manager','owner','foh_manager'].some(key=>caps.has(key))
}

function searchable(value:unknown) {
  return String(value ?? '').replace(/\s+/g,' ').trim()
}

function excerpt(value:unknown, query:string) {
  const text=searchable(value)
  const at=text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())
  if(at<0)return text.slice(0,180)
  const start=Math.max(0,at-55),end=Math.min(text.length,at+query.length+115)
  return `${start?'…':''}${text.slice(start,end)}${end<text.length?'…':''}`
}

export async function GET(req:NextRequest) {
  const {access,allowed}=await canUseModule('shift_reports')
  if(!allowed)return NextResponse.json({error:'Forbidden'},{status:403})
  if(!access)return NextResponse.json({error:'Unauthorized'},{status:401})

  const query=searchable(req.nextUrl.searchParams.get('q')).slice(0,120)
  if(query.length<2)return NextResponse.json({results:[]})

  const admin=createSupabaseAdmin()
  const {data:member}=await admin.from('staff_members').select('id').eq('auth_user_id',access.userId).eq('active',true).maybeSingle()
  if(!member)return NextResponse.json({error:'Forbidden'},{status:403})
  const {data:capRows,error:capError}=member
    ?await admin.from('staff_member_capabilities').select('capability_key').eq('staff_member_id',(member as any).id)
    :{data:[],error:null}
  if(capError)return NextResponse.json({error:capError.message},{status:500})
  const manager=canManage(new Set((capRows||[]).map((row:any)=>String(row.capability_key||''))))

  async function pages(table:string,columns:string){
    const rows:any[]=[]
    for(;;){
      const {data,error}=await admin.from(table).select(columns).order('id').range(rows.length,rows.length+499)
      if(error||!data?.length)return {data:rows,error}
      rows.push(...data)
    }
  }
  const [{data:reports,error:reportError},{data:notes,error:noteError},{data:staff,error:staffError}]=await Promise.all([
    pages('shift_reports','id,report_date,shift,status,guest_notes,staff_notes,supplies_notes,tomorrow_notes,general_notes,management_notes,tonights_dessert,dessert_assignments'),
    pages('shift_report_notes','report_date,shift,section,staff_member_id,content,updated_at'),
    admin.from('staff_members').select('id,name')
  ])
  const error=reportError||noteError||staffError
  if(error)return NextResponse.json({error:error.message},{status:500})

  const needle=query.toLocaleLowerCase()
  const staffById=new Map((staff||[]).map((row:any)=>[String(row.id),String(row.name||'Staff')]))
  const results:any[]=[]
  const add=(date:string,shift:string,status:string,section:string,content:unknown,source:'report'|'staff-note')=>{
    const value=searchable(content)
    if(!value||![value,section,date,shift].some(x=>x.toLocaleLowerCase().includes(needle)))return
    results.push({date,shift,status,section,excerpt:excerpt(value,query),source})
  }

  for(const report of reports||[]){
    const date=String(report.report_date),shift=String(report.shift||'Daily'),status=String(report.status||'draft')
    if(date.includes(needle)||shift.toLocaleLowerCase().includes(needle)){
      add(date,shift,status,'Report',`${date} ${shift}`,'report')
    }
    for(const [field,label] of reportSections){
      if(field==='management_notes'&&!manager)continue
      add(date,shift,status,label,(report as any)[field],'report')
    }
    add(date,shift,status,'Dessert assignments',(report.dessert_assignments||[]).map((entry:any)=>entry.name).join(', '),'report')
  }

  for(const note of notes||[]){
    if(note.section==='management'&&!manager)continue
    const author=staffById.get(String(note.staff_member_id))||'Staff'
    add(String(note.report_date),String(note.shift||'Daily'),reports.find(r=>r.report_date===note.report_date&&r.shift===note.shift)?.status||'draft',`${author} · ${String(note.section||'note')}`,note.content,'staff-note')
  }

  results.sort((a,b)=>b.date.localeCompare(a.date)||a.shift.localeCompare(b.shift)||a.section.localeCompare(b.section))
  return NextResponse.json({results:results,total:results.length})
}
