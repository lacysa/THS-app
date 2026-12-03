// @ts-nocheck
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdmin } from '@/lib/supabase/admin'
import {conditionForDay,isAutoOccupiedPlaceholder} from '@/lib/room-condition-carry'
import {ymdInHotelTz} from '@/lib/time'
import { getStaffAccess } from '@/lib/access'
import { accompanyingGuestFromReport, normalizeEditedReservation, parseArrivalReportPages } from '@/lib/reservations/import'

export const dynamic = 'force-dynamic'

const MANAGER_CAPS = ['foh_manager','manager','general_manager','operations_manager','owner']

function validDate(value:unknown):value is string {
  return typeof value === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(value)
}

function canSync(access:any){
  return Boolean(access?.isAdmin || MANAGER_CAPS.some(cap => access?.capabilities?.includes(cap)))
}

function addDay(value:string){
  const date=new Date(value+'T12:00:00Z')
  date.setUTCDate(date.getUTCDate()+1)
  return date.toISOString().slice(0,10)
}

function previousDay(value:string){
  const date=new Date(value+'T12:00:00Z')
  date.setUTCDate(date.getUTCDate()-1)
  return date.toISOString().slice(0,10)
}

function eachDate(start:string,end:string){
  const out:string[]=[]
  let current=start
  while(current<=end && out.length<120){
    out.push(current)
    current=addDay(current)
  }
  return out
}

// Rate-plan-based breakfast tagging is operational metadata for the night of the stay.
// The menu system itself remains unchanged.
function breakfastIncluded(ratePlan:unknown){
  const rate=String(ratePlan||'').toLowerCase().replace(/\s+/g,' ').trim()
  return /\broom\s*\+\s*breakfast\b/.test(rate) || /\bbreakfast\s+included\b/.test(rate)
}

function morningBreakfastIncluded(notes:unknown, morning:string){
  const text=String(notes||'')
  // +B and +Breakfast both mean breakfast for the entire stay.
  if(/(?:^|[\s,;|])\+(?:B|Breakfast)\b/i.test(text))return true
  // Specific à la carte breakfast mornings apply only to the previous room night.
  const matches=[...text.matchAll(/(?:a la carte|à la carte)\s+breakfast\s+morning\s*:\s*(20\d{2}-\d{2}-\d{2})/gi)]
  return matches.some(match=>match[1]===morning)
}

function normal(value:unknown){
  return String(value||'').toLowerCase().replace(/^\s*\d+\s*[x×]\s*/,'').replace(/[^a-z0-9]+/g,' ').trim()
}

async function loadRooms(admin:any){
  const roomResult=await admin.from('rooms').select('id,name,sort_order').eq('active',true).order('sort_order')
  if(roomResult.error) throw new Error(roomResult.error.message)
  return roomResult.data||[]
}

async function loadPackages(admin:any){
  const packageResult=await admin.from('room_package_catalog').select('id,name,available').order('sort_order')
  if(packageResult.error) throw new Error(packageResult.error.message)
  return packageResult.data||[]
}

// Read every room day in a long PMS report. Supabase/PostgREST responses can
// be capped at 1,000 rows even when a calendar spans many more room-days.
async function loadDateRangeRows(admin:any,table:string,columns:string,start:string,end:string){
  const rows:any[]=[]
  for(let offset=0;offset<20000;offset+=500){
    const result=await admin.from(table).select(columns)
      .gte('service_date',start).lte('service_date',end)
      .order('service_date',{ascending:true}).order('room_id',{ascending:true})
      .range(offset,offset+499)
    if(result.error)throw new Error(result.error.message)
    const page=result.data||[]
    rows.push(...page)
    if(page.length<500)return rows
  }
  throw new Error('The reservation report contains more room-days than the sync safety limit.')
}

