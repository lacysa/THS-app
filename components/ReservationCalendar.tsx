'use client'
import {checkoutLabel} from '@/lib/checkout-clock'
import LateCheckoutBadge from '@/components/LateCheckoutBadge'
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {CalendarDays,ChevronLeft,ChevronRight,LayoutGrid,Rows3,RefreshCw,Trash2} from 'lucide-react'
import OpsRoomHub from '@/components/OpsRoomHub'
import ReservationsBoard from '@/components/ReservationsBoard'

type ReservationRow=Parameters<typeof ReservationsBoard>[0]['rows'][number]
type Cell={reservationId:string;date:string;roomId:string;status:string;guest:string;arrival:string;departure:string;blocked:boolean;condition:string;lateArrival:boolean;possibleCancellation?:boolean}
type DayAnnotation={date:string;note:string;closed:boolean}
type Data={dayAnnotations?:DayAnnotation[];possibleCancellations?:{id:string;guest:string;reservationNumber:string|null;arrival:string;departure:string;room:string}[];checkedOutIds?:string[];roomStatuses?:{lateCheckoutTime?:string|null;date:string;roomId:string;condition:string;status:string;blocked:boolean}[];start:string;canRemove:boolean;days:string[];rooms:{id:string;name:string}[];cells:Cell[];holds:{date:string;roomId:string}[];notes:{date:string;roomId:string;text:string}[]}
function shift(day:string,n:number){const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function pretty(day:string){return new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'))}
function occupied(c:Cell){return Boolean(c.guest&&c.arrival&&c.departure&&c.date>=c.arrival&&c.date<c.departure)}
export default function ReservationCalendar({serviceDate}:{serviceDate:string}){
  const [start,setStart]=useState(()=>shift(serviceDate,-2))
  const [focusedDate,setFocusedDate]=useState(serviceDate)
  const [scrollMode,setScrollMode]=useState<'focus'|'beginning'>('focus')
  const [scrollRequest,setScrollRequest]=useState(0)
  const scrollRef=useRef<HTMLDivElement|null>(null)
  const [data,setData]=useState<Data|null>(null)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [activeRoom,setActiveRoom]=useState<{roomId:string;date:string;reservationId?:string;editor?:'inspection'}|null>(null)
  const [reload,setReload]=useState(0)
  const [layout,setLayout]=useState<'grid'|'cards'>('grid')
  const [cardRows,setCardRows]=useState<ReservationRow[]>([])
  const [canManageCards,setCanManageCards]=useState(false)
  const [cardsForDate,setCardsForDate]=useState('')
  const [cardsLoading,setCardsLoading]=useState(false)
  const [cardsError,setCardsError]=useState('')
  const [removeTarget,setRemoveTarget]=useState<{id:string;guest:string;room:string;arrival:string;departure:string}|null>(null)
  const [removeBusy,setRemoveBusy]=useState(false)
  const [dismissBusy,setDismissBusy]=useState('')
  const [removeError,setRemoveError]=useState('')
  const [editingDay,setEditingDay]=useState<string|null>(null)
  const [dayNote,setDayNote]=useState('')
  const [dayClosed,setDayClosed]=useState(false)
  const [daySaveBusy,setDaySaveBusy]=useState(false)
  const [dayError,setDayError]=useState('')
  const pressTimer=useRef<ReturnType<typeof setTimeout>|null>(null)
  const pressStart=useRef<{x:number;y:number}|null>(null)
  const suppressNextTap=useRef(false)
  function stopLongPress(){
    if(pressTimer.current!==null){clearTimeout(pressTimer.current);pressTimer.current=null}
    pressStart.current=null
  }
  function openDayEditor(date:string){
    setFocusedDate(date)
    const existing=data?.dayAnnotations?.find(d=>d.date===date)
    setDayNote(existing?.note||'')
    setDayClosed(Boolean(existing?.closed))
    setDayError('')
    setEditingDay(date)
  }
  async function saveDayAnnotation(){
    if(!editingDay||daySaveBusy)return
    setDaySaveBusy(true);setDayError('')
    try{
      const response=await fetch('/api/reservations/calendar/day-note',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({date:editingDay,note:dayNote,closed:dayClosed})
      })
      const result=await response.json().catch(()=>({}))
      if(!response.ok)throw new Error(result.error||'Could not save calendar day')
      setEditingDay(null)
      setReload(v=>v+1)
      window.dispatchEvent(new CustomEvent('ths:live-data-refresh'))
    }catch(error:any){setDayError(error?.message||'Could not save calendar day')}
    finally{setDaySaveBusy(false)}
  }
  function requestRemoval(bar:Cell,room:string){
    if(!data?.canRemove)return
    setRemoveError('')
    setRemoveTarget({id:bar.reservationId,guest:bar.guest,room,arrival:bar.arrival,departure:bar.departure})
  }
  async function dismissPossibleCancellation(id:string){
    if(dismissBusy)return
    setDismissBusy(id);setRemoveError('')
    try{
      const response=await fetch('/api/reservations/possible-cancellation',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,action:'dismiss'})})
      const result=await response.json().catch(()=>({}))
      if(!response.ok)throw new Error(result.error||'Could not clear warning')
      setReload(n=>n+1)
    }catch(error:any){setRemoveError(String(error?.message||error))}
    finally{setDismissBusy('')}
  }
  async function removeReservation(){
    if(!removeTarget||removeBusy)return
    setRemoveBusy(true);setRemoveError('')
    try{
      const response=await fetch('/api/reservations/remove',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({id:removeTarget.id})
      })
      const result=await response.json().catch(()=>({}))
      if(!response.ok)throw new Error(result.error||'Could not remove reservation')
      setRemoveTarget(null)
      setActiveRoom(null)
      setReload(n=>n+1)
      window.dispatchEvent(new CustomEvent('ths:live-data-refresh'))
    }catch(error:any){
      setRemoveError(String(error?.message||error))
    }finally{setRemoveBusy(false)}
  }
  useEffect(()=>{
    let active=true
    setLoading(true);setError('')
    fetch('/api/reservations/calendar?start='+encodeURIComponent(start),{cache:'no-store'})
      .then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error||'Could not load calendar');return d as Data})
      .then(d=>{if(active){setData(d)}})
      .catch(e=>{if(active){setData(null);setError(String(e.message||e))}})
      .finally(()=>{if(active)setLoading(false)})
    return()=>{active=false}
  },[start,reload])
  useEffect(()=>{
    if(layout!=='cards')return
    let active=true
    const controller=new AbortController()
    setCardsLoading(true)
    setCardsError('')
    fetch('/api/reservations/calendar/cards?date='+encodeURIComponent(focusedDate),{cache:'no-store',signal:controller.signal})
      .then(async response=>{
        const result=await response.json()
        if(!response.ok)throw new Error(result.error||'Could not load reservation cards')
        return result as {date:string;rows:ReservationRow[];canManageRooms:boolean}
      })
      .then(result=>{if(active){setCardRows(result.rows||[]);setCardsForDate(result.date);setCanManageCards(Boolean(result.canManageRooms))}})
      .catch(error=>{if(active){setCardsForDate('');setCardsError(String(error?.message||error))}})
      .finally(()=>{if(active)setCardsLoading(false)})
    return()=>{active=false;controller.abort()}
  },[layout,focusedDate,reload])
  function focusOnDay(day:string){
    setFocusedDate(day)
    setStart(shift(day,-2))
    setScrollMode('focus')
    setScrollRequest(n=>n+1)
  }
  function viewHistory(){
    setFocusedDate(serviceDate)
    setStart(shift(serviceDate,-6))
    setScrollMode('beginning')
    setScrollRequest(n=>n+1)
  }
  useLayoutEffect(()=>{
    // Only reposition when opening the calendar or explicitly changing its date window.
    // A background data refresh or room save must not move a manually scrolled view.
    if(!data||data.start!==start||!scrollRef.current)return
    const scroller=scrollRef.current
    const roomHeader=scroller.querySelector<HTMLElement>('.ths-calendar-corner')
    const target=Array.from(scroller.querySelectorAll<HTMLElement>('.ths-calendar-day')).find(el=>el.dataset.date===focusedDate)
    scroller.scrollLeft=scrollMode==='beginning'?0:Math.max(0,(target?.offsetLeft||0)-(roomHeader?.offsetWidth||0))
  },[data?.start,start,focusedDate,scrollMode,scrollRequest,layout])
  const cells=useMemo(()=>new Map((data?.cells||[]).map(c=>[c.date+'|'+c.roomId,c])),[data])
  const notes=useMemo(()=>new Map((data?.notes||[]).map(n=>[n.date+'|'+n.roomId,n])),[data])
  const roomStatuses=useMemo(()=>new Map((data?.roomStatuses||[]).map(item=>[item.date+'|'+item.roomId,item])),[data])
  const holds=useMemo(()=>new Set((data?.holds||[]).map(h=>h.date+'|'+h.roomId)),[data])
  const dayAnnotations=useMemo(()=>new Map((data?.dayAnnotations||[]).map(a=>[a.date,a])),[data])
  return <div className="ths-calendar">
    <div className="ths-calendar-toolbar">
      <div><strong>Ops</strong><small>7-day window · 2 previous days by default</small></div>
      <div className="ths-calendar-controls">
        <button type="button" title="Previous week" aria-label="Previous week" onClick={()=>focusOnDay(shift(focusedDate,-7))}><ChevronLeft size={18}/></button>
        <button type="button" onClick={()=>focusOnDay(serviceDate)}>Today</button>
        <button type="button" title="Next week" aria-label="Next week" onClick={()=>focusOnDay(shift(focusedDate,7))}><ChevronRight size={18}/></button>
        <button type="button" aria-label="Refresh calendar" onClick={()=>setReload(n=>n+1)}><RefreshCw size={16}/></button>
      </div>
    </div>
    <div className="ths-calendar-date"><CalendarDays size={17}/><input aria-label="Focus date" type="date" value={focusedDate} onChange={e=>{if(e.target.value)focusOnDay(e.target.value)}}/><div className="ths-calendar-shortcuts"><button type="button" aria-pressed={start===shift(serviceDate,-2)} onClick={()=>focusOnDay(serviceDate)}>Daily ops</button><button type="button" aria-pressed={start===shift(serviceDate,-6)} onClick={viewHistory}>Past 7 days</button></div></div>
    <div className="ths-calendar-view-switch" role="group" aria-label="Calendar display">
      <button type="button" aria-pressed={layout==='grid'} onClick={()=>setLayout('grid')}><Rows3 size={16}/> Timeline</button>
      <button type="button" aria-pressed={layout==='cards'} onClick={()=>setLayout('cards')}><LayoutGrid size={16}/> Day cards</button>
    </div>
    {Boolean(data?.possibleCancellations?.length)&&<section style={{border:'1px solid #e7b6a8',borderRadius:12,padding:14,margin:'10px 0',background:'#fff8f5'}} aria-label="Possible cancellations">
      <strong style={{color:'#9d4334'}}>Possible cancellations · {data!.possibleCancellations!.length}</strong>
      <p style={{margin:'6px 0 12px',fontSize:13}}>These reservations were missing from a PMS report confirmed as complete. Verify in Innkeepers Advantage before removing them from THS Ops.</p>
      {removeError&&<p role="alert" style={{color:'#a4382e'}}>{removeError}</p>}
      <div style={{display:'grid',gap:8}}>
       {data!.possibleCancellations!.map(item=><div key={item.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap',border:'1px solid #efd3c8',background:'#fff',padding:10,borderRadius:9}}>
        <span style={{fontSize:13}}><strong>{item.guest}</strong> · {item.room||'Room not assigned'} · {item.arrival} → {item.departure} · #{item.reservationNumber||'—'}</span>
        {data!.canRemove&&<div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          <button type="button" disabled={Boolean(dismissBusy)} style={{border:'1px solid #c3d4d9',borderRadius:8,padding:'7px 10px',background:'#fff',color:'#31566c',fontWeight:700}} onClick={()=>void dismissPossibleCancellation(item.id)}>{dismissBusy===item.id?'Clearing…':'Keep · false alarm'}</button>
          <button type="button" style={{border:'1px solid #d8aaa0',borderRadius:8,padding:'7px 10px',background:'#fff',color:'#914034',fontWeight:700}} onClick={()=>{setRemoveError('');setRemoveTarget({id:item.id,guest:item.guest,room:item.room,arrival:item.arrival,departure:item.departure})}}>Review / remove</button>
         </div>}
       </div>)}
      </div>
     </section>}
     <p className="ths-calendar-help">{layout==='grid'?'Daily ops shows the previous 2 days, today, and the next 4. Past 7 days shows the last 6 days plus today. Swipe sideways to browse. Each teal bar represents an imported guest stay across its booked nights. Hatched dates represent room holds. Managers: press and hold a reservation bar to remove a cancelled booking.':'Detailed reservation cards for the selected day, including arrivals, stayovers, checkouts and OUT/IN rooms. Tap a card to open its room details.'}</p>
    {layout==='grid'&&error&&<div role="alert" className="ths-ops-empty">{error}</div>}
    {layout==='grid'&&loading&&!data&&<div className="ths-ops-empty">Loading calendar…</div>}
    {layout==='grid'?(data&&<div ref={scrollRef} className="ths-calendar-scroll" tabIndex={0} aria-label="Scrollable seven-day reservation calendar"><div className="ths-calendar-grid" style={{gridTemplateColumns:'118px repeat(7, minmax(118px, 1fr))'}}>
      <div className="ths-calendar-corner">Room</div>
      {data.days.map(day=>{
       const annotation=dayAnnotations.get(day)
       return <div data-date={day} className={day===serviceDate?'ths-calendar-day today':'ths-calendar-day'} key={day}>
        <button type="button" className="ths-calendar-day-edit-trigger" onClick={()=>openDayEditor(day)}
          title={'Open day note for '+pretty(day)} aria-label={'Edit day note and closed status for '+pretty(day)}
          style={{display:'flex',flexDirection:'column',alignItems:'center',width:'100%',gap:3,border:0,background:'transparent',color:'inherit',font:'inherit',cursor:'pointer',padding:'6px 2px'}}>
         <strong>{pretty(day)}</strong>
         {annotation?.closed&&<span style={{fontSize:11,fontWeight:800,background:'#f8e1df',color:'#963e39',borderRadius:8,padding:'2px 7px'}}>Closed</span>}
         {annotation?.note&&<span title={annotation.note} style={{fontSize:11,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:'100%',color:'#37647b'}}>Note · {annotation.note}</span>}
        </button>
       </div>
      })}
      {data.rooms.map(room=>{
        const matching=data.cells.filter(c=>c.roomId===room.id)
        const stays=new Map<string,Cell>()
        for(const c of matching)if(occupied(c)&&c.reservationId&&!stays.has(c.reservationId))stays.set(c.reservationId,c)
        const bars=[...stays.values()].map(c=>{
          const first=data.days.findIndex(day=>day>=c.arrival&&day<c.departure)
          const last=data.days.findLastIndex(day=>day>=c.arrival&&day<c.departure)
          return {...c,first,last}
        }).filter(c=>c.first>=0&&c.last>=c.first)
        // Color each booked date from its own saved room condition. A single
        // multi-night reservation may pass through several different conditions.
        const conditionColor=(value:string,blocked:boolean)=>{
          if(blocked)return '#e1e5ed'
          const v=value.toLowerCase().trim()
          if(!v)return '#edf2f5' // no room-condition data; not assumed ready
          if(v.includes('dirty'))return '#f7deda'
          if(v.includes('cleaning')||v.includes('in progress'))return '#fff0c8'
          if(v.includes('check')||v.includes('inspect'))return '#eee4f8'
          if(v.includes('ready')||v.includes('clean'))return '#d7efe4'
          if(v.includes('occupied'))return '#e1ecfa'
          if(v.includes('block'))return '#e1e5ed'
          return '#edf2f5'
        }
        // Room condition belongs to the reservation arriving or staying over
        // on the operations date, never a past departure or an unrelated future
        // booking in the same room. OUT/IN applies to the arriving guest only.
        const isCheckedOut=(bar:typeof bars[number])=>Boolean(data.checkedOutIds?.includes(bar.reservationId))
        const operationsCell=cells.get(serviceDate+'|'+room.id)
        const isCurrentArrivalOrStayover=(bar:typeof bars[number])=>{
          if(isCheckedOut(bar)||!operationsCell||operationsCell.reservationId!==bar.reservationId)return false
          if(!(bar.arrival<=serviceDate&&serviceDate<bar.departure))return false
          const status=operationsCell.status.toLowerCase().replace(/[^a-z]/g,'')
          return status==='arrival'||status==='stayover'||status==='outin'
        }
        const stayBackground=(bar:typeof bars[number])=>{
          const state=roomStatuses.get(serviceDate+'|'+room.id)
          return conditionColor(state?.condition||operationsCell?.condition||'',Boolean(state?.blocked||operationsCell?.blocked))
        }
        return <div className="ths-calendar-row" key={room.id} style={{display:'contents'}}>
          <div className="ths-calendar-room">{room.name}</div>
          <div className="ths-calendar-band">
            {data.days.map((day,dayIndex)=>{
              const c=cells.get(day+'|'+room.id)
              const blocked=holds.has(day+'|'+room.id)||Boolean(c?.blocked)
              const note=notes.get(day+'|'+room.id)
              const roomStatus=roomStatuses.get(day+'|'+room.id)
              const condition=roomStatus?.condition?.trim()||''
              const statusText=blocked?'Blocked':condition||''
              const compactStatus=statusText.replace(/^Vacant \((Clean|Dirty)\)$/i,'$1').replace(/^Ready for Room Check$/i,'Needs check')
              const coveredByStay=[...stays.values()].some(stay=>day>=stay.arrival&&day<stay.departure)
              return <div key={day} data-service-date={day} style={{gridColumn:dayIndex+1,gridRow:1,position:'relative'}} className={'ths-calendar-day-bg '+(blocked?'blocked':c?'imported':'unknown')}>
                <button type="button" className={'ths-calendar-empty-slot'+(note&&!coveredByStay?' has-note':'')+(statusText&&!coveredByStay?' has-status':'')} title={[room.name,pretty(day),!coveredByStay?statusText:'',!coveredByStay?note?.text:''].filter(Boolean).join(' · ')} aria-label={['Open '+room.name+' on '+pretty(day),roomStatus?.lateCheckoutTime?checkoutLabel(roomStatus.lateCheckoutTime):'',!coveredByStay?statusText:'',!coveredByStay?note?.text:''].filter(Boolean).join(' · ')} onClick={()=>setActiveRoom({roomId:room.id,date:day})}>
                  {!coveredByStay&&statusText&&<span className="ths-calendar-status-chip" title={statusText}>{compactStatus}</span>}
                  {note&&!coveredByStay&&<span className="ths-calendar-note-text" title={note.text}>{note.text}</span>}
                </button>
              </div>
            })}
            {data.days.map((day,index)=>roomStatuses.get(day+'|'+room.id)?.lateCheckoutTime&&(
              <div key={'late-'+day} style={{gridColumn:index+1,gridRow:2,minWidth:0,padding:'2px 4px 4px 0',textAlign:'center'}}>
                <LateCheckoutBadge time={roomStatuses.get(day+'|'+room.id)?.lateCheckoutTime} wrap/>
              </div>
            ))}
            {bars.map(bar=><button key={bar.reservationId} type="button" className={"ths-calendar-stay"+(bar.possibleCancellation?" ths-calendar-possible-cancellation":"")+(isCurrentArrivalOrStayover(bar)?" ths-calendar-stay-condition":"")+(isCheckedOut(bar)?" ths-calendar-stay-condition ths-calendar-checked-out":"")} style={{gridColumn:`${bar.first+1} / ${bar.last+2}`,...(isCurrentArrivalOrStayover(bar)?{background:stayBackground(bar)}:{})}} title={bar.guest+(bar.possibleCancellation?' · POSSIBLE CANCELLATION':'')+' · '+bar.arrival+' to '+bar.departure+(isCheckedOut(bar)?' · Checked out':'')+(data.canRemove?' · Hold to remove':'')}
              onPointerDown={event=>{
                if(!data.canRemove||event.button!==0)return
                stopLongPress();suppressNextTap.current=false
                pressStart.current={x:event.clientX,y:event.clientY}
                pressTimer.current=setTimeout(()=>{pressTimer.current=null;pressStart.current=null;suppressNextTap.current=true;requestRemoval(bar,room.name)},650)
              }}
              onPointerMove={event=>{
                const origin=pressStart.current
                if(origin&&(Math.abs(event.clientX-origin.x)>12||Math.abs(event.clientY-origin.y)>12))stopLongPress()
              }}
              onPointerUp={stopLongPress}
              onPointerCancel={stopLongPress}
              onPointerLeave={stopLongPress}
              onContextMenu={event=>{if(!data.canRemove)return;event.preventDefault();stopLongPress();suppressNextTap.current=true;requestRemoval(bar,room.name)}}
              onKeyDown={event=>{if(data.canRemove&&(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))){event.preventDefault();requestRemoval(bar,room.name)}}}
              onClick={event=>{
              if(suppressNextTap.current){suppressNextTap.current=false;return}
              // A multi-night bar is one visual element: derive the operational date
              // from the precise day column tapped, not today's or the first stay day.
              const band=event.currentTarget.parentElement
              const rect=band?.getBoundingClientRect()
              const clickedIndex=event.detail>0&&rect?.width
                ? Math.min(bar.last,Math.max(bar.first,Math.floor((event.clientX-rect.left)/(rect.width/data.days.length))))
                : Math.max(bar.first,data.days.findIndex(day=>day===serviceDate&&day>=bar.arrival&&day<bar.departure))
              setActiveRoom({roomId:room.id,date:data.days[clickedIndex]||bar.date,reservationId:bar.reservationId})
            }}>
              <span className="ths-calendar-stay-text"><strong>{bar.guest}</strong><small>{bar.possibleCancellation?'Possible Cancellation · ':''}{bar.arrival} → {bar.departure}{isCheckedOut(bar)?' · Checked out':''}</small></span>
            </button>)}
          </div>
        </div>
      })}
    </div></div>):<section className="ths-calendar-reservation-cards" aria-label={'Reservation cards for '+pretty(focusedDate)}>
      <div className="ths-calendar-cards-heading"><button type="button" onClick={()=>openDayEditor(focusedDate)} title="Add a day note or mark closed" style={{background:'transparent',border:0,color:'inherit',font:'inherit',fontWeight:800,cursor:'pointer',textAlign:'left'}}>{pretty(focusedDate)} · Edit day</button><span>{cardsForDate===focusedDate?cardRows.length+' reservations':'Reservations'}</span></div>
       {dayAnnotations.get(focusedDate)?.closed&&<p style={{background:'#fae9e5',color:'#8e403b',borderRadius:8,padding:'9px 12px',fontWeight:750}}>Closed</p>}
       {dayAnnotations.get(focusedDate)?.note&&<p style={{background:'#e9f3f5',borderRadius:8,padding:'9px 12px',whiteSpace:'pre-wrap'}}>{dayAnnotations.get(focusedDate)?.note}</p>}
      {cardsLoading&&<div className="ths-ops-empty" role="status">Loading reservation cards…</div>}
      {cardsError&&<div className="ths-ops-empty" role="alert">{cardsError}</div>}
      {!cardsLoading&&!cardsError&&cardsForDate===focusedDate&&(cardRows.length?
        <ReservationsBoard
          key={focusedDate}
          serviceDate={focusedDate}
          rows={cardRows}
          view="overview"
          hideViewSwitch
          opsDayCards
          canManageRooms={canManageCards}
          onManageRoom={(roomId,editor)=>{
            const row=cardRows.find(item=>item.roomId===roomId)
            const stay=row?.arriving||row?.staying||row?.primary||row?.departing
            setActiveRoom({roomId,date:focusedDate,reservationId:stay?.id||undefined,editor})
          }}
        />:<div className="ths-ops-empty">No imported guest reservations for this date. Use Timeline to view available room slots and holds.</div>)}
    </section>}
    {editingDay&&<div className="ths-calendar-remove-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!daySaveBusy)setEditingDay(null)}}>
      <section className="ths-calendar-remove-dialog" role="dialog" aria-modal="true" aria-labelledby="ths-day-editor-title">
        <div className="ths-calendar-remove-title"><div><small>Calendar day details</small><h3 id="ths-day-editor-title">{pretty(editingDay)}</h3></div></div>
        <label style={{display:'grid',gap:8,margin:'14px 0',fontWeight:700}}>Note for the entire day
          <textarea rows={4} maxLength={3000} value={dayNote} onChange={e=>setDayNote(e.target.value)} placeholder="e.g. Property maintenance, special event or staffing note" style={{width:'100%',resize:'vertical',border:'1px solid #b9cdd7',borderRadius:10,padding:12,font:'inherit'}}/>
        </label>
        <label style={{display:'flex',alignItems:'center',gap:10,fontWeight:700,margin:'14px 0'}}><input type="checkbox" checked={dayClosed} onChange={e=>setDayClosed(e.target.checked)}/> Mark day as Closed</label>
        <p className="ths-calendar-remove-note">Closed automatically blocks every active room in THS Operations for this date. Reopening restores only the blocks created by the closure; existing manual maintenance blocks remain. It does not cancel reservations or close inventory in Innkeepers Advantage.</p>
        {dayError&&<p role="alert" className="ths-calendar-remove-error">{dayError}</p>}
        <div className="ths-calendar-remove-actions">
          <button type="button" onClick={()=>setEditingDay(null)} disabled={daySaveBusy}>Cancel</button>
          <button type="button" disabled={daySaveBusy||!data?.canRemove} onClick={()=>void saveDayAnnotation()}>{daySaveBusy?'Saving…':'Save day'}</button>
        </div>
      </section>
    </div>}
    {activeRoom&&<OpsRoomHub key={activeRoom.roomId+'|'+activeRoom.date+'|'+(activeRoom.reservationId||'')+'|'+(activeRoom.editor||'')} roomId={activeRoom.roomId} date={activeRoom.date} reservationId={activeRoom.reservationId} initialEditor={activeRoom.editor||null} onClose={()=>setActiveRoom(null)} onUpdate={()=>setReload(n=>n+1)}/>}
    {removeTarget&&<div className="ths-calendar-remove-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!removeBusy)setRemoveTarget(null)}}>
      <section className="ths-calendar-remove-dialog" role="dialog" aria-modal="true" aria-labelledby="ths-calendar-remove-title">
        <div className="ths-calendar-remove-title"><span className="ths-calendar-remove-icon"><Trash2 size={21}/></span><div><small>Manager action</small><h3 id="ths-calendar-remove-title">Remove reservation?</h3></div></div>
        <p>Remove <strong>{removeTarget.guest}</strong> from <strong>{removeTarget.room}</strong> ({removeTarget.arrival} → {removeTarget.departure})?</p>
        <p className="ths-calendar-remove-note">This removes the booking from THS Ops, not the PMS. The reservation is kept in history, and importing the same report will not restore it. Existing breakfast orders are not deleted.</p>
        {removeError&&<p className="ths-calendar-remove-error" role="alert">{removeError}</p>}
        <div className="ths-calendar-remove-actions">
          <button type="button" disabled={removeBusy} onClick={()=>setRemoveTarget(null)}>Keep reservation</button>
          <button type="button" disabled={removeBusy} onClick={()=>void removeReservation()}><Trash2 size={16}/>{removeBusy?'Removing…':'Remove from Ops'}</button>
        </div>
      </section>
    </div>}
    <style>{`.ths-calendar-possible-cancellation{outline:3px solid #d37961!important;outline-offset:-3px;background:repeating-linear-gradient(135deg,#fbe8e1,#fbe8e1 12px,#f5d4c7 12px,#f5d4c7 24px)!important;color:#713a31!important}.ths-calendar-possible-cancellation .ths-calendar-stay-text{color:#713a31!important}`}</style>
     <p className="ths-calendar-caveat">This view reflects imported reservations, not live PMS inventory or rates. Blank cells are not confirmed availability. Removing a booking here does not cancel it in the PMS or delete breakfast orders.</p>
  </div>
}
