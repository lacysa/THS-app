import {checkoutLabel} from '@/lib/checkout-clock'

export default function LateCheckoutBadge({time, wrap = false}: {time: string | null | undefined; wrap?: boolean}) {
  if (!time) return null
  const label = checkoutLabel(time)
  return <span title={label} aria-label={label} style={{
    display:'inline-block', marginInlineStart:4, padding:'3px 7px', borderRadius:8,
    background:'#fff1c2', color:'#794100', border:'1px solid #ecc570',
    fontSize:12, fontWeight:700, lineHeight:1.25, whiteSpace:wrap?'normal':'nowrap', overflowWrap:'anywhere', verticalAlign:'middle'
  }}>{label}</span>
}