async function rebuildDaily(admin:any,start:string,end:string,rooms:any[]){
  const stayResult=await admin.from('reservation_stays').select('*').eq('active',true).lte('arrival_date',end).gte('checkout_date',start)
  if(stayResult.error) throw new Error(stayResult.error.message)
  const stays=stayResult.data||[]
  const links:any[]=[]
  // Reservation Sync owns booking links and derived breakfast eligibility, not
  // manually managed room conditions, service progress, OUT initials or notes.
  const newRoomDays:any[]=[]
  const existingRoomDayUpdates:{date:string;roomId:string;patch:Record<string,unknown>}[]=[]

  const blockedResult=await admin.from('housekeeping_daily_rooms')
    .select('service_date,room_id,reservation_status')
    .gte('service_date',start).lte('service_date',end)
    .eq('reservation_status','Blocked')
  if(blockedResult.error) throw new Error(blockedResult.error.message)
  const blocked=new Set((blockedResult.data||[]).map((row:any)=>String(row.service_date)+'|'+String(row.room_id)))

  const manualTagResult=await admin.from('housekeeping_daily_rooms')
    .select('service_date,room_id,breakfast_tag_override')
    .gte('service_date',start).lte('service_date',end)
    .not('breakfast_tag_override','is',null)
  if(manualTagResult.error)throw new Error(manualTagResult.error.message)
  const manualTags=new Map((manualTagResult.data||[]).map((row:any)=>[String(row.service_date)+'|'+String(row.room_id),Boolean(row.breakfast_tag_override)]))

  // Load the latest prior physical condition for each room, plus any staff
  // override already recorded for a day being rebuilt. Never import an older
  // reservation's workflow status into a reservation-free day.
  const carryResult=await admin.from('housekeeping_daily_rooms')
    .select('service_date,room_id,reservation_status,service_type,room_condition,next_shift_condition,strip_hold,updated_by,complete,inspected,assigned_to')
    .lt('service_date',end)
    .order('service_date',{ascending:false})
    .limit(10000)
  if(carryResult.error)throw new Error(carryResult.error.message)
  const priorByDay=new Map((carryResult.data||[]).map((row:any)=>[String(row.service_date)+'|'+String(row.room_id),row]))
  const [currentRows,previousLinkRows]=await Promise.all([
    loadDateRangeRows(admin,'housekeeping_daily_rooms',
      'service_date,room_id,room_condition,reservation_status,service_type,strip_hold,updated_by,breakfast_tag,complete,inspected,assigned_to',start,end),
    loadDateRangeRows(admin,'reservation_daily_links',
      'service_date,room_id,reservation_status',start,end)
  ])
  const currentByDay=new Map(currentRows.map((row:any)=>[String(row.service_date)+'|'+String(row.room_id),row]))
  const previousLinksByDay=new Map(previousLinkRows.map((row:any)=>[String(row.service_date)+'|'+String(row.room_id),String(row.reservation_status||'')]))
  const lastConditionByRoom=new Map<string,string>()
  for(const row of [...(carryResult.data||[])].reverse()){
    if(String(row.service_date)>=start)continue
    const activity=String(row.reservation_status||'').trim().toLowerCase()
    const confirmedOut=/^OUT(?:-[A-Z]{2,4})?$/i.test(String(row.service_type||'').trim())
    const pendingOut=['checkout','out/in'].includes(activity)&&!confirmedOut
    const condition=pendingOut?'Occupied':String(row.next_shift_condition||conditionForDay(row)||'').trim()
    // Occupied follows a reservation-free date only when checkout has not
    // been confirmed OUT. Other guest occupancy never leaks forward.
    if(condition && (pendingOut||!['occupied','ready for room check','final check','cleaning'].includes(condition.toLowerCase())))
      lastConditionByRoom.set(String(row.room_id),condition)
    else if(confirmedOut)lastConditionByRoom.delete(String(row.room_id))
  }

  for(const date of eachDate(start,end)){
    for(const room of rooms){
      const roomStays=stays.filter((stay:any)=>String(stay.room_id)===String(room.id))
      const arriving=roomStays.find((stay:any)=>stay.arrival_date===date)||null
      const departing=roomStays.find((stay:any)=>stay.checkout_date===date)||null
      const staying=roomStays.find((stay:any)=>stay.arrival_date<date && stay.checkout_date>date)||null
      let status='Vacant'
      if(arriving && departing && String(arriving.id)!==String(departing.id)) status='Out/In'
      else if(arriving) status='Arrival'
      else if(departing) status='Checkout'
      else if(staying) status='Stayover'
      const primary=arriving||staying||departing||null

      links.push({
        service_date:date,
        room_id:room.id,
        reservation_status:status,
        primary_reservation_id:primary?.id||null,
        arriving_reservation_id:arriving?.id||null,
        stay_reservation_id:staying?.id||null,
        departing_reservation_id:departing?.id||null,
        updated_at:new Date().toISOString()
      })

      if(!blocked.has(date+'|'+room.id)){
        const roomKey=date+'|'+room.id
        const current:any=currentByDay.get(roomKey)||{}
        const last=lastConditionByRoom.get(String(room.id))||''
        // Determine whether staff changed the operational activity since the
        // previous sync. Reservation links are PMS-owned; the daily activity can
        // be manually corrected independently (e.g. Arrival -> Stayover).
        const priorImportedStatus=previousLinksByDay.get(roomKey)
        const recordedStatus=String(current.reservation_status||'').trim()
        // Only an actual staff edit is an override. Legacy auto-seeded
        // Dirty rows have no editor; keeping them overrides later verified cleans.
        const staffActivityOverride=Boolean(recordedStatus)&&Boolean(current.updated_by)&&(
          priorImportedStatus!==undefined
            ? recordedStatus.toLowerCase()!==priorImportedStatus.trim().toLowerCase()
            : true
        )
        const effectiveStatus=staffActivityOverride?recordedStatus:status
        const noReservation=effectiveStatus==='Vacant'
        const staffCondition=conditionForDay(current)
        const outConfirmed=/^OUT(?:-[A-Z]{2,4})?$/i.test(String(current.service_type||'').trim())
        const onHold=String(current.strip_hold||'').toLowerCase().includes('hold')
        const awaitingOut=['checkout','out/in'].includes(effectiveStatus.toLowerCase())&&!outConfirmed&&!onHold
        const stayoverOccupied=effectiveStatus.toLowerCase()==='stayover'&&!onHold
        const carryCondition=noReservation&&!staffCondition&&!outConfirmed?last:''
        const condition=awaitingOut||stayoverOccupied?'Occupied':staffCondition||carryCondition
        // A verified clean retires the temporary Dirty activity. It must not
        // survive a reservation sync merely because the old daily row said Dirty.
        // Never override actual PMS Arrival, Checkout, Out/In or Stayover.
        const confirmedClean=['vacant (clean)','ready','ready for guest'].includes(condition.trim().toLowerCase()) &&
          (Boolean(current.complete)||Boolean(current.inspected)||Boolean(current.updated_by)||
            (noReservation&&!Boolean(current.updated_by)&&Boolean(last)&&
             ['vacant (clean)','ready','ready for guest'].includes(last.trim().toLowerCase())))
        const carryDirty=noReservation&&condition.toLowerCase()==='vacant (dirty)'&&!confirmedClean
        const nextStatus=status==='Vacant'&&confirmedClean&&effectiveStatus.toLowerCase()==='dirty'
          ?'Vacant':carryDirty?'Dirty':effectiveStatus
        const nextBreakfast=manualTags.has(roomKey)
          ? Boolean(manualTags.get(roomKey))
          : Boolean(arriving||staying) && (breakfastIncluded((arriving||staying)?.rate_plan) || morningBreakfastIncluded((arriving||staying)?.innkeeper_notes,addDay(date)))
        if(currentByDay.has(roomKey)){
          // Never UPSERT a partial daily row on conflict: omitted columns can
          // reset independently recorded operational state to NULL/defaults.
          // Only patch fields owned by this import; preserve ALL room condition,
          // cleaning, inspection, notes, assignments, tip and service fields.
          const patch:Record<string,unknown>={}
          if(recordedStatus!==nextStatus)patch.reservation_status=nextStatus
          // Legacy imports generated unconfirmed future Occupied placeholders.
          // Clearing only those lets the shared read path inherit the latest
          // manager-confirmed physical state without touching staff edits.
          if(date>ymdInHotelTz()&&isAutoOccupiedPlaceholder(current))patch.room_condition=null
          if(Boolean(current.breakfast_tag)!==nextBreakfast)patch.breakfast_tag=nextBreakfast
          if(Object.keys(patch).length){
            patch.updated_at=new Date().toISOString()
            existingRoomDayUpdates.push({date,roomId:String(room.id),patch})
          }
        }else{
          newRoomDays.push({
            service_date:date,room_id:room.id,reservation_status:nextStatus,
            breakfast_tag:nextBreakfast,
            ...(awaitingOut||stayoverOccupied ? {room_condition:'Occupied'} : {}),
            ...(carryDirty ? {service_type:'OUT'} : {}),
            updated_at:new Date().toISOString()
          })
        }
      }
      // A date can be rebuilt repeatedly. Only today's verified physical
      // condition may seed tomorrow; reservation arrivals/checkout take
      // precedence over the carry-forward display.
      const current:any=currentByDay.get(date+'|'+room.id)||{}
      const confirmedOut=/^OUT(?:-[A-Z]{2,4})?$/i.test(String(current.service_type||'').trim())
      const awaitingOut=['Checkout','Out/In'].includes(status)&&!confirmedOut
      const liveCondition=awaitingOut?'Occupied':String(current.next_shift_condition||conditionForDay(current)||
        (status==='Vacant'?lastConditionByRoom.get(String(room.id))||'':'')).trim()
      const carriedOccupied=status==='Vacant'&&liveCondition.toLowerCase()==='occupied'&&
        lastConditionByRoom.get(String(room.id))==='Occupied'&&!confirmedOut
      if(confirmedOut){
        if(liveCondition && !['occupied','ready for room check','final check','cleaning'].includes(liveCondition.toLowerCase()))
          lastConditionByRoom.set(String(room.id),liveCondition)
        else lastConditionByRoom.delete(String(room.id))
      }
      else if(awaitingOut||carriedOccupied||(liveCondition&& !['occupied','ready for room check','final check','cleaning'].includes(liveCondition.toLowerCase())))
        lastConditionByRoom.set(String(room.id),liveCondition)
      else if(status!=='Vacant')lastConditionByRoom.delete(String(room.id))
    }
  }

  if(links.length){
    const result=await admin.from('reservation_daily_links').upsert(links,{onConflict:'service_date,room_id'})
    if(result.error) throw new Error(result.error.message)
  }
  // Insert new dates only. If a staff member created a room day during sync,
  // ignore the conflict rather than overwrite their operational changes.
  for(let i=0;i<newRoomDays.length;i+=250){
    const result=await admin.from('housekeeping_daily_rooms')
      .upsert(newRoomDays.slice(i,i+250),{onConflict:'service_date,room_id',ignoreDuplicates:true})
    if(result.error)throw new Error(result.error.message)
  }
  // Existing days get narrow updates only; do not upsert the entire record.
  // Batch a limited number concurrently to avoid overloading Supabase.
  for(let i=0;i<existingRoomDayUpdates.length;i+=10){
    const results=await Promise.all(existingRoomDayUpdates.slice(i,i+10).map(async ({date,roomId,patch})=>{
      const result=await admin.from('housekeeping_daily_rooms')
        .update(patch).eq('service_date',date).eq('room_id',roomId)
      return result.error
    }))
    const failed=results.find(Boolean)
    if(failed)throw new Error(failed.message)
  }
}

