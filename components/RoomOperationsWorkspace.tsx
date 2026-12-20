'use client'
import LateCheckoutBadge from '@/components/LateCheckoutBadge'
import {parseArrivalClock,arrivalNoteTime} from '@/lib/room-guest-privacy'
import {useEffect,useMemo,useState,useTransition} from 'react'
import {useRouter} from 'next/navigation'
import Link from 'next/link'
import { derivedLiveCondition, roomServiceTask } from '@/lib/room-state'
import {CalendarDays,ChevronRight,Search,SlidersHorizontal,X} from 'lucide-react'
import type ReservationsBoard from '@/components/ReservationsBoard'
import OpsRoomHub from '@/components/OpsRoomHub'
import ReservationCalendar from '@/components/ReservationCalendar'
import { NON_DESKTOP_WORKSPACE_MEDIA } from '@/lib/layout-breakpoints'

type ReservationRow=Parameters<typeof ReservationsBoard>[0]['rows'][number]
type Category='Blocked'|'all'|'Arrival'|'Stayover'|'Checkout'|'Out/In'|'Vacant'
type CorrectionNote={id:string;kind:'found'|'fixed';note:string;at:string}
type OpsRow=ReservationRow&{nameOnly?:boolean;hasArrived?:boolean;turnover?:boolean;departureLabel?:string;expectedArrivalTime?:string|null;cleanOrder?:number|null;tubCleanDue?:boolean;tubCleanCompleted?:boolean;tubAssignedTo?:string}
function reservationType(row:ReservationRow){
 const value=String(row.operationalStatus||row.status||'').toLowerCase()
 if(value.includes('out/in'))return 'Out/In'
 if(value.includes('checkout'))return 'Checkout'
 if(value.includes('stayover'))return 'Stayover'
 if(value.includes('arrival'))return 'Arrival'
 return row.operationalStatus||row.status||'Vacant'
}
function roomOutLabel(row:ReservationRow){
 const match=/^OUT(?:-([A-Z]{2,4}))?$/i.exec(String(row.serviceType||'').trim())
 return match?'OUT'+(match[1]?'·'+match[1].toUpperCase():''):''
}
function roomCondition(row:ReservationRow){
 // Live condition is a derived fact, not an indication that someone manually
 // confirmed the status. A missing condition never overrides an active stay.
 const status=reservationType(row)
 const derived=derivedLiveCondition({
  reservationStatus:status,
  serviceType:row.serviceType,
  stripHold:row.stripHold,
  roomCondition:row.roomCondition,
  complete:row.complete,
  inspected:row.inspected,
  checkIssueOpen:row.checkIssueOpen,
  haSignedBy:row.haChecked?'ha':null,
  fohSignedBy:row.fohChecked?'foh':null
 })
 if((row as OpsRow).departureLabel&&derived==='Vacant (Clean)'&&row.complete&&row.inspected&&!row.checkIssueOpen)return 'Room Ready'
 return derived||'Not recorded'
}
function activeGuest(row:ReservationRow,day:string){
 const options=[row.arriving,row.staying,row.primary]
 return options.find(stay=>{
  if(!stay)return false
  const s=stay as {arrival_date?:string|null;checkout_date?:string|null}
  return Boolean(s.arrival_date&&s.checkout_date&&day>=s.arrival_date&&day<s.checkout_date)
 })||null
}
function arrivalTime(row:OpsRow,guest:ReturnType<typeof activeGuest>){
 const expected=parseArrivalClock(row.expectedArrivalTime)
 const checkIn=parseArrivalClock(guest?.check_in_time)
 // Arrival notes override all, explicit room times override imported booking times,
 // and a manager-edited guest time beats an old default 4pm.
 const staffCheckIn=guest?.checkInTimeManuallyEdited?checkIn:null
 const time=staffCheckIn||arrivalNoteTime(guest)||((expected&&expected!=='4pm')?expected:null)||checkIn||expected||'4pm'
 return time
}
function arrivalServiceLabel(type:string,row:OpsRow,guest:ReturnType<typeof activeGuest>){
 return type==='Arrival'||type==='Out/In'?type+' ('+arrivalTime(row,guest)+')':type
}
function housekeepingGuest(type:string,row:OpsRow,guest:ReturnType<typeof activeGuest>,condition:string){
 const out=Boolean(roomOutLabel(row))
 if(type==='Checkout'&&row.departureLabel)return row.departureLabel
 if(type==='Stayover')return out?'—':'Yes'
 if(type==='Checkout')return !out&&condition==='Occupied'?'Yes':'—'
 if(type==='Arrival'||type==='Out/In'){
  if(row.hasArrived||condition==='Occupied'&&!out)return 'Yes'
  return 'Arriving at '+arrivalTime(row,guest)
 }
 return condition==='Occupied'?'Yes':'—'
}
function shiftDate(day:string,days:number){
 const date=new Date(day+'T12:00:00Z')
 date.setUTCDate(date.getUTCDate()+days)
 return date.toISOString().slice(0,10)
}
function hasUnassignedService(row:ReservationRow){
 const task=roomServiceTask({
  reservationStatus:row.operationalStatus||row.status,
  serviceType:row.serviceType,
  roomCondition:row.roomCondition,
  stripHold:row.stripHold
 })
 return (task==='full'||task==='refresh')&&!row.complete&&!row.assignedTo?.trim()
}
function conditionTone(condition:string){
 const value=condition.toLowerCase()
 if(/dirty|issue|blocked/.test(value))return 'warning'
 if(/cleaning|in progress/.test(value))return 'cleaning'
 if(/ready|vacant \(clean\)/.test(value))return 'ready'
 if(/occupied/.test(value))return 'occupied'
 return 'neutral'
}
export default function RoomOperationsWorkspace({serviceDate,todayDate,rows,canManageRooms,embeddedCards=false,occupancyOnly=false}:{occupancyOnly?:boolean;serviceDate:string;todayDate:string;rows:ReservationRow[];canEdit?:boolean;canManageRooms:boolean;embeddedCards?:boolean}){
 const router=useRouter()
 const [isChangingDate,startDateTransition]=useTransition()
 const [dateInput,setDateInput]=useState(serviceDate)
 const [dayAction,setDayAction]=useState<'reset_eod'|'clear_assignments'|''>('')
 const [dayActionError,setDayActionError]=useState('')
 const [dayActionMessage,setDayActionMessage]=useState('')
 const [selected,setSelected]=useState<{roomId:string;reservationId?:string;view?:'room'|'guest'|'log';action?:string;editor?:'room_notes'|'packages'|'inspection'|'tub_assignee'}|null>(null)
 const [category,setCategory]=useState<Category>('all')
 const [showFilters,setShowFilters]=useState(false)
 const [query,setQuery]=useState('')
 const [conditionsOnly,setConditionsOnly]=useState(false)
 const [boardView,setBoardView]=useState<'rooms'|'calendar'>('rooms')
 const [displayMode,setDisplayMode]=useState<'table'|'cards'>('cards')
 const effectiveDisplayMode=embeddedCards?'cards':displayMode
 const [isCompact,setIsCompact]=useState(false)
 useEffect(()=>{
  if(embeddedCards)return
  const media=window.matchMedia(NON_DESKTOP_WORKSPACE_MEDIA)
  const sync=()=>{
   const compact=media.matches
   setIsCompact(compact)
   try{
    // Separate preferences prevent choosing Table on desktop from overriding the mobile default.
    const saved=window.localStorage.getItem(compact?'ths-room-ops-view-mobile':'ths-room-ops-view-desktop')
     ||(!compact?window.localStorage.getItem('ths-room-ops-view'):null)
    setDisplayMode(saved==='table'||saved==='cards'?saved:(compact?'cards':'table'))
   }catch{
    setDisplayMode(compact?'cards':'table')
   }
  }
  sync()
  media.addEventListener('change',sync)
  return()=>media.removeEventListener('change',sync)
 },[embeddedCards])
 function chooseDisplayMode(mode:'table'|'cards'){
  setDisplayMode(mode)
  try{window.localStorage.setItem(isCompact?'ths-room-ops-view-mobile':'ths-room-ops-view-desktop',mode)}catch{}
 }

 const [packageNamesByRoom,setPackageNamesByRoom]=useState<Record<string,string[]>>({})
 const [correctionNotes,setCorrectionNotes]=useState<Record<string,CorrectionNote[]>>({})
 const [correctionNotesError,setCorrectionNotesError]=useState(false)
 useEffect(()=>{
  let active=true
  setCorrectionNotes({})
  setCorrectionNotesError(false)
  const load=async()=>{
   try{
    const response=await fetch('/api/ops/room-corrections?date='+encodeURIComponent(serviceDate),{cache:'no-store'})
    if(!response.ok)throw new Error('Failed to load corrections')
    const data=await response.json()
    if(active){setCorrectionNotes(data.notesByRoom||{});setCorrectionNotesError(false)}
   }catch{if(active)setCorrectionNotesError(true)}
  }
  void load()
  window.addEventListener('ths:live-data-refresh',load)
  return()=>{active=false;window.removeEventListener('ths:live-data-refresh',load)}
 },[serviceDate])
 const [inspectionSigns,setInspectionSigns]=useState<Record<string,{inspected:boolean;signed:boolean;initials:string}>>({})
 const [inspectionSigning,setInspectionSigning]=useState<string|null>(null)
 const [inspectionError,setInspectionError]=useState('')
 useEffect(()=>{
  let active=true
  const load=()=>fetch('/api/ops/inspection-signoff?date='+encodeURIComponent(serviceDate),{cache:'no-store'})
   .then(r=>r.ok?r.json():Promise.reject()).then(v=>{if(active)setInspectionSigns(v.rooms||{})}).catch(()=>{})
  void load()
  window.addEventListener('ths:live-data-refresh',load)
  return()=>{active=false;window.removeEventListener('ths:live-data-refresh',load)}
 },[serviceDate])
 async function signInspection(event:React.MouseEvent|React.KeyboardEvent,roomId:string){
  event.stopPropagation()
  if(inspectionSigning)return
  setInspectionSigning(roomId);setInspectionError('')
  try{
   const response=await fetch('/api/ops/inspection-signoff',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({date:serviceDate,roomId})})
   const body=await response.json()
   if(!response.ok)throw new Error(body.error||'Could not sign off')
   window.dispatchEvent(new CustomEvent('ths:live-data-refresh'))
  }catch(error:any){setInspectionError(String(error?.message||error))}
  finally{setInspectionSigning(null)}
 }

 const [liveRows,setLiveRows]=useState<OpsRow[]>(rows)
 const [blanketEligible,setBlanketEligible]=useState<string[]>([])
 const [blanketStatus,setBlanketStatus]=useState<Record<string,{changedAt:string;changedBy:string;changedByName?:string}>>({})
 const [blanketWeekStart,setBlanketWeekStart]=useState('')
 const [blanketError,setBlanketError]=useState('')
 useEffect(()=>{setLiveRows(rows)},[rows])
 useEffect(()=>{
  let active=true
  const refresh=async()=>{
   try{
    const response=await fetch('/api/housekeeping/blankets?date='+encodeURIComponent(serviceDate),{cache:'no-store'})
    const result=await response.json().catch(()=>({}))
    if(!response.ok)throw new Error(result.error||'Unable to load weekly blanket changes')
    if(active){setBlanketEligible(result.eligibleRoomIds||[]);setBlanketStatus(result.rooms||{});setBlanketWeekStart(result.weekStart||'');setBlanketError('')}
   }catch(error:any){if(active){setBlanketError(error?.message||'Unable to load weekly blanket changes');setBlanketEligible([]);setBlanketStatus({})}}
  }
  setBlanketEligible([]);setBlanketStatus({});setBlanketWeekStart('')
  void refresh()
  window.addEventListener('ths:live-data-refresh',refresh)
  return()=>{active=false;window.removeEventListener('ths:live-data-refresh',refresh)}
 },[serviceDate])
 useEffect(()=>{
  let active=true
  setPackageNamesByRoom({})
  const load=()=>fetch('/api/ops/room-packages?date='+encodeURIComponent(serviceDate),{cache:'no-store'})
   .then(r=>r.ok?r.json():Promise.reject()).then(data=>{if(active)setPackageNamesByRoom(data.packagesByRoom||{})}).catch(()=>{if(active)setPackageNamesByRoom({})})
  void load()
  window.addEventListener('ths:live-data-refresh',load)
  return()=>{active=false;window.removeEventListener('ths:live-data-refresh',load)}
 },[serviceDate])

 useEffect(()=>{setDateInput(serviceDate)},[serviceDate])
 async function updateRoomDay(action:'reset_eod'|'clear_assignments'){
  if(!canManageRooms||dayAction)return
  const isReset=action==='reset_eod'
  const previous=shiftDate(serviceDate,-1)
  const description=isReset
   ?'Reset room service/activity and live conditions for '+serviceDate+' from '+previous+' EOD? Current guest reservations, OUT/tip initials, notes, holds and recorded inspections will be preserved. Current-day checkouts still await OUT.'
   :'Clear room-cleaning housekeeper assignments and clean order for '+serviceDate+'? Room status, notes, OUT/tips, and guest records will remain unchanged.'
  if(!window.confirm(description))return
  setDayAction(action);setDayActionError('');setDayActionMessage('')
  try{
   const response=await fetch('/api/ops/day-reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({date:serviceDate,action})})
   const payload=await response.json().catch(()=>({}))
   if(!response.ok)throw new Error(payload.error||'Unable to update day')
   setDayActionMessage((isReset?'Reset ':'Cleared ')+payload.updated+' room'+(payload.updated===1?'':'s')+' for '+serviceDate+'.')
   window.dispatchEvent(new CustomEvent('ths:live-data-refresh'))
   router.refresh()
  }catch(error:any){setDayActionError(error?.message||'Unable to update room day')}
  finally{setDayAction('')}
 }
 function chooseDate(date:string){
  if(!/^20\d{2}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date+'T12:00:00Z')))return
  setDateInput(date)
  if(date===serviceDate)return
  setSelected(null)
  setDayActionMessage('');setDayActionError('')
  startDateTransition(()=>router.replace('/reservations?date='+encodeURIComponent(date),{scroll:false}))
 }
 useEffect(()=>{
  let active=true
  const refresh=async()=>{
   if(document.visibilityState==='hidden')return
   try{
    const response=await fetch('/api/reservations/live-rooms?date='+encodeURIComponent(serviceDate),{cache:'no-store'})
    if(!response.ok)return
    const result=await response.json()
    if(active&&Array.isArray(result.rooms)){
     setLiveRows(previous=>{
      const updates=new Map<string,Partial<OpsRow>>(result.rooms.map((room:OpsRow)=>[room.roomId,room]))
      // Guest edits are stored separately from room state. Merge them without remounting the table or popup.
      const latestStays=new Map<string,NonNullable<OpsRow['arriving']>>(
       (Array.isArray(result.stays)?result.stays:[]).map((stay:NonNullable<OpsRow['arriving']>)=>[String(stay.id||''),stay])
      )
      const updateStay=(stay:OpsRow['arriving'])=>stay&&latestStays.has(String(stay.id||''))?{...stay,...latestStays.get(String(stay.id||''))}:stay
      return previous.map(row=>({...row,...(updates.get(row.roomId)||{}),
       primary:updateStay(row.primary),arriving:updateStay(updates.get(row.roomId)?.arriving||row.arriving),staying:updateStay(row.staying),departing:updateStay(row.departing)
      }))
     })
    }
   }catch{}
  }
  window.addEventListener('ths:live-data-refresh',refresh)
  void refresh()
  return()=>{active=false;window.removeEventListener('ths:live-data-refresh',refresh)}
 },[serviceDate])
 const counts=useMemo(()=>{
  const count=(type:Category)=>liveRows.filter(row=>!row.nameOnly&&reservationType(row)===type).length
  return {all:liveRows.length,Arrival:count('Arrival')+count('Out/In'),Stayover:count('Stayover'),Checkout:count('Checkout'),'Out/In':count('Out/In'),Blocked:count('Blocked'),Vacant:count('Vacant')}
 },[liveRows])
 const filtered=useMemo(()=>liveRows.filter(row=>{
  if(row.nameOnly)return category==='all'&&!conditionsOnly&&[row.roomName,row.assignedTo||'',row.roomNotes||''].some(v=>v.toLowerCase().includes(query.trim().toLowerCase()))
  if(category!=='all'&&!(category==='Arrival'?['Arrival','Out/In'].includes(reservationType(row)):reservationType(row)===category))return false
  if(conditionsOnly&&!/dirty|issue|blocked|not confirmed/i.test(roomCondition(row))&&!row.checkIssueOpen&&!hasUnassignedService(row))return false
  const guest=activeGuest(row,serviceDate)?.guest_name||''
  return !query.trim()||[row.roomName,guest,row.roomNotes||'',row.assignedTo||'',...(correctionNotes[row.roomId]||[]).map(note=>note.note)].some(value=>String(value).toLowerCase().includes(query.trim().toLowerCase()))
 }),[liveRows,category,conditionsOnly,query,serviceDate,correctionNotes])
 const outlineRoom=(row:OpsRow)=>occupancyOnly&&Boolean(!row.nameOnly||row.assignedTo?.trim()||row.roomNotes?.trim()||row.departureLabel||row.turnover)
 const eligibleRows=liveRows.filter(row=>!row.nameOnly&&blanketEligible.includes(row.roomId))
 return <div className={'ths-unified-operations ths-operations-simplified'+(isChangingDate?' is-date-loading':'')}>
   {!occupancyOnly&&!embeddedCards&&<div role="tablist" aria-label="Room boards" style={{display:'flex',gap:6,marginBottom:14}}><button type="button" role="tab" aria-selected={boardView==='rooms'} onClick={()=>setBoardView('rooms')} style={{padding:'9px 16px',borderRadius:10,border:'1px solid #d6e4e8',background:boardView==='rooms'?'#dcefeb':'#fff',fontWeight:700,cursor:'pointer'}}>Rooms & guests</button><button type="button" role="tab" aria-selected={boardView==='calendar'} onClick={()=>setBoardView('calendar')} style={{padding:'9px 16px',borderRadius:10,border:'1px solid #d6e4e8',background:boardView==='calendar'?'#dcefeb':'#fff',fontWeight:700,cursor:'pointer'}}>Reservation calendar</button></div>}
   {!occupancyOnly&&boardView==='calendar'&&!embeddedCards?<ReservationCalendar serviceDate={serviceDate}/>:<>
   {!embeddedCards&&<>
   <div className="ths-calendar-date ths-room-operations-date" aria-label="Choose room operations date">
    <CalendarDays size={18} aria-hidden="true"/>
    <input aria-label="Room operations date" type="date" value={dateInput} disabled={isChangingDate} onChange={event=>chooseDate(event.target.value)}/>
    <div className="ths-calendar-shortcuts" role="group" aria-label="Navigate dates">
     <button type="button" disabled={isChangingDate} onClick={()=>chooseDate(shiftDate(serviceDate,-1))}>Previous day</button>
     <button type="button" disabled={isChangingDate} aria-pressed={serviceDate===todayDate} onClick={()=>chooseDate(todayDate)}>Today</button>
     <button type="button" disabled={isChangingDate} onClick={()=>chooseDate(shiftDate(serviceDate,1))}>Next day</button>
    </div>
    {isChangingDate&&<span className="ths-room-operations-date-loading" role="status">Updating rooms…</span>}
   </div>
   <div className="ths-ops-day-toolbar">
    <div className="ths-ops-day-toolbar-buttons" role="group" aria-label="Room day actions and filters">
     {canManageRooms&&<>
      <button type="button" className="ths-ops-day-toolbar-button" disabled={!!dayAction||isChangingDate}
       aria-label="Reset from previous EOD" title="Reset from previous EOD" onClick={()=>void updateRoomDay('reset_eod')}>
       {dayAction==='reset_eod'?'Resetting…':'Reset EOD'}
      </button>
      <button type="button" className="ths-ops-day-toolbar-button" disabled={!!dayAction||isChangingDate}
       aria-label="Clear housekeeper assignments" title="Clear housekeeper assignments" onClick={()=>void updateRoomDay('clear_assignments')}>
       {dayAction==='clear_assignments'?'Clearing…':'Clear HSK'}
      </button>
     </>}
     <button type="button" className={'ths-ops-day-toolbar-button'+(showFilters||category!=='all'?' active':'')}
      aria-expanded={showFilters} aria-controls="room-operations-filters"
      aria-label={category==='all'?'Filter rooms':'Filter rooms, '+(category==='Arrival'?'Arrivals':category)+' selected'}
      onClick={()=>setShowFilters(v=>!v)}>
      <SlidersHorizontal size={15}/> Filter
     </button>
    </div>
    {(dayActionMessage||dayActionError)&&<div className="ths-ops-day-toolbar-feedback">
     {dayActionMessage&&<small role="status" style={{color:'#236850',fontWeight:650}}>{dayActionMessage}</small>}
     {dayActionError&&<small role="alert" style={{color:'#ae3c47',fontWeight:650}}>{dayActionError}</small>}
    </div>}
   </div>
   {showFilters&&<div id="room-operations-filters" className="ths-ops-stats" aria-label="Filter by daily room activity">
    {(['Arrival','Stayover','Checkout','Out/In','Vacant','Blocked'] as const).filter(type=>occupancyOnly?type!=='Vacant':type!=='Blocked').map(type=><button key={type} type="button" aria-pressed={category===type} onClick={()=>setCategory(category===type?'all':type)}><strong>{counts[type]}</strong><span>{type==='Arrival'?'Arrivals':type==='Stayover'?'Stayovers':type==='Checkout'?'Checkouts':type==='Blocked'?'Blocked':type==='Vacant'?'Vacant':'Out / In'}</span></button>)}
   </div>}
   <div className="ths-ops-list-heading">
    <strong>Rooms <span>{filtered.length} of {counts.all}</span></strong>
    <div role="group" aria-label="Room display" style={{display:'flex',gap:6,marginLeft:'auto'}}>
     <button type="button" className={displayMode==='table'?'active':''} aria-pressed={displayMode==='table'} onClick={()=>chooseDisplayMode('table')}>Table</button>
     <button type="button" className={displayMode==='cards'?'active':''} aria-pressed={displayMode==='cards'} onClick={()=>chooseDisplayMode('cards')}>Cards</button>
    </div>
    <button type="button" className={conditionsOnly?'active':''} aria-pressed={conditionsOnly} onClick={()=>setConditionsOnly(value=>!value)}><SlidersHorizontal size={16}/> Needs attention</button>
    {canManageRooms&&<Link className="ths-ops-assignments-link" href={'/housekeeping/assignments?date='+encodeURIComponent(serviceDate)}>Staff assignments</Link>}
   </div>
   <label className="ths-ops-search"><Search size={18}/><input aria-label={occupancyOnly?'Find room':'Find room or guest'} placeholder={occupancyOnly?'Find room':'Find room or guest'} value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button type="button" aria-label="Clear search" onClick={()=>setQuery('')}><X size={16}/></button>}</label>
   </>}
   {occupancyOnly&&liveRows.some(row=>row.departureLabel?.startsWith('Departed at'))&&<p style={{fontSize:13}}>Departure times show when staff marked the room OUT.</p>}
   <div className="ths-blankets-week-summary" style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:8,padding:'10px 13px',margin:'8px 0 12px',border:'1px solid #dce5e9',borderRadius:12,background:'#f6fafb',color:'#355468',fontSize:13}}>
    <strong>Weekly blanket replacements</strong><span>{blanketError?'Unavailable':!blanketWeekStart?'Loading…':eligibleRows.length?eligibleRows.filter(row=>Boolean(blanketStatus[row.roomId])).length+' of '+eligibleRows.length+' eligible rooms confirmed':'No rooms due'}{blanketWeekStart?' · week of '+blanketWeekStart:''}</span>
    {blanketError&&<span role="alert" style={{color:'#9b3c43'}}>{blanketError}</span>}
   </div>
   {effectiveDisplayMode==='table'&&<div className="ths-ops-table-scroll" style={{overflowX:'auto',width:'100%',WebkitOverflowScrolling:'touch',borderRadius:16,border:'1px solid #dce5e9',background:'white'}}>
    <table className="ths-ops-full-table" style={{width:'100%',borderCollapse:'collapse',minWidth:910,textAlign:'left',fontSize:14}}>
     <thead><tr style={{background:'#f0f6f8'}}>
      {['Room','Service',occupancyOnly?'Guest in room':'Guest','Housekeeper','Live condition','Blankets','Details'].map(label=><th key={label} scope="col" style={{padding:'12px 14px',whiteSpace:'nowrap',borderBottom:'1px solid #dce5e9'}}>{label}</th>)}
     </tr></thead>
     <tbody>{filtered.map(row=>{
      if(row.nameOnly)return <tr data-room-outline={outlineRoom(row)} key={row.roomId} style={{borderBottom:'1px solid #e7edf0'}}><th scope="row" style={{padding:'12px 14px'}}>{row.roomName}</th><td/><td style={{padding:'12px 14px'}}>{row.departureLabel||row.turnover&&(row.hasArrived?'Yes':'Arriving at '+arrivalTime(row,row.arriving||null))}</td><td style={{padding:'12px 14px'}}>{row.assignedTo}</td><td colSpan={3} style={{padding:'12px 14px',whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.roomNotes?.trim()&&<span className="ths-ops-note-preview">{row.roomNotes}</span>}</td></tr>
      const type=reservationType(row)
      const condition=roomCondition(row)
      const tone=conditionTone(condition)
      const guest=activeGuest(row,serviceDate)
      const open=()=>setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:!occupancyOnly&&guest?'guest':'room'})
      const navigate=(event:React.MouseEvent,view:'room'|'log',action?:string,editor?:'room_notes'|'packages'|'inspection'|'tub_assignee')=>{event.stopPropagation();setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view,action,editor})}
      const history=(action:string)=>(event:React.MouseEvent)=>navigate(event,'log',action)
      const editor=(name:'room_notes'|'packages'|'inspection'|'tub_assignee')=>(event:React.MouseEvent)=>navigate(event,'room',undefined,name)
      const breakfast=(event:React.MouseEvent)=>{event.stopPropagation();router.push('/front-desk?date='+encodeURIComponent(shiftDate(serviceDate,1))+'&roomId='+encodeURIComponent(row.roomId))}

      return <tr data-room-outline={outlineRoom(row)} key={row.roomId} tabIndex={0} role="button" aria-label={`Open ${row.roomName} room interactions`} onClick={open} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open()}}} style={{borderBottom:'1px solid #e7edf0',cursor:'pointer'}}>
       <th scope="row" style={{padding:'12px 14px',whiteSpace:'nowrap'}}><span className="ths-ops-room-name-with-out">{row.roomName}{roomOutLabel(row)&&<sup className="ths-ops-out-sup" title="Room marked OUT; tip collection initials shown if available" aria-label={'Room marked '+roomOutLabel(row)}>{roomOutLabel(row)}</sup>}</span></th>
       <td style={{padding:'12px 14px',whiteSpace:'nowrap'}}>{occupancyOnly?type:arrivalServiceLabel(type,row,guest)}{row.lateCheckout&&<LateCheckoutBadge compact={type==="Checkout"}/>}{String(row.serviceType||'').toUpperCase()==='RF'?' · RF':''}</td>
       <td style={{padding:'12px 14px'}}>{occupancyOnly?housekeepingGuest(type,row,guest,condition):guest?.guest_name||'—'}</td>
       <td style={{padding:'12px 14px',whiteSpace:'nowrap',cursor:'pointer'}} tabIndex={0} role="button" aria-label={'View room cleaned history for '+row.roomName} title="View room cleaned history" onClick={event=>{event.stopPropagation();setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:'log',action:'clean_completed'})}} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:'log',action:'clean_completed'})}}}>{row.assignedTo?.trim()||'—'}{row.assignedTo?.trim()&&row.cleanOrder!=null&&<sup style={{marginLeft:1,fontWeight:700}}>{row.cleanOrder}</sup>}</td>
       <td style={{padding:'12px 14px'}}><button type="button" className={`ths-ops-condition ths-ops-pill-action ${conditionTone(condition)}`} onClick={history("condition_changed")} title="View room condition history">{condition}</button></td>
       <td style={{padding:'12px 14px',whiteSpace:'nowrap',fontSize:12}}><button type="button" title="Open weekly blanket status in room card" aria-label={'Review or edit weekly blanket status for '+row.roomName} onClick={event=>{event.stopPropagation();setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:'room'})}} style={{border:0,background:'transparent',padding:'7px 0',fontSize:12,color:blanketStatus[row.roomId]?'#306950':blanketEligible.includes(row.roomId)?'#8b704c':'#607680',textDecoration:'underline',textUnderlineOffset:3,cursor:'pointer'}}>{blanketStatus[row.roomId]?'Confirmed · '+new Date(blanketStatus[row.roomId].changedAt).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'America/Detroit'})+(blanketStatus[row.roomId].changedByName?' · '+blanketStatus[row.roomId].changedByName:''):blanketError?'Unavailable':!blanketWeekStart?'…':blanketEligible.includes(row.roomId)?'Not confirmed':'Not due'}</button></td>
       <td style={{padding:'12px 14px',minWidth:180}}>
        <span className="ths-ops-tags">
         {row.breakfastTag&&<button type="button" className="ths-tag-service ths-ops-pill-action" onClick={breakfast}>Breakfast</button>}
         {row.lateArrival&&<button type="button" className="ths-tag-arrival ths-ops-pill-action" onClick={(event)=>navigate(event,"room")}>Late arrival</button>}
         {row.checkIssueOpen&&<button type="button" className="alert ths-tag-alert ths-ops-pill-action" onClick={history("issue_reported")}>Inspection issue</button>}
        {row.tubCleanDue&&<button type="button" className="alert ths-tag-alert ths-ops-pill-action" onClick={editor("tub_assignee")}>Tub only{row.tubAssignedTo?` · ${row.tubAssignedTo}`:" · Unassigned"}</button>}
        {row.tubCleanCompleted&&<button type="button" className="ths-tag-complete ths-ops-pill-action" onClick={editor("tub_assignee")}>Tub cleaned</button>}
         {(packageNamesByRoom[row.roomId]||[]).map(name=><button key={name} type="button" className="ths-tag-package ths-ops-pill-action" title={name} aria-label={'Edit package: '+name} onClick={editor("packages")}>{name}</button>)}
         {/^OUT$/i.test(String(row.serviceType||'').trim())&&<button type="button" className="ths-tag-complete ths-ops-pill-action" onClick={history("out_marked")}>OUT</button>}
        </span>
        {(Boolean(row.roomNotes?.trim())||(correctionNotes[row.roomId]||[]).length>0)&&<div className="ths-ops-note-preview ths-ops-note-stack">
           {row.roomNotes?.trim()&&<button type="button" className="ths-ops-note-inline-action" title="Open room notes" aria-label={'Open room note: '+row.roomNotes} onClick={editor('room_notes')}>{row.roomNotes}</button>}
           {(correctionNotes[row.roomId]||[]).map(note=><button type="button" key={note.id} className="ths-ops-note-inline-action ths-ops-correction-line" title="Open inspection and correction notes" onClick={editor('inspection')}>
             <strong>{note.kind==='fixed'?'Fix note':'Inspection issue'}</strong><span>{note.note}</span>
           </button>)}
          </div>}
       </td>
      </tr>
     })}</tbody>
    </table>
    {!filtered.length&&<div className="ths-ops-empty">No rooms match these filters.</div>}
   </div>}
   {inspectionError&&<p role="alert" style={{color:"#9a4646",fontSize:12}}>{inspectionError}</p>}
   {correctionNotesError&&<p role="alert" style={{color:'#9a4646',fontSize:12}}>Correction notes could not be loaded. Refresh Room Operations to try again.</p>}
   {effectiveDisplayMode==='cards'&&<div className="ths-ops-room-list">
    {filtered.map(row=>{
     if(row.nameOnly)return <div data-room-outline={outlineRoom(row)} className="ths-ops-room-row ths-ops-room-card" key={row.roomId}><strong>{row.roomName}</strong>{row.departureLabel?<span>{row.departureLabel}</span>:row.turnover&&<span>{row.hasArrived?'Yes':'Arriving at '+arrivalTime(row,row.arriving||null)}</span>}{row.assignedTo&&<span>Assigned: {row.assignedTo}</span>}{row.roomNotes?.trim()&&<span className="ths-ops-card-note" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{row.roomNotes}</span>}</div>
     const type=reservationType(row)
     const condition=roomCondition(row)
     const guest=activeGuest(row,serviceDate)
     const service=String(row.serviceType||'').trim().toUpperCase()
     const tone=conditionTone(condition)
     return <button data-room-outline={outlineRoom(row)} className={`ths-ops-room-row ths-ops-room-card tone-${tone}`} type="button" key={row.roomId} onClick={()=>setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:!occupancyOnly&&guest?'guest':'room'})}>
      <span className="ths-ops-room-info">
       <span className="ths-ops-card-top">
        <span className="ths-ops-room-name">{row.roomName}{roomOutLabel(row)&&<sup className="ths-ops-out-sup" title="Room marked OUT; initials if recorded" aria-label={'Room marked '+roomOutLabel(row)}>{roomOutLabel(row)}</sup>}<span className="ths-ops-activity">{arrivalServiceLabel(type,row,guest)}{row.lateCheckout&&<LateCheckoutBadge/>}{service==='RF'?' · RF':''}</span></span>
        <span className="ths-ops-card-condition"><span className={`ths-ops-condition ${tone}`}>{condition}</span><ChevronRight size={18} aria-hidden="true"/></span>
       </span>
       <span className="ths-ops-card-summary">
        <span className="ths-ops-card-field"><span className="ths-ops-card-label">{occupancyOnly?'Guest in room':'Guest'}</span><span className="ths-ops-card-value">{occupancyOnly?housekeepingGuest(type,row,guest,condition):guest?.guest_name||'No active reservation'}</span></span>
        <span className="ths-ops-card-field"><span className="ths-ops-card-label">Housekeeper</span><span className="ths-ops-card-value">{row.assignedTo?.trim()||'Unassigned'}{row.assignedTo?.trim()&&row.cleanOrder!=null&&<sup style={{marginLeft:1,fontWeight:700}}>{row.cleanOrder}</sup>}</span></span>
        <span className="ths-ops-card-field"><span className="ths-ops-card-label">Weekly blankets</span><span className="ths-ops-card-value">{blanketStatus[row.roomId]?'Confirmed · '+new Date(blanketStatus[row.roomId].changedAt).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'America/Detroit'})+(blanketStatus[row.roomId].changedByName?' · '+blanketStatus[row.roomId].changedByName:''):blanketError?'Unavailable':!blanketWeekStart?'…':blanketEligible.includes(row.roomId)?'Not confirmed':'Not due'}</span></span>
       </span>
       <span className="ths-ops-tags">
        {canManageRooms&&row.inspected&&!row.checkIssueOpen&&<span role="button" tabIndex={0} className="ths-tag-inspection-sign" aria-label={'Review inspection for '+row.roomName} onClick={event=>{event.stopPropagation();setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:'room',editor:'inspection'})}} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();setSelected({roomId:row.roomId,reservationId:guest?.id||undefined,view:'room',editor:'inspection'})}}}>Review inspection</span>}
        {row.inspected&&!row.checkIssueOpen&&<span className="ths-tag-complete">Inspection passed{inspectionSigns[row.roomId]?.signed?' · '+inspectionSigns[row.roomId].initials:''}</span>}
        {row.inspected&&!row.checkIssueOpen&&!inspectionSigns[row.roomId]?.signed&&canManageRooms&&<span role="button" tabIndex={0} className="ths-tag-inspection-sign" aria-label={'Sign off inspection for '+row.roomName} onClick={event=>void signInspection(event,row.roomId)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();void signInspection(event,row.roomId)}}}>{inspectionSigning===row.roomId?'Signing…':'Sign off'}</span>}
        {(packageNamesByRoom[row.roomId]||[]).map(name=><span key={name} className="ths-tag-package" title={name}>{name}</span>)}
        {row.breakfastTag&&<span className="ths-tag-service">Breakfast</span>}
        {row.lateArrival&&<span className="ths-tag-arrival">Late arrival</span>}
        {row.checkIssueOpen&&<span className="alert ths-tag-alert">Inspection issue</span>}
        {hasUnassignedService(row)&&<span className="ths-ops-housekeeper-unassigned">Needs assignment</span>}
        {row.tubCleanDue&&<span className="alert ths-tag-alert">Tub only{row.tubAssignedTo?` · ${row.tubAssignedTo}`:' · Unassigned'}</span>}
        {service==='RF'&&<span className="ths-tag-refresh">Refresh</span>}
        {/^OUT(?:-[A-Z]{2,4})?$/i.test(service)&&<span className="ths-tag-complete">OUT</span>}
       </span>
        {(Boolean(row.roomNotes?.trim())||(correctionNotes[row.roomId]||[]).length>0)&&<span className="ths-ops-card-note">
          <strong>{(correctionNotes[row.roomId]||[]).length?'Room notes & fixes':'Room note'}</strong>
          {row.roomNotes?.trim()&&<span>{row.roomNotes}</span>}
          {(correctionNotes[row.roomId]||[]).map(note=><span key={note.id} className="ths-ops-correction-line">
            <strong>{note.kind==='fixed'?'Fix note':'Inspection issue'}</strong>
            <span>{note.note}</span>
          </span>)}
         </span>}
      </span>
     </button>
    })}
    {!filtered.length&&<div className="ths-ops-empty">No rooms match these filters. Clear search or select another category.</div>}
   </div>}
   {selected&&!liveRows.some(row=>row.roomId===selected.roomId&&row.nameOnly)&&<OpsRoomHub key={[selected.roomId,selected.view||'room',selected.action||'all',selected.editor||''].join(':')} roomId={selected.roomId} date={serviceDate} reservationId={selected.reservationId} onClose={()=>setSelected(null)} initialView={selected.view||"room"} initialAction={selected.action||"all"} initialEditor={selected.editor||null}/>}
   </>}
  </div>
}
