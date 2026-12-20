export default function LateCheckoutBadge({wrap = false}: {wrap?: boolean}) {
  const label = 'Late checkout · 12 PM'
  return <span title={label} aria-label={label} style={{
    display:'inline-block', marginInlineStart:4, padding:'3px 7px', borderRadius:8,
    background:'#fff1c2', color:'#794100', border:'1px solid #ecc570',
    fontSize:12, fontWeight:700, lineHeight:1.25, whiteSpace:wrap?'normal':'nowrap', overflowWrap:'anywhere', verticalAlign:'middle'
  }}>{label}</span>
}