async function syncPackages(admin:any,stays:any[],packages:any[]){
  const ids=stays.map(row=>row.id).filter(Boolean)
  if(!ids.length) return 0

  const clear=await admin.from('housekeeping_room_packages').delete().eq('source','reservation_sync').in('reservation_id',ids)
  if(clear.error) throw new Error(clear.error.message)

  const catalog=packages.map((pkg:any)=>({id:pkg.id,name:pkg.name,norm:normal(pkg.name)}))
  const inserts:any[]=[]

  for(const stay of stays){
    const raw=String(stay.products_raw||'')
    if(!raw.trim()) continue
    // PMS can concatenate multiple quantities without commas or line breaks:
    // "1×Chocolatier Board 1×Dozen Roses". Split at each quantity marker
    // before matching individual products to the catalog.
    const requested=raw.split(/;|\n|(?=\b\d+\s*[x×]\s*[A-Za-z])/).map(normal).filter(Boolean)
    for(const req of requested){
      // Only exact catalog matches are safe. A bundle such as
      // "Chocolate Dipped Strawberries & Prosecco" must NOT also match
      // the shorter "Chocolate dipped Strawberries" product.
      const match=catalog.find((pkg:any)=>pkg.norm===req)
      if(!match) continue
      inserts.push({
        service_date:stay.arrival_date,
        room_id:stay.room_id,
        package_id:match.id,
        source:'reservation_sync',
        reservation_id:stay.id
      })
    }
  }

  const unique=[...new Map<string,any>(
    inserts.map((row:any)=>[
      String(row.service_date)+'|'+String(row.room_id)+'|'+String(row.package_id),
      row
    ] as [string,any])
  ).values()]

  if(unique.length){
    const result=await admin
      .from('housekeeping_room_packages')
      .upsert(unique,{onConflict:'service_date,room_id,package_id',ignoreDuplicates:true})
    if(result.error) throw new Error(result.error.message)
  }

  return unique.length
}

// Reconcile by stable PMS order number first: copied table keys can change if a
// reservation moves rooms. Never infer a cancellation from a partial report.
async function missingFromReport(admin:any,rows:any[],start:string|null,end:string|null){
 if(!validDate(start)||!validDate(end)||start>end)return []
 const span=(Date.parse(end+'T12:00:00Z')-Date.parse(start+'T12:00:00Z'))/86400000
 if(span>120)return []
 const {data,error}=await admin.from('reservation_stays')
  .select('id,reservation_key,reservation_number,guest_name,arrival_date,checkout_date,room_id,rooms(name),possible_cancellation_at')
  .eq('active',true).gte('arrival_date',start).lte('arrival_date',end)
  .order('arrival_date').limit(1500)
 if(error)throw error
 const keys=new Set(rows.map(r=>String(r.reservationKey||'').trim()).filter(Boolean))
 const numbers=new Set(rows.map(r=>String(r.reservationNumber||'').trim()).filter(Boolean))
 return (data||[]).filter((r:any)=>!keys.has(String(r.reservation_key||'').trim())&&
  (!r.reservation_number||!numbers.has(String(r.reservation_number).trim())))
  .map((r:any)=>({id:r.id,reservationKey:r.reservation_key,reservationNumber:r.reservation_number,
   guestName:r.guest_name,arrivalDate:r.arrival_date,checkoutDate:r.checkout_date,
   roomName:Array.isArray(r.rooms)?r.rooms[0]?.name:r.rooms?.name,
   alreadyFlagged:Boolean(r.possible_cancellation_at)}))
}

export async function GET(req:NextRequest){
  const access=await getStaffAccess()
  if(!access) return NextResponse.json({error:'Unauthorized'},{status:401})
  if(!canSync(access)) return NextResponse.json({error:'Forbidden'},{status:403})

  const date=req.nextUrl.searchParams.get('date')
  if(!validDate(date)) return NextResponse.json({error:'Invalid date'},{status:400})

  const admin=createSupabaseAdmin()

  try{
    const [rooms,batchResult,verifyResult]=await Promise.all([
      loadRooms(admin),
      admin.from('reservation_import_batches').select('id,file_name,report_start_date,report_end_date,status,records_imported,created_at,committed_at').order('created_at',{ascending:false}).limit(8),
      admin.from('reservation_daily_verifications').select('*').eq('service_date',date).maybeSingle()
    ])

    if(batchResult.error) throw new Error(batchResult.error.message)
    if(verifyResult.error) throw new Error(verifyResult.error.message)

    return NextResponse.json({
      rooms,
      batches:batchResult.data||[],
      verification:verifyResult.data||null
    })
  }catch(error:any){
    return NextResponse.json({error:error?.message||'Could not load Reservation Sync.'},{status:500})
  }
}

export async function POST(req:NextRequest){
  const access=await getStaffAccess()
  if(!access) return NextResponse.json({error:'Unauthorized'},{status:401})
  if(!canSync(access)) return NextResponse.json({error:'Forbidden'},{status:403})

  const body=await req.json().catch(()=>null)
  const admin=createSupabaseAdmin()

  try{
    if(body?.action==='previewStructured'){
      const incoming=Array.isArray(body.reservations)?body.reservations:[]
      if(!incoming.length) return NextResponse.json({error:'No reservation rows were received from the PMS report.'},{status:400})
      const rooms=await loadRooms(admin)
      const roomIdByName=new Map<string,string>(rooms.map((room:any)=>[String(room.name),String(room.id)] as [string,string]))
      const reservations=incoming.map((row:any)=>({
        ...row,
        phone:String(row.phone||'').replace(/\D/g,'').slice(-10)||null,
        reservationKey:String(row.reservationKey||''),
        reservationNumber:row.reservationNumber?String(row.reservationNumber):null,
        guestName:String(row.guestName||'').trim(),
        accompanyingGuest:Object.prototype.hasOwnProperty.call(row,'accompanyingGuest')?(String(row.accompanyingGuest||'').trim()||null):accompanyingGuestFromReport(String(row.rawText||''),String(row.guestName||'')),
        doorCode:String(row.doorCode||'').replace(/\D/g,'').slice(-4)||null,
        arrivalDate:validDate(row.arrivalDate)?row.arrivalDate:null,
        checkoutDate:validDate(row.checkoutDate)?row.checkoutDate:null,
        roomName:rooms.find((room:any)=>String(room.name)===String(row.roomName))?.name||row.roomName||null,
        occupancy:Number(row.occupancy)||null,
        ratePlan:row.ratePlan?String(row.ratePlan).trim():null,
        checkInTime:row.checkInTime?String(row.checkInTime).trim():null,
        productsRaw:row.productsRaw?String(row.productsRaw).trim():null,
        dietaryRestrictions:row.dietaryRestrictions?String(row.dietaryRestrictions).trim():null,
        referralSource:row.referralSource?String(row.referralSource).trim():null,
        reasonForVisit:row.reasonForVisit?String(row.reasonForVisit).trim():null,
        guestComments:row.guestComments?String(row.guestComments).trim():null,
        innkeeperNotes:row.innkeeperNotes?String(row.innkeeperNotes).trim():null,
        sourcePage:0,
        rawText:String(row.rawText||''),
        confidence:100,
        warnings:Array.isArray(row.warnings)?row.warnings:[],
        needsReview:Boolean(row.needsReview)
      }))

      const keys=reservations.map((row:any)=>row.reservationKey).filter(Boolean)
      let existing:any[]=[]
      if(keys.length){
        const existingResult=await admin.from('reservation_stays')
          .select('reservation_key,room_id,guest_name,accompanying_guest,door_code,arrival_date,checkout_date,occupancy,rate_plan,check_in_time,products_raw,dietary_restrictions,referral_source,reason_for_visit,guest_comments,innkeeper_notes')
          .in('reservation_key',keys)
        if(existingResult.error) throw new Error(existingResult.error.message)
        existing=existingResult.data||[]
      }

      const oldByKey=new Map<string,any>(existing.map((row:any)=>[String(row.reservation_key),row] as [string,any]))
      const tracked:any={guestName:'guest_name',accompanyingGuest:'accompanying_guest',doorCode:'door_code',arrivalDate:'arrival_date',checkoutDate:'checkout_date',occupancy:'occupancy',ratePlan:'rate_plan',checkInTime:'check_in_time',productsRaw:'products_raw',dietaryRestrictions:'dietary_restrictions',referralSource:'referral_source',reasonForVisit:'reason_for_visit',guestComments:'guest_comments',innkeeperNotes:'innkeeper_notes'}

      const compared=reservations.map((row:any)=>{
        const old:any=oldByKey.get(row.reservationKey)
        const changedFields:any={}
        if(old){
          for(const key of Object.keys(tracked)){
            const before=old[tracked[key]]??null
            const after=row[key]??null
            if(String(before??'')!==String(after??'')) changedFields[key]={before,after}
          }
          const beforeRoom=String(old.room_id||'')
          const afterRoom=row.roomName?String(roomIdByName.get(String(row.roomName))||''):''
          if(beforeRoom!==afterRoom) changedFields.roomName={before:beforeRoom,after:afterRoom}
        }
        return {...row,changeType:!old?'new':Object.keys(changedFields).length?'updated':'unchanged',changedFields,include:!row.needsReview}
      })

      const start=validDate(body.reportStartDate)?body.reportStartDate:null
      const end=validDate(body.reportEndDate)?body.reportEndDate:null
      const exactScope=Boolean(start&&end&&start<=end)
      const warnings=[]
      const reviewCount=compared.filter((row:any)=>row.needsReview).length
      if(reviewCount) warnings.push(String(reviewCount)+' reservation'+(reviewCount===1?'':'s')+' need review before import.')
      if(!exactScope)warnings.push('Could not read the report Selection criteria dates. Missing-reservation cancellation checks are disabled for this import. Copy the full PMS Arrival Report including its date header.')

      const missing=exactScope?await missingFromReport(admin,compared,start,end):[]
      return NextResponse.json({reportStartDate:start,reportEndDate:end,exactReportScope:exactScope,warnings,reservations:compared,missing})
    }
    if(body?.action==='preview'){
      const pages=Array.isArray(body.pages)?body.pages.map(String):[]
      if(!pages.length) return NextResponse.json({error:'No report pages were received.'},{status:400})

      const rooms=await loadRooms(admin)
      const roomNames=rooms.map((room:any)=>String(room.name))
      const parsed=parseArrivalReportPages(pages,roomNames)
      const keys=parsed.reservations.map((row:any)=>row.reservationKey)
      let existing:any[]=[]

      if(keys.length){
        const existingResult=await admin.from('reservation_stays')
          .select('reservation_key,room_id,guest_name,accompanying_guest,door_code,arrival_date,checkout_date,occupancy,rate_plan,check_in_time,products_raw,dietary_restrictions,referral_source,reason_for_visit,guest_comments,innkeeper_notes')
          .in('reservation_key',keys)
        if(existingResult.error) throw new Error(existingResult.error.message)
        existing=existingResult.data||[]
      }

      const oldByKey=new Map<string,any>(existing.map((row:any)=>[String(row.reservation_key),row] as [string,any]))
      const roomIdByName=new Map<string,string>(rooms.map((room:any)=>[String(room.name),String(room.id)] as [string,string]))
      const tracked:any={
        guestName:'guest_name',accompanyingGuest:'accompanying_guest',doorCode:'door_code',arrivalDate:'arrival_date',checkoutDate:'checkout_date',
        occupancy:'occupancy',ratePlan:'rate_plan',checkInTime:'check_in_time',productsRaw:'products_raw',
        dietaryRestrictions:'dietary_restrictions',referralSource:'referral_source',reasonForVisit:'reason_for_visit',
        guestComments:'guest_comments',innkeeperNotes:'innkeeper_notes'
      }

      const reservations=parsed.reservations.map((row:any)=>{
        const old:any=oldByKey.get(row.reservationKey)
        const changedFields:any={}
        if(old){
          for(const key of Object.keys(tracked)){
            const before=old[tracked[key]]??null
            const after=row[key]??null
            if(String(before??'')!==String(after??'')) changedFields[key]={before,after}
          }
          const beforeRoom=String(old.room_id||'')
          const afterRoom=row.roomName?String(roomIdByName.get(row.roomName)||''):''
          if(beforeRoom!==afterRoom) changedFields.roomName={before:beforeRoom,after:afterRoom}
        }

        return {
          ...row,
          changeType:!old?'new':Object.keys(changedFields).length?'updated':'unchanged',
          changedFields,
          include:!row.needsReview
        }
      })

      const comparisonStart=validDate(parsed.reportStartDate)?parsed.reportStartDate:null
      const comparisonEnd=validDate(parsed.reportEndDate)?parsed.reportEndDate:null
      const exactScope=Boolean(comparisonStart&&comparisonEnd&&comparisonStart<=comparisonEnd)
      return NextResponse.json({
        reportStartDate:comparisonStart,
        reportEndDate:comparisonEnd,
        exactReportScope:exactScope,
        warnings:exactScope?parsed.warnings:[...parsed.warnings,'Could not read the report Selection criteria dates. Missing-reservation cancellation checks are disabled for this import.'],
        reservations,
        missing:exactScope?await missingFromReport(admin,reservations,comparisonStart,comparisonEnd):[]
      })
    }

    if(body?.action==='verify'){
      if(!validDate(body.serviceDate)) return NextResponse.json({error:'Invalid date'},{status:400})
      const result=await admin.from('reservation_daily_verifications').upsert({
        service_date:body.serviceDate,
        verified_by:access.userId,
        verified_at:new Date().toISOString()
      },{onConflict:'service_date'})
      if(result.error) throw new Error(result.error.message)
      return NextResponse.json({ok:true})
    }

    if(body?.action==='commit'){
      const [rooms,packages]=await Promise.all([loadRooms(admin),loadPackages(admin)])
      const roomNames=rooms.map((room:any)=>String(room.name))
      const rawRows=Array.isArray(body.reservations)?body.reservations.filter((row:any)=>row.include):[]
      if(!rawRows.length) return NextResponse.json({error:'No reservations are selected.'},{status:400})

      const rows=rawRows.map((row:any)=>normalizeEditedReservation(row,roomNames))
      const invalid=rows.filter(row=>row.needsReview)
      if(invalid.length) return NextResponse.json({error:'Some selected rows still need correction.',invalid},{status:400})

      const starts=rows.map(row=>String(row.arrivalDate)).sort()
      const ends=rows.map(row=>String(row.checkoutDate)).sort()
      const start=validDate(body.reportStartDate)?body.reportStartDate:starts[0]
      const reportEnd=validDate(body.reportEndDate)?body.reportEndDate:ends[ends.length-1]
      const end=ends[ends.length-1]>reportEnd?ends[ends.length-1]:reportEnd
      const now=new Date().toISOString()

      const batchResult=await admin.from('reservation_import_batches').insert({
        file_name:String(body.fileName||'Arrival Report.pdf'),
        report_start_date:start,
        report_end_date:reportEnd,
        status:'previewed',
        records_detected:Array.isArray(body.reservations)?body.reservations.length:rows.length,
        records_imported:0,
        warning_count:Number(body.warningCount||0),
        warnings:Array.isArray(body.warnings)?body.warnings:[],
        imported_by:access.userId
      }).select('*').single()
      if(batchResult.error) throw new Error(batchResult.error.message)
      const batch=batchResult.data

      const roomIdByName=new Map<string,string>(rooms.map((room:any)=>[String(room.name),String(room.id)] as [string,string]))
      const payloads=rows.map(row=>({
        reservation_key:row.reservationKey,
        reservation_number:row.reservationNumber,
        guest_name:row.guestName,
        accompanying_guest:row.accompanyingGuest,
        guest_phone:row.phone,
        door_code:row.doorCode,
        arrival_date:row.arrivalDate,
        checkout_date:row.checkoutDate,
        room_id:roomIdByName.get(String(row.roomName))||null,
        occupancy:row.occupancy,
        rate_plan:row.ratePlan,
        check_in_time:row.checkInTime,
        products_raw:row.productsRaw,
        dietary_restrictions:row.dietaryRestrictions,
        referral_source:row.referralSource,
        reason_for_visit:row.reasonForVisit,
        guest_comments:row.guestComments,
        innkeeper_notes:row.innkeeperNotes,
        source_page:row.sourcePage,
        raw_text:row.rawText,
        parser_confidence:row.confidence,
        needs_review:false,
        active:true,
        last_import_batch_id:batch.id,
        last_seen_at:now,
        possible_cancellation_at:null,
        possible_cancellation_batch_id:null,
        updated_at:now
      }))

      // PMS order numbers are stable even when a guest switches rooms. Copied
      // reports can include the room in reservation_key; reuse the original
      // saved key for a unique matching PMS order to update in place rather
      // than creating duplicate stays or a false cancellation.
      const numbers=[...new Set(payloads.map((p:any)=>String(p.reservation_number||'').trim()).filter(Boolean))]
      if(numbers.length){
        const {data:matchingNumbers,error:numberError}=await admin.from('reservation_stays')
          .select('reservation_key,reservation_number').in('reservation_number',numbers)
        if(numberError)throw numberError
        const byNumber=new Map<string,any[]>()
        for(const prior of matchingNumbers||[]){
          const n=String(prior.reservation_number||'').trim()
          byNumber.set(n,[...(byNumber.get(n)||[]),prior])
        }
        for(const payload of payloads){
          const prior=byNumber.get(String(payload.reservation_number||'').trim())||[]
          if(prior.length===1)payload.reservation_key=prior[0].reservation_key
        }
      }

      // Preserve manual staff changes across recurring PMS imports.
      const incomingKeys=payloads.map((p:any)=>p.reservation_key).filter(Boolean)
      if(incomingKeys.length){
        const {data:prior,error:priorError}=await admin.from('reservation_stays').select('id,reservation_key').in('reservation_key',incomingKeys)
        if(priorError)throw new Error(priorError.message)
        const priorByKey=new Map((prior||[]).map((p:any)=>[p.reservation_key,p.id]))
        const ids=(prior||[]).map((p:any)=>p.id)
        if(ids.length){
          const {data:overrides,error:overrideError}=await admin.from('reservation_staff_overrides').select('reservation_id,fields').in('reservation_id',ids)
          if(overrideError)throw new Error(overrideError.message)
          const map=new Map((overrides||[]).map((v:any)=>[String(v.reservation_id),v.fields||{}]))
          for(const p of payloads){
            const saved=map.get(String(priorByKey.get(p.reservation_key)))
            if(saved&&typeof saved==='object')for(const field of Object.keys(saved)){
              if(Object.prototype.hasOwnProperty.call(p,field))(p as any)[field]=saved[field]
            }
          }
        }
      }

      // A missing reservation is only suspect after the manager confirms that
      // the uploaded PMS report covers the complete date interval.
      const exactScope=body.exactReportScope===true&&validDate(body.reportStartDate)&&validDate(body.reportEndDate)&&body.reportStartDate<=body.reportEndDate
      const completeCoverage=body.confirmCompleteCoverage===true&&exactScope
      // Reconcile against every booking the PMS actually reported, including
      // rows the manager excluded from this particular import.
      const reportRows=Array.isArray(body.reservations)?body.reservations:rows
      const candidates=completeCoverage?await missingFromReport(admin,reportRows,start,reportEnd):[]
      const saveResult=await admin.from('reservation_stays').upsert(payloads,{onConflict:'reservation_key'}).select('*')
      if(saveResult.error) throw new Error(saveResult.error.message)
      const saved=saveResult.data||[]
      if(candidates.length){
        const ids=candidates.map((r:any)=>r.id)
        const {error:flagError}=await admin.from('reservation_stays').update({
          possible_cancellation_at:now,possible_cancellation_batch_id:batch.id
        }).in('id',ids).eq('active',true)
        if(flagError)throw flagError
      }

      await rebuildDaily(admin,start,end,rooms)
      // Removed reservations stay inactive even when the same PMS report is imported.
      // Do not restore their imported package tags.
      const packageCount=await syncPackages(admin,saved.filter((stay:any)=>stay.active),packages)

      const finishResult=await admin.from('reservation_import_batches').update({
        status:'committed',
        records_imported:saved.length,
        committed_at:now,
        updated_at:now
      }).eq('id',batch.id)
      if(finishResult.error) throw new Error(finishResult.error.message)

      return NextResponse.json({ok:true,imported:saved.length,start,end,packageCount,batchId:batch.id,possibleCancellations:candidates.length,coverageConfirmed:completeCoverage})
    }

    return NextResponse.json({error:'Unknown action'},{status:400})
  }catch(error:any){
    return NextResponse.json({error:error?.message||'Reservation Sync failed.'},{status:500})
  }
}
